import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFormatters } from "../i18n/format";
import { backendDate, lectureIdOf, lessonPhase, lessonTimes, localDay, newestFirst, recordingFile } from "./lessons";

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

it("names a recording as the student does, never with the code of its copy", () => {
  const copy = "/srv/processate/Lezione di prova--13ae1298c1e4.m4a";
  expect(recordingFile({ path: copy, original_name: "Lezione di prova.m4a" })).toBe("Lezione di prova.m4a");
  expect(recordingFile({ path: copy, original_name: "Lezione di prova--13ae1298c1e4.m4a" })).toBe("Lezione di prova.m4a");
  expect(recordingFile({ path: copy })).toBe("Lezione di prova.m4a");
  expect(recordingFile({ path: "C:\\Lessons\\STAT 1.wav" })).toBe("STAT 1.wav");
});
