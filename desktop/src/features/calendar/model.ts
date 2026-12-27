/**
 * Calendar view-model: pure date and layout logic, unit-tested in model.test.ts.
 *
 * Calendar layout rules:
 * - weeks start on Monday; a month grid is always 42 days from the Monday before the 1st;
 * - days are real intervals in the display time zone, so a daylight-saving day has 23 or 25
 *   hour rows and blocks are placed by elapsed minutes since local midnight;
 * - a lesson crossing midnight is clipped to each day it touches ("continued" marks the part
 *   after midnight);
 * - horizontal space is shared only inside a connected group of overlapping blocks, never
 *   across unrelated hours of the same day; a block spans free columns to its right.
 *
 * Every function takes the IANA zone explicitly; the page passes the computer's own zone.
 */
import type { ChipKind } from "../../components/StatusChip";
import type { CaptureDashboard, CaptureEvent, CaptureSession, Library } from "../../rpc";
import { isTranscribed, lectureIdOf, leftCalendar, lessonOfEvent, needsAudio, needsCourse, pastRecording, recordingsOf } from "../../rpc/lessons";
import { attempts, failedAttempt, liveRecording, liveStatus } from "../../rpc/recorder";
import type { NameRule } from "../../state/slices/capture";

const MINUTE = 60_000;
const HOUR = 3_600_000;

// ---------------------------------------------------------------------------------------------
// Zoned dates
// ---------------------------------------------------------------------------------------------

export interface ZonedParts {
  year: number;
  /** 1–12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** ISO weekday: 1 Monday … 7 Sunday. */
  weekday: number;
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const partFormatters = new Map<string, Intl.DateTimeFormat>();

function partFormatter(zone: string): Intl.DateTimeFormat {
  let formatter = partFormatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      weekday: "short",
    });
    partFormatters.set(zone, formatter);
  }
  return formatter;
}

export function zonedParts(date: Date, zone: string): ZonedParts {
  const values: Record<string, string> = {};
  for (const part of partFormatter(zone).formatToParts(date)) values[part.type] = part.value;
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour) % 24,
    minute: Number(values.minute),
    second: Number(values.second),
    weekday: WEEKDAYS[values.weekday ?? ""] ?? 1,
  };
}

/** Offset of `zone` from UTC at instant `ms`, in milliseconds (CET → +3 600 000). */
export function zoneOffset(ms: number, zone: string): number {
  const p = zonedParts(new Date(ms), zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** The instant whose wall clock in `zone` reads the given date and time. */
export function zonedTime(year: number, month: number, day: number, hour: number, minute: number, zone: string): Date {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const first = wall - zoneOffset(wall, zone);
  return new Date(wall - zoneOffset(first, zone));
}

/** Local midnight of the day that contains `date` (the first instant of that day). */
export function startOfDay(date: Date, zone: string): Date {
  const p = zonedParts(date, zone);
  let start = zonedTime(p.year, p.month, p.day, 0, 0, zone);
  // Zones that skip midnight on a transition start the day at 01:00.
  while (zonedParts(start, zone).day !== p.day) start = new Date(start.getTime() + HOUR);
  return start;
}

/** Midnight `days` calendar days after the day of `date` (DST-safe: not 24 h steps). */
export function addDays(date: Date, days: number, zone: string): Date {
  const p = zonedParts(date, zone);
  const target = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return startOfDay(zonedTime(target.getUTCFullYear(), target.getUTCMonth() + 1, target.getUTCDate(), 12, 0, zone), zone);
}

export function sameDay(a: Date, b: Date, zone: string): boolean {
  return dayKey(a, zone) === dayKey(b, zone);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-DD` in `zone`; also the `d=` URL parameter. */
export function dayKey(date: Date, zone: string): string {
  const p = zonedParts(date, zone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** Parse the `d=` URL parameter; noon keeps the day stable across offsets. */
export function parseDayKey(value: string | null, zone: string): Date | null {
  const match = value ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return zonedTime(year, month, day, 12, 0, zone);
}

export interface DayInterval {
  start: Date;
  end: Date;
}

export function dayInterval(day: Date, zone: string): DayInterval {
  return { start: startOfDay(day, zone), end: addDays(day, 1, zone) };
}

/** The seven days (Monday first) of the week that contains `date`. */
export function weekDays(date: Date, zone: string): Date[] {
  const offset = zonedParts(date, zone).weekday - 1;
  const monday = addDays(date, -offset, zone);
  return Array.from({ length: 7 }, (_, index) => addDays(monday, index, zone));
}

/** Always 42 days (6 weeks), starting on the Monday on or before the 1st of the month. */
export function monthDays(date: Date, zone: string): Date[] {
  const p = zonedParts(date, zone);
  const first = zonedTime(p.year, p.month, 1, 12, 0, zone);
  const [monday] = weekDays(first, zone);
  const start = monday ?? startOfDay(first, zone);
  return Array.from({ length: 42 }, (_, index) => addDays(start, index, zone));
}

/** Move the anchor by whole weeks or months; months land on the 1st. */
export function shiftAnchor(anchor: Date, view: "week" | "month", delta: number, zone: string): Date {
  if (view === "week") return zonedTime(...ymd(addDays(anchor, delta * 7, zone), zone), 12, 0, zone);
  const p = zonedParts(anchor, zone);
  const target = new Date(Date.UTC(p.year, p.month - 1 + delta, 1));
  return zonedTime(target.getUTCFullYear(), target.getUTCMonth() + 1, 1, 12, 0, zone);
}

function ymd(date: Date, zone: string): [number, number, number] {
  const p = zonedParts(date, zone);
  return [p.year, p.month, p.day];
}

/** The part of [start, end) inside `day`, or null when they do not meet. */
export function clipped(start: Date, end: Date, day: Date, zone: string): DayInterval | null {
  const bounds = dayInterval(day, zone);
  const from = Math.max(start.getTime(), bounds.start.getTime());
  const through = Math.min(end.getTime(), bounds.end.getTime());
  return from < through ? { start: new Date(from), end: new Date(through) } : null;
}

/** Minutes since the start of `day` (elapsed time, so DST days stay honest). */
export function timelineMinute(date: Date, day: Date, zone: string): number {
  return (date.getTime() - startOfDay(day, zone).getTime()) / MINUTE;
}

export interface HourMark {
  at: Date;
  /** Wall-clock hour, 0–23 (repeats once on the autumn transition). */
  hour: number;
  /** Minutes from the top of the column. */
  minute: number;
}

/** One mark per real hour of the day: 23, 24 or 25 of them. */
export function hourMarks(day: Date, zone: string): HourMark[] {
  const { start, end } = dayInterval(day, zone);
  const marks: HourMark[] = [];
  for (let t = start.getTime(); t < end.getTime(); t += HOUR) {
    marks.push({ at: new Date(t), hour: zonedParts(new Date(t), zone).hour, minute: (t - start.getTime()) / MINUTE });
  }
  return marks;
}

// ---------------------------------------------------------------------------------------------
// Time zone labels
// ---------------------------------------------------------------------------------------------

/** Short zone name at an instant: "CET", "CEST", "GMT+1" (depends on the locale's data). */
export function zoneAbbreviation(date: Date, zone: string, locale: string): string {
  const part = new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: "short" }).formatToParts(date).find((item) => item.type === "timeZoneName");
  return part?.value ?? zone;
}

/** "Europe/Rome · CET": the zone the grid uses, written under the toolbar. */
export function displayZoneLabel(date: Date, zone: string, locale: string): string {
  return `${zone} · ${zoneAbbreviation(date, zone, locale)}`;
}

/**
 * When a lesson's calendar uses another zone, its original wall time:
 * "26 Nov, 08:00 GMT · Europe/London". Null when the zones match (Swift `originalTimeLabel`).
 */
export function originalTimeLabel(date: Date, eventZone: string, displayZone: string, locale: string): string | null {
  if (!eventZone || eventZone === displayZone) return null;
  try {
    const text = new Intl.DateTimeFormat(locale, {
      timeZone: eventZone,
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(date);
    return `${text} ${zoneAbbreviation(date, eventZone, locale)} · ${eventZone}`;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Placements
// ---------------------------------------------------------------------------------------------

export interface Timed {
  id: string;
  start: Date;
  end: Date;
}

export interface Placement<T extends Timed> {
  item: T;
  /** Clipped to the day. */
  start: Date;
  end: Date;
  /** Minutes from the top of the day column. */
  top: number;
  /** Height in minutes, at least `minimumMinutes`. */
  height: number;
  column: number;
  columnCount: number;
  span: number;
  /** The lesson started the day before (shown with a continuation mark). */
  continued: boolean;
}

/**
 * Lay out one day. Items are sorted by start, then longer first, then id; overlapping items
 * form a connected group whose columns are assigned greedily; each block then spans every
 * free column to its right. `minimumMinutes` keeps very short blocks tappable and counts
 * for overlaps, like the Swift version.
 */
export function placements<T extends Timed>(items: readonly T[], day: Date, zone: string, minimumMinutes = 0): Placement<T>[] {
  const dayStart = startOfDay(day, zone).getTime();
  type Entry = Placement<T> & { endMs: number; startMs: number };
  const entries: Entry[] = [];
  for (const item of items) {
    const segment = clipped(item.start, item.end, day, zone);
    if (!segment) continue;
    const startMs = segment.start.getTime();
    const endMs = Math.max(segment.end.getTime(), startMs + minimumMinutes * MINUTE);
    entries.push({
      item,
      start: segment.start,
      end: segment.end,
      startMs,
      endMs,
      top: (startMs - dayStart) / MINUTE,
      height: (endMs - startMs) / MINUTE,
      column: 0,
      columnCount: 1,
      span: 1,
      continued: item.start.getTime() < startMs,
    });
  }
  entries.sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs || a.item.id.localeCompare(b.item.id));

  const groups: Entry[][] = [];
  let groupEnd = -Infinity;
  for (const entry of entries) {
    const last = groups[groups.length - 1];
    if (!last || entry.startMs >= groupEnd) {
      groups.push([entry]);
      groupEnd = entry.endMs;
    } else {
      last.push(entry);
      groupEnd = Math.max(groupEnd, entry.endMs);
    }
  }

  const result: Placement<T>[] = [];
  for (const group of groups) {
    const ends: number[] = [];
    for (const entry of group) {
      let column = ends.findIndex((end) => end <= entry.startMs);
      if (column === -1) {
        column = ends.length;
        ends.push(entry.endMs);
      } else {
        ends[column] = entry.endMs;
      }
      entry.column = column;
    }
    for (const entry of group) {
      entry.columnCount = ends.length;
      let span = 1;
      for (let column = entry.column + 1; column < ends.length; column += 1) {
        const blocked = group.some((other) => other.column === column && other.startMs < entry.endMs && other.endMs > entry.startMs);
        if (blocked) break;
        span += 1;
      }
      entry.span = span;
      const { endMs: _endMs, startMs: _startMs, ...placement } = entry;
      result.push(placement);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Lessons from the recorder dashboard
// ---------------------------------------------------------------------------------------------

export const TINT_COUNT = 6;

export interface CalendarChip {
  kind: ChipKind;
  status: string;
}

/** Why a lesson still to come will not be recorded by itself. */
export type NotRecorded =
  | "off"
  /** On, but not running: it has to be started again. */
  | "stopped"
  | "paused"
  /** The system does not let MyNotes use the microphone. */
  | "microphone"
  /** At the same time as another one: the recorder takes neither. */
  | "clash"
  /** Another one has its course and number: the recorder takes neither. */
  | "sameNumber"
  /** Another one is the same lesson, as when two calendars have it. */
  | "sameLesson"
  /** Another one at the same time is recorded in its place. */
  | "otherLesson"
  /** Left out here, by the student. */
  | "excluded"
  /** Its calendar has it, but it is not of a course: only lessons are recorded. */
  | "notALesson"
  /** Cancelled in its calendar. */
  | "cancelled"
  /** No longer in its calendar. */
  | "gone"
  /** The calendar gives a time that cannot be. */
  | "invalid";

export type RecordingPlan = { readonly records: true } | { readonly records: false; readonly why: NotRecorded };

export interface CalendarLesson extends Timed {
  eventId: string;
  title: string;
  courseCode: string | null;
  courseName: string;
  lessonNumber: number | null;
  lectureId: string | null;
  /** The calendar's own zone (source timezone). */
  timezone: string;
  /** The engine found another lesson at the same time, or with the same course and number: neither is recorded. */
  clash: boolean;
  /** Recorded all the same, but notes need a course. */
  needsCourse: boolean;
  /** Still to come, and not recorded because it has no course: with one it is a lesson. */
  notALesson: boolean;
  /** What to give a course to (`capture.assign`); null for a lesson whose course the calendar's own rules decide. */
  recordingId: string | null;
  /** Its calendar takes a rule for every event with a name. */
  takesRules: boolean;
  /** Not recorded for a reason of its own: cancelled, left out here, or no longer good in the calendar. */
  excluded: boolean;
  /** On now, in the recorder. */
  live: boolean;
  /** Null once it has begun: then `recording` says how it went. */
  plan: RecordingPlan | null;
  /** The lesson's page: its own id, which no other lesson shares. */
  pageId: string | null;
  recordingEnabled: boolean;
  localChanges: boolean;
  /** Added in MyNotes ("Schedule lesson"), not from a calendar feed. */
  special: boolean;
  sourceLabel: string | null;
  /** 1–6, stable per course; unassigned lessons use the stone tint. */
  tint: number;
  recording: CalendarChip;
  /** The attempt at recording it that failed, while it has no audio. */
  failed: CaptureSession | null;
  transcription: CalendarChip | null;
}

export interface LessonsInput {
  dashboard: CaptureDashboard | null;
  library: Library | null;
  now: Date;
}

const UNASSIGNED_TINT = 5;

/** Stable tint per course: order of the course list, wrapping after six. */
export function tintFor(courseCode: string | null, courseOrder: readonly string[]): number {
  if (!courseCode) return UNASSIGNED_TINT;
  const index = courseOrder.indexOf(courseCode);
  if (index >= 0) return (index % TINT_COUNT) + 1;
  let hash = 0;
  for (const char of courseCode) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return (hash % TINT_COUNT) + 1;
}

function whyNot(event: CaptureEvent, all: readonly CaptureEvent[], dashboard: CaptureDashboard): NotRecorded | null {
  if (event.eligibility === "CANCELLED") {
    if (event.reasonCode === "NOT_A_LESSON") return "notALesson";
    if (event.reasonCode === "LOCAL_EXCLUSION" || !event.recordingEnabled) return "excluded";
    return event.reasonCode === "SAME_LESSON" ? "sameLesson" : event.reasonCode === "OTHER_LESSON" ? "otherLesson" : "cancelled";
  }
  // A course that is gone keeps an event from the recorder; so does whatever else its calendar got wrong.
  if (event.eligibility === "NEEDS_REVIEW") return event.reasonCode === "EVENT_DISAPPEARED" ? "gone" : "invalid";
  if (event.eligibility === "CONFLICT") {
    const overlaps = all.some((other) => other !== event && other.eligibility === "CONFLICT" && other.startsAt < event.endsAt && event.startsAt < other.endsAt);
    return overlaps ? "clash" : "sameNumber";
  }
  if (!dashboard.enabled) return "off";
  if (dashboard.running === false) return "stopped";
  const microphone = dashboard.runtime.microphonePermission;
  if (microphone === "DENIED" || microphone === "RESTRICTED") return "microphone";
  return dashboard.paused ? "paused" : null;
}

/** So close to a lesson, a recording started now would take its place. */
const SOON_MS = 600_000;

/** When the recorder starts a lesson: before it begins, by the margin chosen in Settings. */
export const recordingStart = (event: CaptureEvent): Date => new Date(event.recordAt ?? event.startsAt);

/** The lesson that the recorder is about to start by itself: within ten minutes, or on now and not tried yet. */
export function startsByItself(dashboard: CaptureDashboard | null, now: Date): CaptureEvent | null {
  if (!dashboard) return null;
  const tried = new Set((dashboard.runtime.sessions ?? []).map((session) => session.event.id));
  const soon = dashboard.events.filter(
    (event) => recordingStart(event).getTime() - now.getTime() <= SOON_MS && Date.parse(event.endsAt) > now.getTime() && !tried.has(event.id) && whyNot(event, dashboard.events, dashboard) === null,
  );
  return soon.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))[0] ?? null;
}

export function calendarLessons({ dashboard, library, now }: LessonsInput): CalendarLesson[] {
  if (!dashboard) return [];
  const courseOrder = dashboard.courses.map((course) => course.code);
  const names = new Map(dashboard.courses.map((course) => [course.code, course.name]));
  const sources = new Map(dashboard.sources.map((source) => [source.sourceID, source]));
  const live = liveRecording(dashboard);
  const sessions = new Map(attempts(dashboard).map((session) => [session.event.id, session]));
  const transcription = new Map<string, string>();
  for (const recording of library?.recordings ?? []) {
    if (recording.lecture_id && recording.transcription_status) transcription.set(recording.lecture_id, recording.transcription_status);
  }
  // A lesson added here and then deleted is gone; one of a calendar stays there, not recorded.
  const lessons = library?.lessons ?? [];
  const deleted = (eventId: string) => {
    const rows = lessons.filter((lesson) => lesson.event_ids.includes(eventId));
    return rows.length > 0 && rows.every((lesson) => lesson.hidden);
  };

  return dashboard.events.filter((event) => !(event.special && deleted(event.id))).map((event) => {
    const start = new Date(event.startsAt);
    const end = new Date(event.endsAt);
    const lectureId = lectureIdOf(event.courseCode, event.lessonNumber);
    const past = end.getTime() <= now.getTime();
    const isLive = live?.session.event.id === event.id;
    // Many calendars drop what is over: that says nothing of how it was recorded.
    const excluded = event.eligibility === "CANCELLED" || (leftCalendar(event) && !past);
    const clash = event.eligibility === "CONFLICT";
    const session = sessions.get(event.id);
    const lesson = lessonOfEvent(event.id, library);
    const why = whyNot(event, dashboard.events, dashboard);
    const source = sources.get(event.sourceID);
    let recording: CalendarChip;
    if (isLive) recording = { kind: "recording", status: liveStatus(live) };
    else if (excluded) recording = { kind: "recording", status: "CANCELLED" };
    else if (session || past) {
      const audio = lesson ? recordingsOf(lesson, library) : [];
      recording = { kind: "recording", status: pastRecording(session?.status, audio, !lesson || needsAudio(lesson, audio)) };
    }
    else if (clash) recording = { kind: "recording", status: "CONFLICT" };
    else recording = { kind: "recording", status: why === null ? "SCHEDULED" : why === "off" || why === "stopped" ? "OFF" : "CANCELLED" };
    const heard = lectureId ? transcription.get(lectureId) : undefined;
    // A text the student added has no recording to say so.
    const transcribed = heard && heard !== "NOT_STARTED" ? heard : lesson && isTranscribed(lesson, []) ? "COMPLETED" : null;
    return {
      id: event.id,
      eventId: event.id,
      start,
      end,
      title: event.title,
      courseCode: event.courseCode,
      courseName: (event.courseCode && names.get(event.courseCode)) || event.title,
      lessonNumber: event.lessonNumber,
      lectureId,
      timezone: event.timezone,
      clash,
      needsCourse: needsCourse(event, library, now),
      notALesson: event.reasonCode === "NOT_A_LESSON" && start.getTime() > now.getTime(),
      recordingId: event.recordingID ?? null,
      takesRules: source?.importMode === "courses" || source?.importMode === "all_timed",
      excluded,
      live: isLive,
      plan: isLive || start.getTime() <= now.getTime() ? null : why === null ? { records: true } : { records: false, why },
      pageId: lesson?.id ?? lectureId,
      recordingEnabled: event.recordingEnabled,
      localChanges: event.localChanges,
      special: event.special,
      sourceLabel: source?.label ?? null,
      tint: tintFor(event.courseCode, courseOrder),
      recording,
      failed: recording.status === "FAILED" || recording.status === "INTERRUPTED" ? failedAttempt([event.id], dashboard) : null,
      transcription: transcribed ? { kind: "transcription", status: transcribed } : null,
    };
  });
}

/** The lessons that have no course and the same name as this one, itself included. The one being recorded has to end first. */
export function sameName(lesson: CalendarLesson, lessons: readonly CalendarLesson[]): CalendarLesson[] {
  const name = titleKey(lesson.title);
  return lessons.filter((other) => other.id === lesson.id || ((other.needsCourse || other.notALesson) && !other.live && other.recordingId !== null && titleKey(other.title) === name));
}

/** As `title_key` in capture_calendar.py: words alone, in small letters. */
const titleKey = (title: string) => (title.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");

/**
 * How the calendar can be told that this name is always one course; null when it takes no rules. A rule on words
 * takes every lesson that has them, before the course it was recognized by: "Lab" would take "Statistics lab" too,
 * so there the rule is on the whole name.
 */
export function ruleOf(lesson: CalendarLesson, lessons: readonly CalendarLesson[]): NameRule | null {
  const name = titleKey(lesson.title);
  if (!lesson.takesRules || name === "") return null;
  const elsewhere = lessons.some((other) => titleKey(other.title) !== name && ` ${titleKey(other.title)} `.includes(` ${name} `));
  return { match: lesson.title, ...(elsewhere ? { exact: true } : {}) };
}

/** The other lessons at the time of this one, which keep it from being recorded. */
export function rivals(lesson: CalendarLesson, lessons: readonly CalendarLesson[]): CalendarLesson[] {
  return lesson.clash ? lessons.filter((other) => other.id !== lesson.id && other.clash && other.start < lesson.end && lesson.start < other.end) : [];
}

/** The others with its course and number, when that is why it is not recorded: what helps is another number, not leaving them out. */
export function sameNumber(lesson: CalendarLesson, lessons: readonly CalendarLesson[]): CalendarLesson[] {
  if (lesson.plan?.records !== false || lesson.plan.why !== "sameNumber") return [];
  return lessons.filter((other) => other.id !== lesson.id && other.clash && other.courseCode === lesson.courseCode && other.lessonNumber === lesson.lessonNumber);
}

export type RecorderTrouble = Extract<NotRecorded, "off" | "stopped" | "microphone" | "paused">;

/** What keeps every lesson to come from being recorded: said once, over the grid. */
export function recorderTrouble(lessons: readonly CalendarLesson[]): RecorderTrouble | null {
  for (const { plan } of lessons) {
    if (plan?.records === false && (plan.why === "off" || plan.why === "stopped" || plan.why === "microphone" || plan.why === "paused")) return plan.why;
  }
  return null;
}

export interface CalendarTrouble {
  /** The calendars that did not refresh the last time MyNotes tried. */
  readonly labels: readonly string[];
  /** The oldest good refresh among them; null when one never had any. */
  readonly since: Date | null;
}

export function calendarTrouble(dashboard: CaptureDashboard): CalendarTrouble | null {
  const failing = dashboard.sources.filter((source) => source.error || source.code);
  if (failing.length === 0) return null;
  const times = failing.map((source) => (source.lastSuccess ? new Date(source.lastSuccess).getTime() : null));
  return { labels: failing.map((source) => source.label), since: times.some((time) => time === null) ? null : new Date(Math.min(...times.filter((time) => time !== null))) };
}

// ---------------------------------------------------------------------------------------------
// Week and month models
// ---------------------------------------------------------------------------------------------

export interface WeekColumn {
  key: string;
  date: Date;
  isToday: boolean;
  isWeekend: boolean;
  /** Real hours of the day (23, 24 or 25). */
  hours: HourMark[];
  /** Total minutes in the day. */
  minutes: number;
  /** The day has a clock change: its rows carry their own labels. */
  shifted: boolean;
  placements: Placement<CalendarLesson>[];
  /** Minutes from the top for the now-line, on today's column only. */
  nowMinute: number | null;
}

export function weekColumns(anchor: Date, zone: string, lessons: readonly CalendarLesson[], now: Date, minimumMinutes = 30): WeekColumn[] {
  return weekDays(anchor, zone).map((date) => {
    const hours = hourMarks(date, zone);
    const isToday = sameDay(date, now, zone);
    const weekday = zonedParts(date, zone).weekday;
    return {
      key: dayKey(date, zone),
      date,
      isToday,
      isWeekend: weekday >= 6,
      hours,
      minutes: hours.length * 60,
      shifted: hours.length !== 24,
      placements: placements(lessons, date, zone, minimumMinutes),
      nowMinute: isToday ? timelineMinute(now, date, zone) : null,
    };
  });
}

export const MONTH_CELL_LIMIT = 3;

export interface MonthCell {
  key: string;
  date: Date;
  day: number;
  inMonth: boolean;
  isToday: boolean;
  isWeekend: boolean;
  /** Lessons touching the day, in start order. */
  lessons: CalendarLesson[];
  /** The first three, then "+ n more". */
  visible: CalendarLesson[];
  more: number;
}

export function monthCells(anchor: Date, zone: string, lessons: readonly CalendarLesson[], now: Date): MonthCell[] {
  const month = zonedParts(anchor, zone).month;
  return monthDays(anchor, zone).map((date) => {
    const parts = zonedParts(date, zone);
    const touching = lessons
      .filter((lesson) => clipped(lesson.start, lesson.end, date, zone) !== null)
      .sort((a, b) => a.start.getTime() - b.start.getTime() || a.id.localeCompare(b.id));
    return {
      key: dayKey(date, zone),
      date,
      day: parts.day,
      inMonth: parts.month === month,
      isToday: sameDay(date, now, zone),
      isWeekend: parts.weekday >= 6,
      lessons: touching,
      visible: touching.slice(0, MONTH_CELL_LIMIT),
      more: Math.max(0, touching.length - MONTH_CELL_LIMIT),
    };
  });
}

/** The first hour worth showing when the week opens: one hour before the earliest lesson, 07:00 at the latest. */
export function firstVisibleHour(columns: readonly WeekColumn[], fallback = 7): number {
  let earliest = Infinity;
  for (const column of columns) for (const placement of column.placements) earliest = Math.min(earliest, placement.top);
  if (!Number.isFinite(earliest)) return fallback;
  return Math.max(0, Math.min(fallback, Math.floor(earliest / 60) - 1));
}

/** Defaults for "Schedule lesson": the next full hour, 90 minutes. */
export function defaultSlot(now: Date, zone: string): { day: string; start: string; end: string } {
  const p = zonedParts(new Date(now.getTime() + HOUR), zone);
  const startHour = Math.min(p.hour, 22);
  const endMinutes = startHour * 60 + 90;
  return {
    day: `${p.year}-${pad(p.month)}-${pad(p.day)}`,
    start: `${pad(startHour)}:00`,
    end: `${pad(Math.floor(endMinutes / 60))}:${pad(endMinutes % 60)}`,
  };
}

/** Wall-clock day and time ("2026-11-27", "09:30") in `zone` → ISO instant; null if invalid. */
export function wallTimeToIso(day: string, time: string, zone: string): string | null {
  const date = parseDayKey(day, zone);
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!date || !match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  const [y, m, d] = ymd(date, zone);
  return zonedTime(y, m, d, hour, minute, zone).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** "HH:mm" of an instant in `zone`, for time inputs. */
export function wallClock(date: Date, zone: string): string {
  const p = zonedParts(date, zone);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}
