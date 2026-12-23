/**
 * Lesson identity and dates, in the forms the engine really returns (lesson_registry.py).
 *
 * - `library.lessons` rows are named `lesson-<hex>`: `library.editLesson` and import targets take
 *   that id. Every other command (`transcription.run`, `notes.*`, `library.transcript`) takes the
 *   lecture id `COURSE-LNN`, made of the row's course and number (`lesson_registry.lecture_key`).
 * - A lesson's `date` is its start, with an offset (`2026-12-23T21:32:39+00:00`), not a day. The
 *   screens show the day it falls on for the student, so a lesson at 23:30 UTC is tomorrow's in Rome.
 */
import type { LibraryLesson } from "./schema";

/** `STAT-L07`, or null while the course or the number is missing. */
export function lectureIdOf(courseCode: string | null | undefined, lessonNumber: number | null | undefined): string | null {
  return courseCode && lessonNumber ? `${courseCode}-L${String(lessonNumber).padStart(2, "0")}` : null;
}

export function lectureIdOfLesson(lesson: Pick<LibraryLesson, "course" | "number">): string | null {
  return lectureIdOf(lesson.course, lesson.number);
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A day (`2026-11-24`, noon local time) or a timestamp from the backend. Null when it is missing
 * or unreadable: never an invalid Date, which `Intl` refuses with a RangeError.
 */
export function backendDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const day = DAY.exec(value);
  if (day) {
    const [year, month, date] = [Number(day[1]), Number(day[2]), Number(day[3])];
    const noon = new Date(year, month - 1, date, 12);
    return noon.getMonth() === month - 1 && noon.getDate() === date ? noon : null;
  }
  // Python writes microseconds; ECMAScript only promises to read milliseconds.
  const parsed = Date.parse(value.replace(/(\.\d{3})\d+/, "$1"));
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

/** The student's calendar day of a date, `YYYY-MM-DD` (what a date field holds). */
export function localDay(date: Date | null): string | null {
  if (!date) return null;
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Newest first; unknown dates last. */
export function newestFirst(a: Date | null, b: Date | null): number {
  return (b?.getTime() ?? Number.NEGATIVE_INFINITY) - (a?.getTime() ?? Number.NEGATIVE_INFINITY) || 0;
}
