import { describe, expect, it } from "vitest";

import type { Library, LibraryLesson } from "../../rpc";
import { lessonFileKind, nextLessonNumber } from "./transcripts";


describe("the files of a lesson", () => {
  it.each([
    ["/in/Lezione 4.m4a", "audio"],
    ["/in/Lezione 4.TXT", "transcript"],
    ["/in/appunti.docx", "transcript"],
    ["/in/slides.pdf", "transcript"],
    ["/in/sub.vtt", "transcript"],
    ["/in/foto.png", null],
    ["/in/Lezione 4", null],
  ])("%s is %s", (path, kind) => {
    expect(lessonFileKind(path)).toBe(kind);
  });
});

describe("the next lesson", () => {
  const lesson = (number: number, change: Partial<LibraryLesson>): LibraryLesson => ({ id: `l${number}`, course: "STAT", number, title: "", recording_ids: [], transcript_ids: [], event_ids: ["e"], not_recorded: false, hidden: false, revision_required: false, ...change });
  const library = (...lessons: LibraryLesson[]): Library => ({ lessons, recordings: [], transcripts: [] });

  it("comes after the last one with something in it, not after the calendar", () => {
    expect(nextLessonNumber(null, "STAT")).toBe(1);
    expect(nextLessonNumber(library(lesson(20, {})), "STAT")).toBe(1);
    expect(nextLessonNumber(library(lesson(1, { recording_ids: ["r"] }), lesson(3, { transcript_ids: ["t"] }), lesson(20, {})), "STAT")).toBe(4);
    expect(nextLessonNumber(library(lesson(5, { in_course_word: true }), lesson(9, { transcript_ids: ["t"], hidden: true })), "STAT")).toBe(6);
    expect(nextLessonNumber(library(lesson(5, { in_course_word: true })), "GEST")).toBe(1);
  });
});
