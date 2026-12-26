import { describe, expect, it } from "vitest";

import type { Library, LibraryLesson } from "../../rpc";
import { assignmentRows, proposeNumbers, readNumber, suggestedCourse, type LooseFile } from "./assignment";
import { NO_NAMES, type NamesRead } from "./useNames";

const STAT = { code: "STAT", name: "Statistics" };
const COURSES = [STAT, { code: "CORPFIN", name: "Corporate Finance" }];

const lesson = (number: number | null, date: string | null, change: Partial<LibraryLesson> = {}): LibraryLesson => ({
  id: `lesson-${change.course ?? "STAT"}-${number}`, aliases: [], course: "STAT", number, title: "Statistics", date, recording_ids: [`r${number}`], transcript_ids: [], event_ids: [],
  not_recorded: false, hidden: false, revision_required: false, ...change,
});
const libraryOf = (...lessons: LibraryLesson[]) => ({ lessons, recordings: [], transcripts: [] }) as unknown as Library;
const file = (id: string, day: string | null, change: Partial<LooseFile> = {}): LooseFile => ({
  id, kind: "recording", fileId: id, title: id, fileName: `${id}.m4a`, recordedAt: day ? new Date(`${day}T08:00:00Z`) : null, duration: 5400, canTranscribe: true, ...change,
});
/** What the engine answers of these names (`library.readNames`); its own cases are in tests/test_course_names.py. */
const READ: NamesRead = new Map(
  (
    [
      ["Statistics L05.m4a", "STAT", 5],
      ["Lezione 1.m4a", null, 1],
      ["Lezione 2.txt", null, 2],
      ["Corporate Finance 3.m4a", "CORPFIN", 3],
      ["CFN 11.m4a", "CORPFIN", 11],
      ["2026-10-12.m4a", null, null],
      ["Registrazione 3 (2).m4a", null, null],
      ["14.30.m4a", null, null],
      ["Old course 3.m4a", "GONE", 3],
    ] as const
  ).map(([name, course, number]) => [name, { name, course, lesson: number, sure: course !== null }]),
);
const proposed = (files: LooseFile[], library: Library, edited?: Map<string, string>) => Object.fromEntries(proposeNumbers(files, STAT, library, READ, edited).numbers);

describe("the number of each recording", () => {
  it("goes on counting after the last lesson, by day", () => {
    const library = libraryOf(lesson(1, "2026-10-05T08:00:00Z"), lesson(2, "2026-10-07T08:00:00Z"));
    expect(proposed([file("b", "2026-10-14"), file("a", "2026-10-12")], library)).toEqual({ a: "3", b: "4" });
  });

  it("starts from one in a course that has nothing", () => {
    expect(proposed([file("a", "2026-10-12"), file("b", "2026-10-14")], libraryOf())).toEqual({ a: "1", b: "2" });
  });

  it("fills the lessons missing between two only when they are as many", () => {
    const library = libraryOf(lesson(1, "2026-10-05T08:00:00Z"), lesson(4, "2026-10-19T08:00:00Z"));
    expect(proposed([file("a", "2026-10-07"), file("b", "2026-10-12")], library)).toEqual({ a: "2", b: "3" });
    expect(proposed([file("a", "2026-10-07")], library)).toEqual({});
  });

  it("says nothing for a day nobody knows, or after a last lesson without one", () => {
    expect(proposed([file("a", null)], libraryOf())).toEqual({});
    expect(proposed([file("a", "2026-10-07")], libraryOf(lesson(1, "2026-10-05T08:00:00Z"), lesson(6, null)))).toEqual({});
  });

  it("believes the name of the file, then counts from it", () => {
    const files = [file("a", "2026-10-12", { fileName: "Statistics L05.m4a" }), file("b", "2026-10-14")];
    expect(proposed(files, libraryOf())).toEqual({ a: "5", b: "6" });
  });

  it.each([["CFN 11.m4a", "11"], ["Lezione 2.txt", "2"], ["2026-10-12.m4a", undefined], ["Registrazione 3 (2).m4a", undefined], ["14.30.m4a", undefined], ["not read yet 4.m4a", undefined]])(
    "shows what the engine reads in %s, whatever the course chosen, and nothing else",
    (fileName, number) => {
      expect(proposed([file("a", null, { fileName })], libraryOf())).toEqual(number ? { a: number } : {});
    },
  );

  it("does not propose the number of a lesson with its own audio", () => {
    expect(proposed([file("a", null, { fileName: "Lezione 1.m4a" })], libraryOf(lesson(1, "2026-10-05T08:00:00Z")))).toEqual({});
  });

  it("finds the calendar lesson of that hour, still without audio", () => {
    const planned = lesson(3, "2026-10-12T08:10:00Z", { recording_ids: [], event_ids: ["e3"] });
    expect(proposed([file("a", "2026-10-12")], libraryOf(planned))).toEqual({ a: "3" });
    expect(proposed([file("a", "2026-10-12")], libraryOf({ ...planned, cancelled: true }))).toEqual({});
  });

  it("keeps what the student wrote, empty too, and counts the others from there", () => {
    const files = [file("a", "2026-10-12"), file("b", "2026-10-14"), file("c", "2026-10-16")];
    expect(proposed(files, libraryOf(), new Map([["a", "7"], ["b", ""]]))).toEqual({ a: "7", b: "", c: "8" });
  });

  it("tells a number that cannot be from one that is taken or repeated", () => {
    const files = [file("a", null), file("b", null), file("c", null), file("d", null)];
    const edited = new Map([["a", "0"], ["b", "1"], ["c", "9"], ["d", "9"]]);
    expect(Object.fromEntries(proposeNumbers(files, STAT, libraryOf(lesson(1, null)), NO_NAMES, edited).problems)).toEqual({ a: "invalid", b: "taken", c: "twice", d: "twice" });
  });

  it("lets a text join a lesson that has only the audio, and not one with a text", () => {
    const text = file("t", null, { kind: "transcript", fileName: "Lezione 2.txt" });
    expect(proposed([text], libraryOf(lesson(2, null)))).toEqual({ t: "2" });
    expect(proposed([text], libraryOf(lesson(2, null, { transcript_ids: ["t2"] })))).toEqual({});
  });
});

it.each([["", null], [" 07 ", 7], ["999", 999], ["0", undefined], ["1000", undefined], ["3-4", undefined]])("reads %j as %s", (text, number) => {
  expect(readNumber(text)).toBe(number);
});

describe("the course of each recording", () => {
  const pending = (...candidateCourses: Array<{ courseCode: string; score: number }>) => ({ items: [{ recordingID: "a", candidateCourses }] });

  it("is the one the engine reads in its name, or in the title the student gave", () => {
    expect(suggestedCourse(file("a", null, { fileName: "Corporate Finance 3.m4a" }), COURSES, null, null, READ)).toBe("CORPFIN");
    expect(suggestedCourse(file("a", null, { title: "CFN 11.m4a" }), COURSES, null, null, READ)).toBe("CORPFIN");
    expect(suggestedCourse(file("a", null, { fileName: "Old course 3.m4a" }), COURSES, null, null, READ)).toBeNull();
  });

  it("is the one with a lesson at that hour, when there is only one", () => {
    const planned = lesson(3, "2026-10-12T07:50:00Z", { recording_ids: [], event_ids: ["e3"] });
    expect(suggestedCourse(file("a", "2026-10-12"), COURSES, libraryOf(planned), null, NO_NAMES)).toBe("STAT");
    expect(suggestedCourse(file("a", "2026-10-12"), COURSES, libraryOf(planned, { ...planned, id: "other", course: "CORPFIN" }), null, NO_NAMES)).toBeNull();
    expect(suggestedCourse(file("a", "2026-10-13"), COURSES, libraryOf(planned), null, NO_NAMES)).toBeNull();
  });

  it("is the engine's best candidate, only when it is evident", () => {
    const a = file("a", null);
    expect(suggestedCourse(a, COURSES, null, pending({ courseCode: "STAT", score: 2 }, { courseCode: "CORPFIN", score: 1 }), NO_NAMES)).toBe("STAT");
    expect(suggestedCourse(a, COURSES, null, pending({ courseCode: "STAT", score: 1 }), NO_NAMES)).toBeNull();
    expect(suggestedCourse(a, COURSES, null, pending({ courseCode: "STAT", score: 2 }, { courseCode: "CORPFIN", score: 2 }), NO_NAMES)).toBeNull();
  });
});

it("sends an empty number as none: left out, the engine would look for one in the title", () => {
  const rows = assignmentRows([file("a", null), file("t", null, { kind: "transcript" })], "STAT", new Map([["a", "07"]]));
  expect(rows).toEqual([{ recordingID: "a", courseCode: "STAT", lessonNumber: 7 }, { transcriptID: "t", courseCode: "STAT", lessonNumber: null }]);
});
