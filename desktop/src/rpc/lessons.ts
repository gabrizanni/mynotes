/**
 * Lesson identity and dates, in the forms the engine really returns (lesson_registry.py).
 *
 * - `library.lessons` rows are named `lesson-<hex>`: `library.editLesson` and import targets take
 *   that id. Every other command (`transcription.run`, `notes.*`, `library.transcript`) takes the
 *   lecture id `COURSE-LNN`, made of the row's course and number (`lesson_registry.lecture_key`).
 * - A lesson's `date` is its start, with an offset (`2026-12-23T21:32:39+00:00`), not a day. The
 *   screens show the day it falls on for the student, so a lesson at 23:30 UTC is tomorrow's in Rome.
 */
import type { CaptureEvent, Config, Job, Library, LibraryLesson, LibraryRecording, QueueJob } from "./schema";

/** `STAT-L07`, or null while the course or the number is missing. */
export function lectureIdOf(courseCode: string | null | undefined, lessonNumber: number | null | undefined): string | null {
  return courseCode && lessonNumber ? `${courseCode}-L${String(lessonNumber).padStart(2, "0")}` : null;
}

/** The course and the number in `STAT-L07`; null for any other id. */
export function parseLectureId(id: string): { courseCode: string; lessonNumber: number } | null {
  const match = /^([A-Z0-9]+)-L(\d{1,3})$/.exec(id);
  if (!match?.[1] || !match[2]) return null;
  return { courseCode: match[1], lessonNumber: Number(match[2]) };
}

export function lectureIdOfLesson(lesson: Pick<LibraryLesson, "course" | "number">): string | null {
  return lectureIdOf(lesson.course, lesson.number);
}

/** The lesson's recordings the library still lists, in the lesson's order. */
export function recordingsOf(lesson: Pick<LibraryLesson, "recording_ids">, library: Library | null): LibraryRecording[] {
  return lesson.recording_ids.flatMap((id) => library?.recordings.find((recording) => recording.id === id) ?? []);
}

/**
 * Whether the lesson has a transcript to read. `transcript_ids` lists the TXT files of the library
 * folder: until that folder is chosen it stays empty, and a recording's own `COMPLETED` (the engine
 * verified its transcript) is all there is; `library.transcript` reads the text either way.
 */
export function isTranscribed(lesson: Pick<LibraryLesson, "transcript_ids">, recordings: readonly LibraryRecording[]): boolean {
  return lesson.transcript_ids.length > 0 || recordings.some((recording) => recording.transcription_status === "COMPLETED");
}

/** Why a recording has no transcript: `code` is stable, `words` are the engine's, in Italian. */
export interface AudioTrouble {
  readonly code: string | null;
  readonly words: string | null;
}

/** Null when nothing went wrong, or when the engine tells it only in technical words. */
export function audioTrouble(recording: LibraryRecording | null | undefined, job?: QueueJob | null): AudioTrouble | null {
  if (job?.error && job.error_code !== undefined) return { code: job.error_code ?? null, words: job.error };
  if (recording?.transcription_status === "COMPLETED") return null;
  const failed = recording?.warnings?.find((warning) => warning.code === "TRANSCRIPTION_FAILED" && warning.cause !== undefined);
  if (failed) return { code: failed.cause ?? null, words: failed.message ?? null };
  // The words of ASR_RESULT_INVALID are those of the attempt, technical ones too.
  const reason = recording?.can_transcribe === false ? recording.blocking_reasons?.find(({ code }) => code !== "ASR_RESULT_INVALID") : undefined;
  return reason ? { code: reason.code ?? null, words: reason.message ?? null } : null;
}

/** Trying again is useless: the file has to be copied again. */
export const needsAnotherFile = (trouble: AudioTrouble | null): boolean => trouble?.code === "AUDIO_EMPTY" || trouble?.code === "AUDIO_DAMAGED";

/** A lesson's notes in the course Word, as the engine records them. */
export interface PublishedNotes {
  readonly inWord: boolean;
  /** When they were written; null when unknown (lessons found in a Word made before MyNotes). */
  readonly updatedAt: Date | null;
  /** The Word that has them; null while the file is not where MyNotes left it. */
  readonly word: string | null;
  /** The files of the lesson changed after they were written: `words` say which, in Italian. */
  readonly outdated: { readonly words: string | null; readonly files: readonly string[] } | null;
  /** A file changed, and nobody knows yet whether the notes are still good. */
  readonly toCheck: boolean;
}

/** Null for an engine that does not say: then only this app's jobs and the saved copies can tell. */
export function publishedNotes(lesson: Pick<LibraryLesson, "in_course_word" | "notes_updated_at" | "course_word" | "notes_outdated" | "notes_to_check">): PublishedNotes | null {
  if (typeof lesson.in_course_word !== "boolean") return null;
  const inWord = lesson.in_course_word;
  const old = inWord ? lesson.notes_outdated : null;
  return {
    inWord,
    updatedAt: inWord ? backendDate(lesson.notes_updated_at) : null,
    word: inWord ? (lesson.course_word ?? null) : null,
    outdated: old ? { words: old.reason ?? null, files: (old.files ?? []).map((file) => file.name) } : null,
    toCheck: inWord && !old && lesson.notes_to_check === true,
  };
}

/**
 * The engine says which lessons are in a course Word, in every lesson it lists. Then nothing else is
 * asked: not this app's jobs, which miss what other apps did and what was undone since.
 */
export function keepsNotesRecord(library: Library | null): boolean {
  return (library?.lessons ?? []).some((lesson) => typeof lesson.in_course_word === "boolean");
}

/** Changes whenever the engine's record of the Words does: an update, an undo or a restore, made anywhere. */
export function notesRecordStamp(library: Library | null): string {
  return (library?.lessons ?? []).map((lesson) => `${lesson.id}=${String(lesson.in_course_word)}@${lesson.notes_updated_at ?? ""}`).join();
}

/** The engine kept what it takes to put back the Word of this course, which is gone. */
export function canRestoreWord(library: Library | null, code: string | null): boolean {
  return (library?.lessons ?? []).some((lesson) => lesson.course === code && lesson.can_restore_word === true);
}

/** What "Open in Word" opens. `missing`: notes were put in a Word that is not where it was. */
export interface CourseWord {
  readonly path: string | null;
  readonly missing: boolean;
  /** It is missing, and MyNotes can put it back. */
  readonly restorable?: boolean;
}

/**
 * The course Word, the same for every screen: where the engine finds its newest notes, else the file
 * the course is linked to. An older engine leaves only the word of this app's jobs.
 */
export function courseWord(code: string | null, source: { readonly library: Library | null; readonly config: Config | null; readonly jobs: readonly Job[] }): CourseWord {
  const written = (source.library?.lessons ?? [])
    .filter((lesson) => lesson.course === code)
    .flatMap((lesson) => publishedNotes(lesson) ?? [])
    .filter((notes) => notes.inWord)
    .sort((a, b) => newestFirst(a.updatedAt, b.updatedAt));
  if (written.length > 0) {
    const path = written.find((notes) => notes.word !== null)?.word ?? null;
    return path === null ? { path, missing: true, restorable: canRestoreWord(source.library, code) } : { path, missing: false };
  }
  const own = keepsNotesRecord(source.library)
    ? undefined
    : source.jobs.filter((job) => job.courseCode === code && job.word).sort((a, b) => newestFirst(backendDate(a.finishedAt), backendDate(b.finishedAt)))[0];
  // The engine names the Word when the course is linked and writes it with the first notes: until then there is nothing to open.
  const linked = source.config?.courseWordExists?.[code ?? ""] === false ? null : source.config?.courses?.find((course) => course.code === code)?.files?.handout;
  return { path: own?.word ?? (linked || null), missing: false };
}

/** The library's lesson for a calendar event, removed ones left out. */
export function lessonOfEvent(eventId: string, library: Library | null): LibraryLesson | null {
  return library?.lessons?.find((lesson) => !lesson.hidden && lesson.event_ids.includes(eventId)) ?? null;
}

/** No longer in its calendar, or with a time that cannot be: the recorder does not take it. */
export const leftCalendar = (event: Pick<CaptureEvent, "eligibility" | "reasonCode">): boolean => event.eligibility === "NEEDS_REVIEW" && event.reasonCode !== "UNKNOWN_COURSE";

/**
 * A lesson that is recorded like the others but can have no notes until the student says its course:
 * the engine sends it as `SCHEDULED` with no course, or says that the course it had is gone.
 */
export function needsCourse(event: Pick<CaptureEvent, "id" | "endsAt" | "courseCode" | "eligibility" | "reasonCode">, library: Library | null, now: Date): boolean {
  const past = Date.parse(event.endsAt) <= now.getTime();
  if (event.eligibility === "CANCELLED" || (leftCalendar(event) && !past)) return false;
  if (event.courseCode && event.reasonCode !== "UNKNOWN_COURSE") return false;
  // Of a past one nothing is left to sort, unless it was recorded.
  const lesson = lessonOfEvent(event.id, library);
  return !lesson?.course && (!past || (lesson?.recording_ids.length ?? 0) > 0);
}

/** The file name the student knows, without the code an import adds to its copy (`--13ae1298c1e4`). */
export function recordingFile(recording: Pick<LibraryRecording, "path" | "original_name">): string {
  const copy = recording.path.split(/[\\/]/).filter(Boolean).pop() ?? recording.path;
  // Without an import on record the engine repeats the copy's own name.
  return recording.original_name && recording.original_name !== copy ? recording.original_name : copy.replace(/--[0-9a-f]{12}(?=\.[^.]+$)/i, "");
}

/** `origin` of a recording made by the MyNotes recorder (audio_sources.project); others were added. */
export function fromRecorder(recording: Pick<LibraryRecording, "origin">): boolean {
  return !recording.origin || recording.origin === "MyNotes";
}

/** False for a lesson with its text or its notes in the Word, and for one marked as not recorded: it missed nothing. */
export function needsAudio(lesson: LibraryLesson, recordings: readonly LibraryRecording[]): boolean {
  return !lesson.not_recorded && !isTranscribed(lesson, recordings) && publishedNotes(lesson)?.inWord !== true;
}

/**
 * Recording status of a lesson that is over. The recorder's word (`session`) stands, unless it lost
 * the lesson and the student has put its audio in the library since; a lesson the recorder knows
 * nothing about was missed only when the library has no audio either, and the lesson needs one.
 */
export function pastRecording(session: string | null | undefined, recordings: readonly LibraryRecording[], needsAudio = true): string {
  if (!session || session === "MISSED") return recordings.length > 0 ? "COMPLETED" : needsAudio ? "MISSED" : "NONE";
  // What a failed session saved is in the library too: only an added file makes up for it.
  const lost = session === "FAILED" || session === "INTERRUPTED";
  return lost && recordings.some((recording) => !fromRecorder(recording)) ? "COMPLETED" : session;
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

export interface LessonTimes {
  startsAt: Date | null;
  /** From a local edit or the calendar event; null when neither says. */
  endsAt: Date | null;
}

export function lessonTimes(lesson: Pick<LibraryLesson, "date" | "end_override">, event: Pick<CaptureEvent, "endsAt"> | undefined): LessonTimes {
  const startsAt = backendDate(lesson.date);
  const endsAt = backendDate(lesson.end_override ?? event?.endsAt);
  // A day moved without its end leaves the old end before the new start: that is no end.
  return { startsAt, endsAt: startsAt && endsAt && endsAt <= startsAt ? null : endsAt };
}

/**
 * `ahead` until the lesson has ended, so its recording can still come. Without an end, until its
 * day is over for the student.
 */
export function lessonPhase({ startsAt, endsAt }: LessonTimes, now: Date): "ahead" | "over" | "undated" {
  if (endsAt) return endsAt > now ? "ahead" : "over";
  if (!startsAt) return "undated";
  return (localDay(startsAt) ?? "") < (localDay(now) ?? "") ? "over" : "ahead";
}

/** Newest first; unknown dates last. */
export function newestFirst(a: Date | null, b: Date | null): number {
  return (b?.getTime() ?? Number.NEGATIVE_INFINITY) - (a?.getTime() ?? Number.NEGATIVE_INFINITY) || 0;
}
