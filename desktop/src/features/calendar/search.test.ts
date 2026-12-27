import { describe, expect, it } from "vitest";

import cases from "../../../../tests/fixtures/calendar-search.json";
import type { CaptureDashboard, CaptureSource } from "../../rpc";
import { countOf, findTitles, isSearchable, recordedFor, savedSearches, takesRules, titleHas, titleKey } from "./search";

describe("the words of a title", () => {
  it.each(cases)("$text in $title: $matches, as for the engine", ({ title, text, matches }) => {
    expect(titleHas(title, text)).toBe(matches);
  });

  it("are the same whatever their case and form", () => {
    expect(titleKey("  Straßen_und—WEGE  (ﬁne) ")).toBe("strassen und wege fine");
    expect(titleKey("ΟΔΟΣ")).toBe(titleKey("οδοσ"));
    expect(titleHas("Storia dell’arte", "dell'arte")).toBe(true);
  });

  it("are looked for from three letters to eighty, whatever is between them", () => {
    expect(["", "ab", " a - b ", "…", "abc", "a b c", "x".repeat(80), "x".repeat(81), `abc${" ".repeat(78)}`].map(isSearchable)).toEqual([false, false, false, false, true, true, true, false, false]);
  });
});

const now = new Date("2026-11-26T09:42:00Z");
const courses = [{ code: "MAT", name: "Matematica analitica 2560" }, { code: "FIN", name: "Finanza" }];
const event = (id: string, title: string, day: number) => ({ id, title, startsAt: `2026-11-${day}T08:00:00Z` });
const row = (title: string, courseCode: string | null, ...eventIDs: string[]) => ({ title, courseCode, count: eventIDs.length, records: 0, next: "2026-11-27T08:00:00Z", eventIDs });
const calendar = {
  sourceID: "mine",
  importMode: "courses",
  mappings: [
    { match: "Matematica per gioco", courseCode: null, exact: true },
    { match: "finanz", courseCode: "FIN", search: true },
    { match: "analisi", courseCode: "GONE", search: true },
    { match: "Finanza", courseCode: "FIN" },
    { match: "Yoga", courseCode: "FIN", exact: true },
  ],
  titles: [row("Matematica", null, "1", "2", "3"), row("Matematica finanziaria", "FIN", "4"), row("Matematica per gioco", null, "5"), row("Yoga", "FIN", "6")],
} as unknown as CaptureSource;
const dashboard = {
  sources: [calendar],
  events: [event("1", "Matematica, lezione 1", 26), event("2", "Matematica, lezione 2", 28), event("3", "Matematica, lezione 3", 27), event("4", "Matematica finanziaria", 29), event("5", "Matematica per gioco", 30), event("6", "Yoga", 27)],
} as unknown as CaptureDashboard;

describe("what they find in a calendar", () => {
  const find = (text: string) => findTitles(calendar, dashboard, courses, text, now);

  it("is each name with what is still to come, its course, and what the student left out", () => {
    // The first one has begun.
    expect(find("matem")).toMatchObject([
      { title: "Matematica", count: 2, next: new Date("2026-11-27T08:00:00Z"), courseName: null, keeps: false },
      { title: "Matematica finanziaria", count: 1, courseCode: "FIN", courseName: "Finanza", keeps: false },
      { title: "Matematica per gioco", count: 1, keeps: true },
    ]);
    expect(countOf(recordedFor(find("matem"), "MAT"))).toBe(3);
    expect(find("lezione 3")).toMatchObject([{ title: "Matematica", count: 1 }]);
    expect(find("tematica")).toEqual([]);
  });

  it("counts what the engine moves, and not what the student or a longer name of a course has decided", () => {
    const moved = (text: string, course: string | null, named = courses) => recordedFor(findTitles(calendar, dashboard, named, text, now), course).map((found) => found.title);
    expect(moved("yoga", "MAT")).toEqual([]);
    expect(moved("yoga", "FIN")).toEqual(["Yoga"]);
    const financial = [{ code: "MAT", name: "Analisi 1" }, { code: "FIN", name: "Matematica finanziaria" }];
    expect(moved("matematica", "MAT", financial)).toEqual(["Matematica"]);
    expect(moved("matematica", "FIN", financial)).toEqual(["Matematica", "Matematica finanziaria"]);
    expect(moved("matematica", null, financial)).toEqual(["Matematica"]);
    // A word only begun counts like the whole one, and the whole name says no more than itself.
    expect(moved("matemat", "MAT", financial)).toEqual(["Matematica"]);
    expect(moved("matematica finanziaria", "MAT", financial)).toEqual(["Matematica finanziaria"]);
  });

  it("leaves what longer words already kept have found", () => {
    const narrow = { ...calendar, mappings: [{ match: "matematica finanziaria", courseCode: "FIN", search: true }] } as unknown as CaptureSource;
    expect(recordedFor(findTitles(narrow, dashboard, courses, "matematica", now), "MAT").map((found) => found.title)).not.toContain("Matematica finanziaria");
  });

  it("is kept by the calendar as words and their course, apart from its other rules", () => {
    expect(savedSearches(calendar, courses)).toEqual([
      { text: "finanz", courseCode: "FIN", courseName: "Finanza" },
      { text: "analisi", courseCode: "GONE", courseName: "GONE" },
    ]);
    expect(["courses", "all_timed", "mapped", null].map((importMode) => takesRules({ ...calendar, importMode }))).toEqual([true, true, false, false]);
  });
});
