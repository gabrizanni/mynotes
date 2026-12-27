/**
 * A course added later opens the same pages as the first setup, in a window of its own. Where it was
 * asked from is kept in memory only (as in library/importRequest.ts): when it closes, the student is
 * back there, and what was waiting for its course is as it was left, with the new one chosen.
 */
import type { AppActions } from "../../state";
import type { Route } from "../../state/routes";

/** What was being given a course, as the student left it. `course`: the code chosen until then. */
export type Waiting =
  /** The details of a recording in Library. `number`: null while it is only proposed. */
  | { readonly kind: "recording"; readonly item: string; readonly number: string | null; readonly course: string | null }
  /** Many of them, in "Sort into courses". */
  | { readonly kind: "sort"; readonly ticks: ReadonlyMap<string, boolean>; readonly numbers: ReadonlyMap<string, string>; readonly transcribe: boolean; readonly course: string | null }
  /** A lesson in Calendar: which one is in the address to go back to. `all`: with every lesson of its name. */
  | { readonly kind: "lesson"; readonly all: boolean; readonly course: string | null }
  /** A name in a calendar, among what it records (calendar/CalendarTitles.tsx). */
  | { readonly kind: "title"; readonly source: string; readonly title: string; readonly course: string | null }
  /** The words of a search in a calendar (calendar/CalendarSearch.tsx). */
  | { readonly kind: "search"; readonly source: string; readonly text: string; readonly course: string | null };

type Kind = Waiting["kind"];

interface Asked {
  back: Route;
  waiting?: Waiting;
  /** What the course is most likely called. */
  name?: string;
}

let asked: Asked | null = null;
let answer: Waiting | null = null;

export function askNewCourse(ui: AppActions["ui"], back: Route, about: Omit<Asked, "back"> = {}): void {
  asked = { ...about, back };
  ui.navigate({ name: "new-course", step: "course" });
}

export function suggestedName(): string {
  return asked?.name ?? "";
}

/** `course`: the one to go on with; null when nothing was added. */
export function closeNewCourse({ ui }: AppActions, course: string | null): void {
  const { back = { name: "courses" }, waiting = null } = asked ?? {};
  asked = null;
  answer = waiting && { ...waiting, course: course ?? waiting.course };
  ui.navigate(course && !waiting ? { name: "course", code: course, tab: "lessons" } : back);
}

/** Once, for the page that asked: on another page nothing waits any more. */
export function consumeWaiting<K extends Kind>(...kinds: readonly K[]): Extract<Waiting, { kind: K }> | null {
  const value = answer;
  answer = null;
  return value && (kinds as readonly Kind[]).includes(value.kind) ? (value as Extract<Waiting, { kind: K }>) : null;
}
