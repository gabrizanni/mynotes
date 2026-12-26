/**
 * Putting recordings without a course in their course, several at a time: which course each one
 * looks like it is of, and which lesson. Only proposals, which the student sees and changes before
 * anything is saved; the engine checks them again (`capture.assign`). Pure; unit-tested.
 */
import type { Library, LibraryLesson, PendingAssignments } from "../../rpc";
import { backendDate, recordingFile } from "../../rpc/lessons";
import type { AssignmentRow } from "../../state/slices/library";
import type { LibraryItem } from "./model";
import type { NamesRead } from "./useNames";

interface NamedCourse {
  readonly code: string;
  readonly name: string;
}

/** A recording, or a text without audio, that has no course yet. */
export interface LooseFile {
  /** The Library item's id. */
  readonly id: string;
  readonly kind: "recording" | "transcript";
  /** What the engine calls it. */
  readonly fileId: string;
  readonly title: string;
  /** The name of the file, which often says the course and the lesson. */
  readonly fileName: string;
  /** When it was recorded; null when nobody knows, and then the day says nothing. */
  readonly recordedAt: Date | null;
  readonly duration: number | null;
  readonly canTranscribe: boolean;
}

/** In the order they were recorded, as lessons are counted; the ones without a day last. */
export function looseFiles(items: readonly LibraryItem[]): LooseFile[] {
  const files = items.flatMap((item): LooseFile[] => {
    if (!item.unassigned || item.hidden) return [];
    const recording = item.recordings[0];
    if (recording) {
      return [
        {
          id: item.id,
          kind: "recording",
          fileId: recording.id,
          title: item.title,
          fileName: recordingFile(recording),
          recordedAt: backendDate(recording.recorded_at),
          duration: item.duration,
          canTranscribe: recording.can_transcribe === true && (recording.transcription_status ?? "NOT_STARTED") === "NOT_STARTED",
        },
      ];
    }
    const transcript = item.transcripts[0];
    return transcript ? [{ id: item.id, kind: "transcript", fileId: transcript.id, title: item.title, fileName: recordingFile(transcript), recordedAt: null, duration: null, canTranscribe: false }] : [];
  });
  return files.sort((a, b) => (a.recordedAt?.getTime() ?? Infinity) - (b.recordedAt?.getTime() ?? Infinity) || a.title.localeCompare(b.title, undefined, { numeric: true }));
}

const HALF_HOUR = 30 * 60_000;

/** The lesson without audio that was on when this was recorded: a recording starts a little before or after it. */
function lessonAt(file: LooseFile, lessons: readonly LibraryLesson[], course?: string): LibraryLesson | null {
  const at = file.recordedAt?.getTime();
  if (at === undefined) return null;
  const near = lessons.filter((lesson) => {
    const start = backendDate(lesson.date)?.getTime();
    return !lesson.hidden && !lesson.cancelled && lesson.course && (!course || lesson.course === course) && lesson.recording_ids.length === 0 && start !== undefined && Math.abs(start - at) <= HALF_HOUR;
  });
  // Two lessons at that hour: nobody can tell which.
  return near.length === 1 ? (near[0] ?? null) : null;
}

/** A whole name of the course in the name of the file gives 2 (association_candidates). */
const EVIDENT = 2;

/** The names to ask the engine about: the file's, and the one that the student may have given. */
export const namesOf = (files: readonly LooseFile[]): string[] => files.flatMap((file) => [file.fileName, file.title]);

/** The course a file is evidently of: its name says so (`said`, by the engine), or the calendar does, or the rest the engine knows. Null: only the student knows. */
export function suggestedCourse(file: LooseFile, courses: readonly NamedCourse[], library: Library | null, pending: PendingAssignments | null, said: NamesRead): string | null {
  const named = said.get(file.fileName)?.course ?? said.get(file.title)?.course;
  if (named && courses.some((course) => course.code === named)) return named;
  const planned = lessonAt(file, library?.lessons ?? [])?.course;
  if (planned && courses.some((course) => course.code === planned)) return planned;
  const row = pending?.items.find((candidate) => (file.kind === "recording" ? candidate.recordingID === file.fileId && !candidate.transcriptID : candidate.transcriptID === file.fileId));
  const [first, second] = row?.candidateCourses ?? [];
  return first && first.score >= EVIDENT && first.score > (second?.score ?? 0) ? first.courseCode : null;
}

/** `COURSE` lessons with a number, whatever they have: that number is theirs. */
function numbered(library: Library | null, course: string): Array<LibraryLesson & { number: number }> {
  return (library?.lessons ?? []).filter((lesson): lesson is LibraryLesson & { number: number } => !lesson.hidden && lesson.course === course && typeof lesson.number === "number");
}

export interface NumberProposals {
  /** By file id (`LooseFile.id`): the number to show; empty when nothing says which lesson it is. */
  readonly numbers: ReadonlyMap<string, string>;
  /** Files whose number is another lesson's, or another file's here. */
  readonly problems: ReadonlyMap<string, NumberProblem>;
}

export type NumberProblem = "invalid" | "taken" | "twice";

/** "07" is 7; empty is a lesson without a number; anything else is not a number of lesson. */
export function readNumber(text: string): number | null | undefined {
  const value = text.trim();
  if (value === "") return null;
  return /^\d{1,3}$/.test(value) && Number(value) >= 1 ? Number(value) : undefined;
}

/**
 * The lesson of each file, once they are all of `course`. In this order: what the student wrote
 * (`edited`), the number in the name of the file, the calendar lesson of that hour, and then the days:
 * the ones after the last lesson go on counting, the ones between two lessons get the numbers between
 * them only when they fill the gap exactly. Otherwise nothing is proposed.
 */
export function proposeNumbers(files: readonly LooseFile[], course: NamedCourse, library: Library | null, read: NamesRead, edited: ReadonlyMap<string, string> = new Map()): NumberProposals {
  const lessons = numbered(library, course.code);
  const taken = new Map(lessons.map((lesson) => [lesson.number, lesson]));
  const numbers = new Map<string, string>();
  const used = new Set<number>();
  /** Numbers that have a day, to count from. */
  const days = lessons.flatMap((lesson) => {
    const date = backendDate(lesson.date);
    // The notes of a lesson known from its Word have the day they were written.
    const dated = date && (lesson.event_ids.length > 0 || lesson.recording_ids.length > 0);
    return dated ? [{ number: lesson.number, at: date.getTime() }] : [];
  });
  const give = (file: LooseFile, number: number) => {
    numbers.set(file.id, String(number));
    used.add(number);
    if (file.recordedAt) days.push({ number, at: file.recordedAt.getTime() });
  };

  for (const file of files) {
    const text = edited.get(file.id);
    if (text === undefined) continue;
    const number = readNumber(text);
    if (typeof number === "number") give(file, number);
    numbers.set(file.id, text);
  }
  const open = files.filter((file) => !edited.has(file.id));
  for (const file of open) {
    const said = read.get(file.fileName)?.lesson ?? null;
    if (said === null || used.has(said) || !canTake(file, taken.get(said))) continue;
    give(file, said);
  }
  for (const file of open) {
    if (numbers.has(file.id)) continue;
    const planned = lessonAt(file, lessons, course.code)?.number;
    if (planned && !used.has(planned)) give(file, planned);
  }

  const rest = open.filter((file) => !numbers.has(file.id) && file.recordedAt).sort((a, b) => (a.recordedAt?.getTime() ?? 0) - (b.recordedAt?.getTime() ?? 0));
  const anchors = [...days].sort((a, b) => a.at - b.at);
  const gaps = new Map<number, LooseFile[]>();
  for (const file of rest) {
    const before = anchors.filter((anchor) => anchor.at <= (file.recordedAt?.getTime() ?? 0)).length;
    gaps.set(before, [...(gaps.get(before) ?? []), file]);
  }
  const highest = Math.max(0, ...taken.keys(), ...used);
  for (const [before, group] of gaps) {
    const from = anchors[before - 1]?.number ?? 0;
    const next = anchors[before]?.number;
    // The last lesson with a day must be the last there is: a higher number without a day could be any.
    const fits = next === undefined ? from === highest : next - from - 1 === group.length;
    if (!fits || from + group.length > 999) continue;
    const wanted = group.map((_, index) => from + index + 1);
    if (wanted.some((number) => used.has(number) || taken.has(number))) continue;
    group.forEach((file, index) => give(file, from + index + 1));
  }

  const counts = new Map<number, number>();
  for (const text of numbers.values()) {
    const number = readNumber(text);
    if (typeof number === "number") counts.set(number, (counts.get(number) ?? 0) + 1);
  }
  const problems = new Map<string, NumberProblem>();
  for (const file of files) {
    const number = readNumber(numbers.get(file.id) ?? "");
    if (number === undefined) problems.set(file.id, "invalid");
    else if (number !== null && (counts.get(number) ?? 0) > 1) problems.set(file.id, "twice");
    else if (number !== null && !canTake(file, taken.get(number))) problems.set(file.id, "taken");
  }
  return { numbers, problems };
}

/** A lesson that has none of its own takes the audio, or the text, that arrives with its number. */
function canTake(file: LooseFile, lesson: LibraryLesson | undefined): boolean {
  if (!lesson) return true;
  if (lesson.cancelled) return false;
  return file.kind === "recording" ? lesson.recording_ids.length === 0 : lesson.transcript_ids.length === 0;
}

/** An empty number is sent as such, or the engine would look for one in the title. */
export function assignmentRows(files: readonly LooseFile[], course: string, numbers: ReadonlyMap<string, string>): AssignmentRow[] {
  return files.map((file) => ({
    ...(file.kind === "recording" ? { recordingID: file.fileId } : { transcriptID: file.fileId }),
    courseCode: course,
    lessonNumber: readNumber(numbers.get(file.id) ?? "") ?? null,
  }));
}
