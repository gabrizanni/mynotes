import { fits, schema } from "./schema.js";

export const MAX_BYTES = 64 * 1024;
const MAIL_SECONDS = 5;

const answer = (status, body, headers = {}) => Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
const refuse = (status, error, headers) => answer(status, { ok: false, error }, headers);

/** The body, or null as soon as it is too long: `Content-Length` is only what the sender says. */
async function read(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parse(bytes) {
  try {
    const report = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return fits(report, schema) && report.text.trim() ? report : null;
  } catch {
    return null;
  }
}

async function mail({ report }, content, { env, fetch }) {
  const { technical } = report;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json", "Idempotency-Key": report.id },
    body: JSON.stringify({
      from: env.FEEDBACK_FROM || "MyNotes <onboarding@resend.dev>",
      to: [env.FEEDBACK_TO],
      subject: `[MyNotes] ${[report.kind, technical && `${technical.app}, ${technical.system ?? "?"}, ${technical.screen}`, report.id].filter(Boolean).join(" · ")}`,
      text: report.text,
      ...(report.email && { reply_to: report.email }),
      attachments: [{ filename: `${report.id}.json`, content: Buffer.from(content).toString("base64") }],
    }),
    signal: AbortSignal.timeout(MAIL_SECONDS * 1000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

/**
 * Keeps one report as a private file, then tells the maintainer by mail if they want one.
 * Nothing about the connection is read or kept, and the logs never have words of a report.
 */
export function createHandler({ put, fetch = globalThis.fetch, env = process.env, now = () => new Date(), log = console.error }) {
  return async function handle(request) {
    if (request.method !== "POST") return refuse(405, "method", { Allow: "POST" });
    if (!/^application\/json\s*(;|$)/i.test(request.headers.get("content-type") ?? "")) return refuse(415, "type");
    const bytes = await read(request);
    if (!bytes) return refuse(413, "size");
    const report = parse(bytes);
    if (!report) return refuse(400, "invalid");

    const kept = { id: report.id, receivedAt: now().toISOString(), report };
    const content = JSON.stringify(kept, null, 2);
    try {
      // Overwriting: a report whose answer was lost comes again with the same id, which nobody else knows.
      await put(`reports/${kept.receivedAt.slice(0, 10)}/${report.id}.json`, content,
        { access: "private", allowOverwrite: true, contentType: "application/json" });
    } catch (error) {
      log(`report not kept: ${error?.name}`);
      return refuse(500, "storage");
    }
    if (env.RESEND_API_KEY && env.FEEDBACK_TO) {
      await mail(kept, content, { env, fetch }).catch((error) => log(`mail not sent: ${error?.name} ${/^HTTP \d+$/.exec(error?.message) ?? ""}`.trim()));
    }
    return answer(200, { ok: true, id: report.id });
  };
}
