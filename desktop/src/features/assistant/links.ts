/**
 * Where a link of a reply leads (pure). The reply is not trusted: a file must be a document or a
 * recording with its full path, a web page must be http or https, a screen of the app must be in the
 * table below, and everything else stays text. Rust checks again when the student clicks a file or a
 * web page (`paths.rs`, `external.rs`).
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
  | { readonly kind: "screen"; readonly route: Route; readonly name: Readonly<Record<Lang, string>>; readonly course: string | null };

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
  // `<path with spaces>`, and the line number an agent adds to a file it read.
  const target = raw.trim().replace(/^<(.*)>$/, "$1").replace(/(\.[a-z0-9]{2,4}):\d+(?:[:-]\d+)*$/i, "$1");
  if (SCREEN.test(target)) return screenOf(target);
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
