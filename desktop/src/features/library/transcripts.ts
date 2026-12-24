/** Transcripts the student already has: which files, and which lesson each one is (`library.importTranscript`). */
import type { Lang, Messages } from "../../i18n";
import type { Library } from "../../rpc";
import type { TranscriptOutcome } from "../../state/slices/library";
import { audioPaths } from "./model";

/** File types the engine reads the text of (transcript_text.py), without the dot. */
export const TRANSCRIPT_EXTENSIONS: readonly string[] = ["txt", "md", "docx", "pdf", "srt", "vtt"];

export type LessonFileKind = "audio" | "transcript";

/** What a file can be for a lesson; null for one that MyNotes reads as neither. */
export function lessonFileKind(path: string, audio?: readonly string[]): LessonFileKind | null {
  if (audioPaths([path], audio).length > 0) return "audio";
  return audioPaths([path], TRANSCRIPT_EXTENSIONS).length > 0 ? "transcript" : null;
}

/** The number after the last lesson of the course that has something: 1 for a new course, whatever its calendar says. */
export function nextLessonNumber(library: Library | null, course: string): number {
  const used = (library?.lessons ?? []).filter(
    (lesson) => !lesson.hidden && lesson.course === course && (lesson.recording_ids.length > 0 || lesson.transcript_ids.length > 0 || lesson.in_course_word === true),
  );
  return Math.min(999, Math.max(0, ...used.map((lesson) => lesson.number ?? 0)) + 1);
}

/** Why nothing was added to `lesson`. The engine writes for a student who reads Italian; any other language has the app's words. */
export function takenWords(t: Messages, lang: Lang, taken: Extract<TranscriptOutcome, { kind: "taken" }>, lesson: number): string {
  return lang === "it" && taken.message ? taken.message : t.library.transcript.taken(lesson, taken.written);
}
