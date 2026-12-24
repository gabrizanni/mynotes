import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFormatters } from "../i18n/format";
import { backendDate, courseWord, lectureIdOf, lessonPhase, lessonTimes, localDay, newestFirst, publishedNotes, recordingFile } from "./lessons";
import { librarySchema, type Job, type Library } from "./schema";

/** As the screens show it. A formatter keeps the zone it was made in, so each call makes one. */
const shown = (value: string | null) => {
  const date = backendDate(value);
  return date ? createFormatters("en-GB").dayShort(date) : null;
};

describe("backend dates", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe.each(["Europe/Rome", "America/Los_Angeles", "Asia/Tokyo"])("in %s", (timeZone) => {
    beforeEach(() => {
      vi.stubEnv("TZ", timeZone);
    });

    it("reads a plain day as that day", () => {
      expect(shown("2026-12-23")).toBe("Wed 23 Dec");
      expect(localDay(backendDate("2026-12-23"))).toBe("2026-12-23");
    });

    it("reads every timestamp form the engine writes as the same moment", () => {
      const moment = Date.UTC(2026, 11, 23, 21, 32, 39);
      for (const value of ["2026-12-23T21:32:39+00:00", "2026-12-23T21:32:39Z", "2026-12-23T22:32:39+01:00", "2026-12-23T21:32:39.000123+00:00"]) {
        expect(backendDate(value)?.getTime(), value).toBe(moment);
        expect(shown(value)).toMatch(/^(Wed 23|Thu 24) Dec$/);
      }
    });
  });

  it("shows the student's day, not the UTC one", () => {
    vi.stubEnv("TZ", "Europe/Rome");
    expect(shown("2026-12-23T23:30:00+00:00")).toBe("Thu 24 Dec");
    expect(localDay(backendDate("2026-12-23T23:30:00+00:00"))).toBe("2026-12-24");
    vi.stubEnv("TZ", "America/Los_Angeles");
    expect(shown("2026-12-23T02:00:00Z")).toBe("Tue 22 Dec");
  });

  it("never returns an invalid date", () => {
    for (const value of [null, undefined, "", "soon", "2026-13-40", "2026-02-30", "2026-12-23T99:00:00Z"]) expect(backendDate(value), String(value)).toBeNull();
    expect(localDay(null)).toBeNull();
  });

  it("sorts newest first with unknown dates last", () => {
    // As text, "10:00+02:00" would sort after "09:00Z", although it is an hour earlier.
    const dates = [null, backendDate("2026-11-24T10:00:00+02:00"), backendDate("2026-11-24T09:00:00Z"), null];
    expect(dates.sort(newestFirst).map((date) => date?.toISOString() ?? null)).toEqual(["2026-11-24T09:00:00.000Z", "2026-11-24T08:00:00.000Z", null, null]);
  });
});

describe("lesson phase", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  const at = (date: string | null, end: string | null, now: string) => lessonPhase(lessonTimes({ date, end_override: end }, undefined), new Date(now));

  it.each(["Europe/Rome", "America/Los_Angeles", "Asia/Tokyo"])("turns over at the end of the lesson, in %s too", (timeZone) => {
    vi.stubEnv("TZ", timeZone);
    expect(at("2026-12-23T23:00:00+00:00", "2026-12-24T01:00:00+01:00", "2026-12-23T23:59:59Z")).toBe("ahead");
    expect(at("2026-12-23T23:00:00+00:00", "2026-12-24T01:00:00+01:00", "2026-12-24T00:00:00Z")).toBe("over");
  });

  it("without an end, waits for the student's day to pass", () => {
    // 22:30 UTC on the 23rd: already the 23rd at 23:30 in Rome, and the 24th at 07:30 in Tokyo.
    vi.stubEnv("TZ", "Europe/Rome");
    expect(at("2026-12-23T22:30:00Z", null, "2026-12-23T22:59:00Z")).toBe("ahead");
    expect(at("2026-12-23T22:30:00Z", null, "2026-12-23T23:01:00Z")).toBe("over");
    vi.stubEnv("TZ", "Asia/Tokyo");
    expect(at("2026-12-23T22:30:00Z", null, "2026-12-23T23:01:00Z")).toBe("ahead");
  });

  it("ignores an end left before the start, and says when there is no date", () => {
    expect(lessonTimes({ date: "2026-12-24T08:00:00Z" }, { endsAt: "2026-12-23T09:30:00Z" }).endsAt).toBeNull();
    expect(at(null, null, "2026-12-23T00:00:00Z")).toBe("undated");
  });
});

describe("lecture ids", () => {
  it("joins course and number as lesson_registry.lecture_key does", () => {
    expect(lectureIdOf("STAT", 7)).toBe("STAT-L07");
    expect(lectureIdOf("STAT", 112)).toBe("STAT-L112");
    expect(lectureIdOf("STAT", null)).toBeNull();
    expect(lectureIdOf(null, 7)).toBeNull();
  });
});

describe("the course Word", () => {
  const row = (number: number, notes: Record<string, unknown>) => ({
    id: `lesson-${number}`, course: "STAT", number, title: "", recording_ids: [], transcript_ids: [], event_ids: [], not_recorded: false, hidden: false, revision_required: false, ...notes,
  });
  const library = (...lessons: Array<Record<string, unknown>>): Library => librarySchema.parse({ recordings: [], lessons });
  const linked = "/srv/linked.docx";
  const config = { onboarding: { status: "COMPLETE", completed_groups: [] }, courses: [{ code: "STAT", name: "Statistics", files: { handout: linked } }] };

  it("is where the engine finds the newest notes, before the file the course is linked to", () => {
    const old = row(1, { in_course_word: true, notes_updated_at: "2026-11-20T10:00:00Z", course_word: "/srv/old.docx" });
    const current = row(2, { in_course_word: true, notes_updated_at: "2026-11-24T10:00:00Z", course_word: "/srv/new.docx" });
    const moved = row(3, { in_course_word: true, notes_updated_at: null, course_word: null });
    const none = row(4, { in_course_word: false, notes_updated_at: null, course_word: null });
    expect(courseWord("STAT", { library: library(old, current, moved, none), config, jobs: [] })).toEqual({ path: "/srv/new.docx", missing: false });
    expect(courseWord("STAT", { library: library(moved, none), config, jobs: [] })).toEqual({ path: null, missing: true, restorable: false });
    for (const lessons of [[none], [row(5, {})]]) expect(courseWord("STAT", { library: library(...lessons), config, jobs: [] })).toEqual({ path: linked, missing: false });
    expect(courseWord("MICRO", { library: library(current), config, jobs: [] })).toEqual({ path: null, missing: false });
    // Linked, and not written yet: there is nothing to open. An engine of before does not say it.
    const named = (exists: boolean) => ({ ...config, courseWordExists: { STAT: exists } });
    expect(courseWord("STAT", { library: library(none), config: named(false), jobs: [] })).toEqual({ path: null, missing: false });
    expect(courseWord("STAT", { library: library(none), config: named(true), jobs: [] })).toEqual({ path: linked, missing: false });
    expect(courseWord("STAT", { library: library(current), config: named(false), jobs: [] }).path).toBe("/srv/new.docx");
  });

  it("can be put back only when the engine kept what it takes, and only while it is gone", () => {
    const gone = (number: number, can: boolean) => row(number, { in_course_word: true, notes_updated_at: null, course_word: null, can_restore_word: can });
    expect(courseWord("STAT", { library: library(gone(3, false), gone(4, true)), config, jobs: [] })).toEqual({ path: null, missing: true, restorable: true });
    const back = row(4, { in_course_word: true, notes_updated_at: null, course_word: "/srv/back.docx", can_restore_word: true });
    expect(courseWord("STAT", { library: library(back), config, jobs: [] })).toEqual({ path: "/srv/back.docx", missing: false });
  });

  it("is where this app's newest job put the notes, for a lesson the library does not list", () => {
    const job = (day: number, word: string | null): Job => ({ jobId: `job-${day}`, kind: "lesson", state: "succeeded", startedAt: `2026-11-${day}T09:00:00Z`, finishedAt: `2026-11-${day}T09:01:00Z`, courseCode: "STAT", lectureIds: ["STAT-L01"], word });
    const jobs = [job(20, "/srv/old.docx"), job(24, "/srv/new.docx"), job(25, null)];
    expect(courseWord("STAT", { library: library(), config, jobs })).toEqual({ path: "/srv/new.docx", missing: false });
    expect(courseWord("MICRO", { library: library(), config, jobs })).toEqual({ path: null, missing: false });
    // The engine's own record comes first.
    expect(courseWord("STAT", { library: library(row(1, { in_course_word: true, notes_updated_at: null, course_word: "/srv/real.docx" })), config, jobs }).path).toBe("/srv/real.docx");
  });

  it("says nothing for an engine that does not say", () => {
    expect(publishedNotes({})).toBeNull();
    expect(publishedNotes({ in_course_word: false })).toEqual({ inWord: false, updatedAt: null, word: null, outdated: null, toCheck: false });
  });

  it("are outdated only when the engine compared the files, and only while they are in the Word", () => {
    const notes_outdated = { reason: "La slide è cambiata.", files: [{ name: "L4.pdf", change: "changed" }] };
    expect(publishedNotes({ in_course_word: true, notes_outdated })).toMatchObject({ outdated: { words: "La slide è cambiata.", files: ["L4.pdf"] }, toCheck: false });
    expect(publishedNotes({ in_course_word: true, notes_outdated: null, notes_to_check: true })).toMatchObject({ outdated: null, toCheck: true });
    expect(publishedNotes({ in_course_word: false, notes_outdated })).toMatchObject({ outdated: null, toCheck: false });
  });
});

it("names a recording as the student does, never with the code of its copy", () => {
  const copy = "/srv/processate/Lezione di prova--13ae1298c1e4.m4a";
  expect(recordingFile({ path: copy, original_name: "Lezione di prova.m4a" })).toBe("Lezione di prova.m4a");
  expect(recordingFile({ path: copy, original_name: "Lezione di prova--13ae1298c1e4.m4a" })).toBe("Lezione di prova.m4a");
  expect(recordingFile({ path: copy })).toBe("Lezione di prova.m4a");
  expect(recordingFile({ path: "C:\\Lessons\\STAT 1.wav" })).toBe("STAT 1.wav");
});
