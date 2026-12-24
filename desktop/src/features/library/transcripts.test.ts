import { describe, expect, it } from "vitest";

import type { Library, LibraryLesson } from "../../rpc";
import { courseInName, lessonFileKind, lessonNumberInName, nextLessonNumber } from "./transcripts";

const STAT = { code: "STAT", name: "Statistics" };
const COURSES = [STAT, { code: "STATII", name: "Statistics II" }, { code: "GEST", name: "Gestione della qualità" }];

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

describe("the number in a file name", () => {
  it.each([
    ["Lezione 4 scorte.txt", 4],
    ["lezione_04.docx", 4],
    ["Lesson 12 - Inventory.m4a", 12],
    ["Lecture7.txt", 7],
    ["Lez. 3.txt", 3],
    ["Lezione n. 5 reti.txt", 5],
    ["Scorte (lezione 4).txt", 4],
    ["STAT_L04.txt", 4],
    ["Statistics 4.txt", 4],
    ["stat-004.txt", 4],
    ["04.txt", 4],
    ["Lezione 4 2026-12-03.txt", 4],
  ])("%s is lesson %s", (name, number) => {
    expect(lessonNumberInName(name, STAT)).toBe(number);
  });

  // A wrong number would put the notes in another lesson: nothing is better than a guess.
  it.each(["Lezione del 4 marzo.txt", "Lezione 4 marzo.txt", "Lezione 04-03-2026.txt", "Lezione 2026-03-04.txt", "Lezioni 3-4.txt", "Lezione 3-4.txt", "24-12-2026.txt", "scorte 4.txt", "Capitolo 4.txt", "Lezione 0.txt", "Lezione 1234.txt", "Lezione.txt", "Personal 4.txt"])("%s does not say one", (name) => {
    expect(lessonNumberInName(name, STAT)).toBeNull();
  });
});

describe("the course in a file name", () => {
  it.each([
    ["STAT_L04.txt", "STAT"],
    ["Statistics 4.txt", "STAT"],
    ["Statistics II 4.txt", "STATII"],
    ["gestione della qualita\u0300 lezione 2.txt", "GEST"],
    ["Statistical methods.txt", null],
    ["Lezione 4 scorte.txt", null],
  ])("%s is %s", (name, course) => {
    expect(courseInName(name, COURSES)).toBe(course);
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
