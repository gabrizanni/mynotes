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

interface NamedCourse {
  readonly code: string;
  readonly name: string;
}

const stem = (name: string): string => name.normalize("NFC").replace(/\.[^.\s]+$/, "").trim();
const letters = (text: string): string => text.normalize("NFD").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();

const LESSON = /(?:^|[^\p{L}])(?:lezione|lesson|lecture|lez|l)[\s_.-]*(?:(?:numero|number|n)[.°º]?[\s_]*)?0*([1-9]\d{0,2})(?!\d)/iu;
/** `3-4`, `04.03.2026`, "4 marzo": two lessons or a day, not one lesson. */
const NOT_A_LESSON = /^\s*(?:[-–_/.]\s*\d|(?:gen|feb|mar|apr|mag|giu|lug|ago|set|ott|nov|dic|jan|may|jun|jul|aug|sep|oct|dec)\p{L}*)/iu;

/** What comes after the name or the code of the course at the start of a file name; null when neither is there. */
function afterCourse(name: string, course: NamedCourse): string | null {
  const aliases = [course.code, course.name].map(letters).filter((alias) => alias !== "").sort((a, b) => b.length - a.length);
  for (const alias of aliases) {
    let end = 0;
    let read = "";
    while (end < name.length && read.length < alias.length) read += letters(name[end++] ?? "");
    const rest = name.slice(end);
    if (read === alias && !(/^\p{L}/u.test(rest) || (/\d$/.test(alias) && /^\d/.test(rest)))) return rest;
  }
  return null;
}

/** The course a file name begins with, by its code or its name; the longest one wins. */
export function courseInName(fileName: string, courses: readonly NamedCourse[]): string | null {
  const name = stem(fileName);
  const found = courses.flatMap((course) => {
    const rest = afterCourse(name, course);
    return rest === null ? [] : [{ code: course.code, left: rest.length }];
  });
  return found.sort((a, b) => a.left - b.left)[0]?.code ?? null;
}

/**
 * The lesson number a file name says: "Lezione 4 scorte.txt", "STAT_L04.m4a", "Statistics 4.txt",
 * "04.txt". Null when it could be anything else, a day above all: the student fills it in then.
 */
export function lessonNumberInName(fileName: string, course?: NamedCourse): number | null {
  const name = stem(fileName);
  const rest = course ? afterCourse(name, course) : null;
  const alone = /^[\s_.-]*0*([1-9]\d{0,2})\s*$/.exec(rest ?? name);
  if (alone?.[1]) return Number(alone[1]);
  const said = LESSON.exec(name);
  if (!said?.[1] || NOT_A_LESSON.test(name.slice(said.index + said[0].length))) return null;
  return Number(said[1]);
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
