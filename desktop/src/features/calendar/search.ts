/**
 * What some words find in the titles of a calendar, before the engine is asked to record it. Pure.
 * The engine decides (`capture.addSearch`); this only shows it first, on the same cases as the engine:
 * tests/fixtures/calendar-search.json.
 */
import type { CaptureDashboard, CaptureSource } from "../../rpc";

export type Courses = ReadonlyArray<{ readonly code: string; readonly name: string }>;

/** Fewer letters and digits would find half the calendar; the engine takes no longer text. */
const LEAST = 3;
export const LONGEST = 80;

/** Whole words, without case or punctuation. Upper case first: it is where "ß" and "ss" are the same, as for the engine. */
export function titleKey(title: string): string {
  const folded = title.normalize("NFKC").toUpperCase().toLowerCase().replaceAll("ς", "σ");
  return (folded.match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
}

/** Whether a title has these words, one after the other; the last can be only begun. */
export function titleHas(title: string, text: string): boolean {
  const words = titleKey(text);
  return words !== "" && ` ${titleKey(title)}`.includes(` ${words}`);
}

const hasWhole = (title: string, words: string): boolean => ` ${titleKey(title)} `.includes(` ${titleKey(words)} `);

export const isSearchable = (text: string): boolean => [...titleKey(text).replaceAll(" ", "")].length >= LEAST && [...text].length <= LONGEST;

/** The engine takes no rules for an older calendar, which has its own. */
export const takesRules = (source: CaptureSource): boolean => source.importMode === "courses" || source.importMode === "all_timed";

export interface FoundTitle {
  readonly key: string;
  readonly title: string;
  /** The course they are of now; null without one. */
  readonly courseCode: string | null;
  readonly courseName: string | null;
  /** How many have not begun yet, and the first of them. */
  readonly count: number;
  readonly next: Date;
  /** A search changes nothing for them: the student said what this name is, or their course has a longer name with the same words. */
  readonly keeps: boolean;
}

/** The names of a calendar with the events that pass `has`, by their title and that name. One that has begun keeps its course: it is not there. */
export function namesWith(source: CaptureSource, dashboard: CaptureDashboard, courses: Courses, now: Date, has: (title: string, name: string) => boolean): FoundTitle[] {
  const events = new Map(dashboard.events.map((event) => [event.id, event]));
  const names = new Map(courses.map((course) => [course.code, course.name]));
  const said = new Set(source.mappings.flatMap((rule) => (rule.exact ? [titleKey(rule.match)] : [])));
  return (source.titles ?? []).flatMap((row) => {
    const mine = row.eventIDs.flatMap((id) => events.get(id) ?? []).filter((event) => Date.parse(event.startsAt) > now.getTime() && has(event.title, row.title));
    const [first] = mine;
    if (!first) return [];
    return {
      key: `${row.courseCode ?? ""}/${row.title}`,
      title: row.title,
      courseCode: row.courseCode,
      courseName: row.courseCode && (names.get(row.courseCode) ?? row.courseCode),
      count: mine.length,
      next: new Date(mine.reduce((soonest, event) => (event.startsAt < soonest ? event.startsAt : soonest), first.startsAt)),
      keeps: said.has(titleKey(row.title)) || mine.some((event) => said.has(titleKey(event.title))),
    };
  });
}

/** The names that these words find in a calendar. */
export function findTitles(source: CaptureSource, dashboard: CaptureDashboard, courses: Courses, text: string, now: Date): FoundTitle[] {
  // "Matematica" says nothing of what has the whole "Matematica finanziaria": the name of a course, or words already kept.
  const saysMore = (words: string) => titleHas(words, text) && !titleHas(text, words);
  const kept = savedSearches(source, courses).filter(({ courseCode }) => courses.some((course) => course.code === courseCode));
  const longer = ({ title, courseName }: FoundTitle) =>
    (courseName !== null && hasWhole(title, courseName) && saysMore(courseName)) || kept.some((search) => titleHas(title, search.text) && saysMore(search.text));
  return namesWith(source, dashboard, courses, now, (title) => titleHas(title, text)).map((row) => (longer(row) ? { ...row, keeps: true } : row));
}

/** Those that a search for this course records, with what it has already. */
export const recordedFor = (found: readonly FoundTitle[], course: string | null): FoundTitle[] => found.filter((row) => !row.keeps || (row.courseCode !== null && row.courseCode === course));

export const countOf = (found: readonly FoundTitle[]): number => found.reduce((sum, row) => sum + row.count, 0);

export interface SavedSearch {
  readonly text: string;
  readonly courseCode: string;
  readonly courseName: string;
}

export function savedSearches(source: CaptureSource, courses: Courses): SavedSearch[] {
  return source.mappings.flatMap(({ match, courseCode, search }) =>
    search && courseCode !== null ? [{ text: match, courseCode, courseName: courses.find((course) => course.code === courseCode)?.name ?? courseCode }] : [],
  );
}
