/**
 * A course added later opens the same pages as the first setup, in a window of its own. Where it was
 * asked from is kept in memory only (as in library/importRequest.ts): when it closes, the student is
 * back there, and a recording waiting for its course finds the new one chosen.
 */
import type { AppActions } from "../../state";
import type { Route } from "../../state/routes";

/** The recording that was being assigned, as the student left it. */
export interface Assigning {
  item: string;
  number: string;
  course: string | null;
}

interface Asked {
  back: Route;
  /** The recording waiting for the course. */
  assigning?: Assigning;
  /** The lesson of the calendar waiting for it: MyNotes recognises the course by this name. */
  name?: string;
}

let asked: Asked | null = null;
let answer: Assigning | null = null;

export function askNewCourse(ui: AppActions["ui"], back: Route, about: Omit<Asked, "back"> = {}): void {
  asked = { ...about, back };
  ui.navigate({ name: "new-course", step: "course" });
}

export function suggestedName(): string {
  return asked?.name ?? "";
}

/** `course`: the one to go on with; null when nothing was added. */
export function closeNewCourse({ ui, capture }: AppActions, course: string | null): void {
  const { back = { name: "courses" }, assigning = null, name } = asked ?? {};
  asked = null;
  answer = assigning && { ...assigning, course: course ?? assigning.course };
  // The lessons waiting in the calendar find their course when it is read again.
  if (course && name !== undefined) void capture.syncCalendars();
  ui.navigate(course && !assigning && name === undefined ? { name: "course", code: course, tab: "lessons" } : back);
}

export function consumeAssigning(): Assigning | null {
  const value = answer;
  answer = null;
  return value;
}
