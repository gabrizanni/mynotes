import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { backendDate } from "../../rpc/lessons";
import { draftOf, editPatch, namesLesson, validNumber } from "./edit";

const lesson = { title: "Sampling", courseCode: "STAT", number: 7, startsAt: backendDate("2026-11-26T08:00:00Z"), endsAt: backendDate("2026-11-26T09:30:00Z") };

describe("lesson edit", () => {
  beforeEach(() => {
    vi.stubEnv("TZ", "Europe/Rome");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("starts from the lesson's own title and the student's day", () => {
    expect(draftOf(lesson)).toEqual({ title: "Sampling", day: "2026-11-26", time: "09:00", number: "7", course: "STAT" });
    expect(draftOf({ ...lesson, startsAt: backendDate("2026-12-23T23:30:00+00:00") }).day).toBe("2026-12-24");
    expect(draftOf({ ...lesson, startsAt: null }).day).toBe("");
  });

  it("sends only what changed", () => {
    expect(editPatch(lesson, draftOf(lesson))).toEqual({});
    expect(editPatch(lesson, { ...draftOf(lesson), title: "  Estimators " })).toEqual({ title: "Estimators" });
  });

  it("moves the day, keeps the clock time, says the offset and takes the end along", () => {
    expect(editPatch(lesson, { ...draftOf(lesson), day: "2026-11-27" })).toEqual({ date: "2026-11-27T08:00:00Z", end: "2026-11-27T09:30:00Z" });
    // Rome leaves summer time on 25 October: 09:00 there is 07:00 UTC before and 08:00 UTC after.
    expect(editPatch(lesson, { ...draftOf(lesson), day: "2026-10-20" })).toEqual({ date: "2026-10-20T07:00:00Z", end: "2026-10-20T08:30:00Z" });
  });

  it("moves the time, alone or with the day, and takes the end along", () => {
    expect(editPatch(lesson, { ...draftOf(lesson), time: "14:30" })).toEqual({ date: "2026-11-26T13:30:00Z", end: "2026-11-26T15:00:00Z" });
    expect(editPatch(lesson, { ...draftOf(lesson), day: "2026-10-20", time: "14:30" })).toEqual({ date: "2026-10-20T12:30:00Z", end: "2026-10-20T14:00:00Z" });
    expect(editPatch({ ...lesson, startsAt: null, endsAt: null }, { ...draftOf(lesson), day: "2026-11-27", time: "14:30" })).toEqual({ date: "2026-11-27T13:30:00Z" });
    // Changed elsewhere meanwhile: only what the student touched moves.
    const now = { ...lesson, startsAt: backendDate("2026-11-28T08:00:00Z"), endsAt: backendDate("2026-11-28T09:00:00Z") };
    expect(editPatch(lesson, { ...draftOf(lesson), time: "14:30" }, now)).toEqual({ date: "2026-11-28T13:30:00Z", end: "2026-11-28T14:30:00Z" });
  });

  it("dates a lesson that had none, at noon", () => {
    const undated = { ...lesson, startsAt: null, endsAt: null };
    expect(editPatch(undated, { ...draftOf(undated), day: "2026-11-27" })).toEqual({ date: "2026-11-27T11:00:00Z" });
  });

  it("asks about file names only when the lesson's name changes", () => {
    expect(namesLesson(editPatch(lesson, { ...draftOf(lesson), day: "2026-11-27" }))).toBe(false);
    expect(namesLesson(editPatch(lesson, { ...draftOf(lesson), title: "Estimators" }))).toBe(true);
    expect(namesLesson(editPatch({ ...lesson, number: null }, { ...draftOf(lesson), number: "8" }))).toBe(true);
  });

  it("adds the number or the course a lesson lacks, and corrects a wrong one", () => {
    expect(editPatch({ ...lesson, number: null }, { ...draftOf(lesson), number: "8" })).toEqual({ number: 8 });
    expect(editPatch(lesson, { ...draftOf(lesson), number: " 8 " })).toEqual({ number: 8 });
    expect(editPatch({ ...lesson, courseCode: null }, { ...draftOf(lesson), course: "MICRO" })).toEqual({ course: "MICRO" });
    expect(["1", "999", " 12 "].every(validNumber)).toBe(true);
    expect(["", "0", "-1", "1.5", "1000", "x"].some(validNumber)).toBe(false);
  });
});
