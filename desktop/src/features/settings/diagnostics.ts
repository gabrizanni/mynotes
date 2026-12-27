/**
 * "Copy report" for Check setup: doctor checks plus versions, with home folders and calendar
 * links removed so the report can be pasted anywhere (UX-SPEC §3 Settings). Pure; tested.
 */
import type { CaptureDashboard, DoctorReport } from "../../rpc";

/** `Mario Rossi`, `D'Angelo`: up to the next slash when there is one, otherwise up to a quote or the end of the line. */
const NAME = String.raw`(?:[^\\/"'` + "`" + String.raw`<>|:*?\r\n]|(?<=\p{L})'(?=\p{L}))`;
const FOLDER = (slash: string) => String.raw`(?:${NAME}{1,64}(?=${slash})|${NAME}+)`;

/**
 * Home folders, on every platform: `/home/<name>`, any `/<Capitalized>/<name>` root (macOS user
 * folders, mounted volumes), the disks of Linux, `C:\<Capitalized>\<name>`, also written with `/`
 * or `\\`, and the shared folders `\\<computer>\<folder>\<name>`. A name can have spaces. Over-redacting a path is harmless; leaking a name is not.
 */
const HOME_PATHS: ReadonlyArray<[RegExp, string]> = [
  [new RegExp(String.raw`\b[A-Za-z]:[\\/]+(?:[A-Z][A-Za-z]+|users|utenti|Documents and Settings)[\\/]+${FOLDER(String.raw`[\\/]`)}`, "gu"), "~"],
  [new RegExp(String.raw`(^|[^\w\\])\\\\[\w.-]+\\(?:${NAME}{1,64}\\)?${FOLDER(String.raw`\\`)}`, "gu"), "$1~"],
  [new RegExp(String.raw`(^|[^\w~])(?:/var)?/home/${FOLDER("/")}`, "gu"), "$1~"],
  [new RegExp(String.raw`(^|[^\w~])(?:/run)?/media/${FOLDER("/")}`, "gu"), "$1~"],
  [new RegExp(String.raw`(^|[^\w~])/(?:[A-Z][A-Za-z]+|users)/${FOLDER("/")}`, "gu"), "$1~"],
];

/** Any http(s) or webcal link, up to whitespace, a quote or an angle bracket. */
const URLS = /\b(?:https?|webcal):\/\/[^\s"'`<>]+/gi;

/**
 * Keep only the scheme and host of a link. Userinfo (`user:secret@`), port, path, query and
 * fragment are dropped: private calendar tokens live in the path or the userinfo. A link the
 * URL parser rejects is removed entirely.
 */
export function redactUrl(link: string): string {
  try {
    const url = new URL(link);
    if (!url.hostname) return "[url removed]";
    return `${url.protocol}//${url.hostname}/…`;
  } catch {
    return "[url removed]";
  }
}

export function redactText(text: string): string {
  let out = text.replace(URLS, (match) => redactUrl(match));
  for (const [pattern, replacement] of HOME_PATHS) out = out.replace(pattern, replacement);
  return out;
}

/** Deep copy with every string redacted (keys stay as they are). */
export function redact<T>(value: T): T {
  if (typeof value === "string") return redactText(value) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => redact(item)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = redact(item);
    return out as T;
  }
  return value;
}

export interface ReportInput {
  doctor: DoctorReport | null;
  dashboard: CaptureDashboard | null;
  appVersion: string;
  platform: string;
  now: Date;
}

export function buildReport({ doctor, dashboard, appVersion, platform, now }: ReportInput): string {
  const report = {
    generatedAt: now.toISOString(),
    app: { name: "MyNotes", version: appVersion, platform },
    doctor,
    recorder: dashboard
      ? {
          enabled: dashboard.enabled,
          paused: dashboard.paused,
          running: dashboard.running,
          microphone: dashboard.runtime.microphonePermission ?? null,
          calendars: dashboard.sources.map((source) => ({
            label: source.label,
            host: source.host,
            timezone: source.timezone,
            lastSuccess: source.lastSuccess ?? null,
            code: source.code ?? null,
            error: source.error ?? null,
          })),
        }
      : null,
  };
  return JSON.stringify(redact(report), null, 2);
}

/** The program and the model that transcribe are here, and nobody has tried them yet: they are not missing. */
export function speechUnchecked(check: DoctorReport["checks"][string] | undefined): boolean {
  return check !== undefined && check.status !== "ready" && Boolean(check.executable) && check.model_present === true;
}

/** Order checks the way a student reads them; unknown checks go last. */
export const CHECK_ORDER = ["installation", "agent", "transcription", "word", "capture"];

export function sortedChecks(doctor: DoctorReport | null): Array<[string, DoctorReport["checks"][string]]> {
  const entries = Object.entries(doctor?.checks ?? {});
  const rank = (name: string) => {
    const index = CHECK_ORDER.indexOf(name);
    return index === -1 ? CHECK_ORDER.length : index;
  };
  return entries.sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
}
