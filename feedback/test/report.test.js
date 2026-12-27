import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createHandler, MAX_BYTES } from "../lib/handler.js";

const sample = readFileSync(new URL("./report.json", import.meta.url), "utf8");
const report = (changes = {}) => ({ ...JSON.parse(sample), ...changes });
const technical = (changes) => report({ technical: { ...report().technical, ...changes } });
const MAIL = { RESEND_API_KEY: "key-for-tests", FEEDBACK_TO: "maintainer@example.org" };

/** The service with a store and a mail provider that only write down what they get. */
function service({ env = {}, put, fetch } = {}) {
  const kept = [], mails = [], logs = [];
  const handle = createHandler({
    env,
    now: () => new Date("2026-12-21T23:30:00Z"),
    log: (line) => logs.push(line),
    put: put ?? (async (...file) => { kept.push(file); }),
    fetch: fetch ?? (async (url, options) => { mails.push({ url, ...options, body: JSON.parse(options.body) }); return new Response("{}"); }),
  });
  return { kept, mails, logs, handle };
}

const post = (body, headers = {}) => new Request("https://feedback.test/api/report", {
  method: "POST", body: typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body), headers: { "Content-Type": "application/json", ...headers },
});

test("a report is kept as a private file and its id is the answer", async () => {
  const { handle, kept, mails } = service();
  const response = await handle(post(sample, { "X-Forwarded-For": "203.0.113.7", "User-Agent": "MyNotes-Feedback/1" }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, id: "0123456789abcdef" });
  const [[path, content, options]] = kept;
  assert.equal(path, "reports/2026-12-21/0123456789abcdef.json");
  assert.equal(options.access, "private");
  assert.deepEqual(JSON.parse(content), { id: "0123456789abcdef", receivedAt: "2026-12-21T23:30:00.000Z", report: report() });
  assert.doesNotMatch(content, /203\.0\.113\.7|MyNotes-Feedback/);
  assert.equal(mails.length, 0);
});

test("a report without technical data or address is enough", async () => {
  const { handle, kept } = service();
  assert.equal((await handle(post(report({ technical: null, email: null, kind: "idea" })))).status, 200);
  assert.equal(kept.length, 1);
});

test("only a POST of JSON", async () => {
  const { handle, kept } = service();
  for (const method of ["GET", "HEAD", "PUT", "DELETE", "OPTIONS"]) {
    const response = await handle(new Request("https://feedback.test/api/report", { method }));
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "POST");
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  }
  for (const type of ["text/plain", "application/x-www-form-urlencoded", "application/jsonp"]) assert.equal((await handle(post(sample, { "Content-Type": type }))).status, 415);
  assert.equal((await handle(post(sample, { "Content-Type": "application/json; charset=utf-8" }))).status, 200);
  assert.equal(kept.length, 1);
});

test("at most 64 KB, whatever the sender declares", async () => {
  const { handle, kept } = service();
  assert.equal((await handle(post(sample + " ".repeat(MAX_BYTES)))).status, 413);
  let sent = 0;
  const endless = new ReadableStream({ pull(controller) { sent += 1; controller.enqueue(new Uint8Array(16 * 1024)); } });
  const request = new Request("https://feedback.test/api/report", { method: "POST", body: endless, duplex: "half", headers: { "Content-Type": "application/json", "Content-Length": "10" } });
  assert.equal((await handle(request)).status, 413);
  assert.ok(sent < 10, `${sent} chunks read`);
  assert.equal((await handle(post(sample.padEnd(MAX_BYTES - 8)))).status, 200, "the limit is in bytes: this one has some long letters");
  assert.equal(kept.length, 1);
});

const refused = {
  "nothing": "", "not JSON": "{", "a list": [], "null": "null", "not UTF-8": new Uint8Array([0x22, 0xff, 0x22]),
  "an unknown field": report({ transcript: "…" }), "an unknown technical field": technical({ path: "x" }),
  "an unknown field in a row": technical({ checks: [{ name: "word", status: "ready", code: null, executable: "x" }] }),
  "a hidden field": sample.replace('"schema"', '"__proto__": {}, "schema"'), "a missing field": (({ email, ...rest }) => rest)(report()),
  "another version": report({ schema: 2 }), "another kind": report({ kind: "spam" }), "no words": report({ text: " \n " }), "too many words": report({ text: "a".repeat(5001) }),
  "half an emoji": sample.replace("Grazie", "\\ud83d"), "a number for a text": report({ text: 5 }), "an object for a text": report({ text: {} }),
  "a path as id": report({ id: "../../../secrets" }), "a line after the id": report({ id: "0123456789abcdef\n" }),
  "two addresses": report({ email: "a@example.org,b@example.org" }), "a header in the address": report({ email: "a@example.org\nBcc: b@example.org" }),
  "too many rows": technical({ errors: Array(11).fill(report().technical.errors[0]) }), "a sentence as a code": technical({ checks: [{ name: "word", status: "missing", code: "Non trovo il file" }] }),
  "a list for the technical data": report({ technical: [] }),
};
for (const [name, body] of Object.entries(refused)) {
  test(`refused: ${name}`, async () => {
    const { handle, kept, mails } = service({ env: MAIL });
    const response = await handle(post(body));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { ok: false, error: "invalid" });
    assert.deepEqual([kept, mails], [[], []]);
  });
}

test("the maintainer gets a mail with the file, and can answer it", async () => {
  const { handle, kept, mails } = service({ env: MAIL });
  assert.equal((await handle(post(sample))).status, 200);
  const [{ url, headers, body }] = mails;
  assert.equal(url, "https://api.resend.com/emails");
  assert.equal(headers.Authorization, "Bearer key-for-tests");
  assert.equal(headers["Idempotency-Key"], "0123456789abcdef");
  assert.deepEqual([body.to, body.reply_to, body.text], [["maintainer@example.org"], "chi@example.org", report().text]);
  assert.equal(body.subject, "[MyNotes] problem · 0.5.3, macOS 15.5, settings/diagnostics · 0123456789abcdef");
  assert.deepEqual(body.attachments, [{ filename: "0123456789abcdef.json", content: Buffer.from(kept[0][1]).toString("base64") }]);
  await handle(post(report({ email: null, technical: null })));
  assert.equal("reply_to" in mails[1].body, false);
  assert.equal(mails[1].body.subject, "[MyNotes] problem · 0123456789abcdef");
});

test("without a key or an address there is no mail", async () => {
  for (const env of [{ RESEND_API_KEY: "key" }, { FEEDBACK_TO: "maintainer@example.org" }]) {
    const { handle, mails } = service({ env });
    assert.equal((await handle(post(sample))).status, 200);
    assert.equal(mails.length, 0);
  }
});

test("a mail that fails does not lose the report", async () => {
  for (const fetch of [async () => new Response("no", { status: 422 }), async () => { throw new TypeError("no network to chi@example.org"); }]) {
    const { handle, kept, logs } = service({ env: MAIL, fetch });
    assert.equal((await handle(post(sample))).status, 200);
    assert.equal(kept.length, 1);
    assert.equal(logs.length, 1);
    assert.doesNotMatch(logs[0], /example\.org|key-for-tests|Word/);
  }
});

test("a report that could not be kept is not a success, and nothing of it is logged", async () => {
  const { handle, mails, logs } = service({ env: MAIL, put: async () => { throw new Error(`cannot write ${sample}`); } });
  const response = await handle(post(sample));
  assert.equal(response.status, 500);
  assert.equal((await response.json()).ok, false);
  assert.equal(mails.length, 0);
  assert.deepEqual(logs, ["report not kept: Error"]);
});
