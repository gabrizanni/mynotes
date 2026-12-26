/** What a calendar records, by title: pure view-model of `titles` in `capture.dashboard`. */
import type { CaptureDashboard, CaptureSource } from "../../rpc";

export interface TitleDate {
  readonly id: string;
  readonly start: Date;
  readonly end: Date;
  /** Why it is not recorded, when others with its name are: at the time of another lesson, or left out. */
  readonly flag: "clash" | "excluded" | null;
}

export interface TitleRow {
  readonly key: string;
  readonly title: string;
  readonly courseCode: string | null;
  /** Null without a course. */
  readonly courseName: string | null;
  /** How many are still to come, and how many of them are recorded. */
  readonly count: number;
  readonly records: number;
  readonly next: Date;
  readonly dates: readonly TitleDate[];
  /** The one that takes a course for all of them, with a rule on their name; null when its calendar decides. */
  readonly recordingId: string | null;
}

export interface CalendarTitles {
  readonly recorded: readonly TitleRow[];
  readonly others: readonly TitleRow[];
}

/** Null while the engine has not said. */
export function calendarTitles(source: CaptureSource, dashboard: CaptureDashboard, courses: ReadonlyArray<{ code: string; name: string }>, now: Date): CalendarTitles | null {
  if (!source.titles) return null;
  const events = new Map(dashboard.events.map((event) => [event.id, event]));
  const names = new Map(courses.map((course) => [course.code, course.name]));
  // An older calendar has its own rules, which these choices do not change.
  const takesRules = source.importMode === "courses" || source.importMode === "all_timed";
  const rows = source.titles.map((row): TitleRow => {
    const mine = row.eventIDs.flatMap((id) => events.get(id) ?? []);
    // One that has begun may be being recorded: it keeps its course until it ends.
    const ahead = mine.find((event) => event.recordingID && Date.parse(event.startsAt) > now.getTime());
    return {
      key: `${row.courseCode ?? ""}/${row.title}`,
      title: row.title,
      courseCode: row.courseCode,
      courseName: row.courseCode && (names.get(row.courseCode) ?? row.courseCode),
      count: row.count,
      records: row.records,
      next: new Date(row.next),
      dates: mine.map((event) => ({
        id: event.id,
        start: new Date(event.startsAt),
        end: new Date(event.endsAt),
        flag: event.eligibility === "SCHEDULED" || event.reasonCode === "NOT_A_LESSON" ? null : event.eligibility === "CONFLICT" ? "clash" : "excluded",
      })),
      recordingId: takesRules ? (ahead?.recordingID ?? null) : null,
    };
  });
  return { recorded: rows.filter((row) => row.records > 0), others: rows.filter((row) => row.records === 0) };
}

export type CalendarQuestion =
  /** Every event of this calendar is recorded, and nobody was asked whether `events` of them, without a course, are lessons. */
  | { readonly kind: "everything"; readonly source: CaptureSource; readonly events: number }
  /** Calendars are connected, but no event has the name of a course: nothing is recorded. */
  | { readonly kind: "nothing" };

/** The events without a course that the microphone records in a calendar connected before this was asked; 0 when there is nothing to ask. */
export function unasked(source: CaptureSource): number {
  if (source.importMode !== "all_timed" || source.modeChosen) return 0;
  return (source.titles ?? []).reduce((sum, row) => sum + (row.courseCode === null ? row.records : 0), 0);
}

/** The calendar has events, and none of them is recorded. */
export const nothingRecorded = (source: CaptureSource): boolean => Boolean(source.titles?.length) && source.titles?.every((row) => row.records === 0) === true;

/** What the student has to say of their calendars before the recorder can be right about them. */
export function calendarQuestions(dashboard: CaptureDashboard | null, now: Date): CalendarQuestion[] {
  if (!dashboard) return [];
  const everything = dashboard.sources.flatMap((source) => {
    const events = unasked(source);
    return events > 0 ? [{ kind: "everything" as const, source, events }] : [];
  });
  const records = dashboard.events.some((event) => (event.eligibility === "SCHEDULED" || event.eligibility === "CONFLICT") && Date.parse(event.endsAt) > now.getTime());
  const silent = !records && dashboard.sources.some((source) => source.importMode === "courses" && (source.titles?.length ?? 0) > 0);
  return silent ? [{ kind: "nothing" }] : everything;
}
