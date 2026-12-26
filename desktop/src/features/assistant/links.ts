/**
 * Where a link of a reply leads (pure). The reply is not trusted: a file must be a document or a
 * recording with its full path, a web page must be http or https, a screen of the app must be in the
 * table below, a proposal for a calendar must be one of two, and everything else stays text. Rust
 * checks again when the student clicks a file or a web page (`paths.rs`, `external.rs`).
 */
// The engine's table: the assistant is told these screens and no others (`serve_assistant.py`).
import screens from "../../../../src/mynotes/resources/assistant-map.json";
import type { Lang } from "../../i18n/lang";
import { parseRoute, type Route } from "../../state/routes";

export const DESTINATIONS = screens.destinations;

export type Link =
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "web"; readonly url: string; readonly host: string }
  /** `name`: what the app calls the screen. `course`: the code, for a screen of one course. */
  | { readonly kind: "screen"; readonly route: Route; readonly name: Readonly<Record<Lang, string>>; readonly course: string | null }
  /** A change for the student to confirm: whether it can be made is said by proposals.ts. */
  | { readonly kind: "proposal"; readonly proposal: Proposal };

export type Proposal =
  /** What has these words in its title is of this course, and is recorded. */
  | { readonly kind: "record"; readonly source: string; readonly course: string; readonly text: string }
  /** What has this name is not a lesson. */
  | { readonly kind: "skip"; readonly source: string; readonly title: string };

const SCREEN = /^mynotes:\/{1,2}/i;
const COURSE = "([A-Za-z0-9][A-Za-z0-9_-]{0,31})";
const SCREENS = DESTINATIONS.map(({ path, it, en }) => ({ pattern: new RegExp(`^${path.replace("{course}", COURSE)}$`), name: { it, en } }));

/** `mynotes:/settings/calendars`: only an address of the table, whole. */
function screenOf(target: string): Link | null {
  const path = target.replace(SCREEN, "");
  for (const { pattern, name } of SCREENS) {
    const match = pattern.exec(path);
    if (match) return { kind: "screen", route: parseRoute(`#/${path}`), name, course: match[1] ?? null };
  }
  return null;
}

/** Wider than `CONTROL`: these values end up in the words of a button and in the rules of a calendar. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/u;
/** They would close the quotes that the button puts around the words. A title is shown as the calendar has it. */
const QUOTES = /["«»“”„]/;
const LONGEST = 300;

/** The values of `a=1&b=2`: all of `names` once and nothing else, or null. */
function fields<Name extends string>(query: string, names: readonly Name[]): Record<Name, string> | null {
  const found = new Map<string, string>();
  for (const pair of query.split("&")) {
    const [name = "", raw, ...more] = pair.split("=");
    if (raw === undefined || more.length > 0 || found.has(name)) return null;
    try {
      const value = decodeURIComponent(raw);
      if (value.trim() === "" || value.length > LONGEST || HIDDEN.test(value)) return null;
      found.set(name, value.trim());
    } catch {
      return null;
    }
  }
  return found.size === names.length && names.every((name) => found.has(name)) ? (Object.fromEntries(found) as Record<Name, string>) : null;
}

/** `mynotes:/calendar/record?source=…&course=…&text=…` and `mynotes:/calendar/skip?source=…&title=…`, whole. */
function proposalOf(target: string): Link | null {
  const [path, query, ...more] = target.replace(SCREEN, "").split("?");
  if (query === undefined || more.length > 0) return null;
  if (path === "calendar/record") {
    const values = fields(query, ["source", "course", "text"]);
    return values && new RegExp(`^${COURSE}$`).test(values.course) && !QUOTES.test(values.text) ? { kind: "proposal", proposal: { kind: "record", ...values } } : null;
  }
  const values = path === "calendar/skip" ? fields(query, ["source", "title"]) : null;
  return values && { kind: "proposal", proposal: { kind: "skip", ...values } };
}

/** The same list as `OPENABLE_EXTENSIONS` in paths.rs: nothing that runs. */
const DOCUMENT = /\.(?:docx|pdf|txt|md|m4a|mp3|wav|pptx?|xlsx|png|jpe?g)$/i;
const FULL_PATH = /^(?:\/(?![/\\])|[a-z]:[/\\](?![/\\]))/i;
/** Characters that are not seen, or that turn the text around: a name must be what it looks like. */
const CONTROL = /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** The full path of a document, as it is on the disk. */
export function documentPath(path: string): string | null {
  return FULL_PATH.test(path) && DOCUMENT.test(path) && !CONTROL.test(path) && !path.split(/[\\/]/).includes("..") ? path : null;
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path; // A name with a "%" of its own, written as it is.
  }
}

/** `raw` is what is between the brackets of `[name](raw)`, or a bare address. */
export function linkOf(raw: string): Link | null {
  const address = raw.trim().replace(/^<(.*)>$/, "$1"); // `<path with spaces>`
  if (SCREEN.test(address)) return screenOf(address) ?? proposalOf(address);
  // The line number an agent adds to a file it read.
  const target = address.replace(/(\.[a-z0-9]{2,4}):\d+(?:[:-]\d+)*$/i, "$1");
  if (/^https?:\/\//i.test(target) && !CONTROL.test(target)) {
    try {
      const url = new URL(target);
      return url.username || url.password ? null : { kind: "web", url: url.href, host: url.host };
    } catch {
      return null;
    }
  }
  const path = documentPath(decoded(target));
  return path === null ? null : { kind: "file", path };
}

/** An address or a path that does not open: its name is shown, and the rest is in the tooltip. */
export function isAddress(raw: string): boolean {
  return /[\\/]|^<?[a-z][a-z0-9+.-]*:/i.test(raw);
}
