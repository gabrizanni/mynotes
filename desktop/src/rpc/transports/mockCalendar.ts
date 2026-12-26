/** What the engine works out of a calendar (capture_calendar.py, capture_dashboard.titles), for the mock transport. */
import type { Json } from "./fixtures";

type JsonObject = { [key: string]: Json };

const isObject = (value: Json | undefined): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);
const rows = (value: Json | undefined): JsonObject[] => (Array.isArray(value) ? value.filter(isObject) : []);
const text = (value: Json | undefined): string => (typeof value === "string" ? value : "");

const words = (title: string) => (title.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
const LESSON = /\b(?:L|Lesson\s*|Lecture\s*|Lezione\s*|Session\s*)\d{1,3}\b/gi;

/** As `name_key`: the same for every event of a series, whatever the number of the lesson. */
export const nameKey = (title: string): string => words(title.replace(LESSON, " ")) || words(title.replace(/\d/g, " ")) || title.trim();

/** As `with_rule`: it takes the place of what was said before of the same name. */
export function addRule(source: JsonObject, rule: JsonObject): void {
  source.mappings = [...rows(source.mappings).filter((mapping) => mapping.match !== rule.match && !(mapping.exact && nameKey(text(mapping.match)) === nameKey(text(rule.match)))), rule];
}

/** Whether a rule speaks of this title. */
export const ruleTakes = (rule: JsonObject, title: string): boolean =>
  rule.exact ? nameKey(text(rule.match)) === nameKey(title) : ` ${words(title)} `.includes(` ${words(text(rule.match))} `);

/** Whether a saved search finds this title: its words, the last only begun. */
export const searchTakes = (rule: JsonObject, title: string): boolean => rule.search === true && ` ${words(title)}`.includes(` ${words(text(rule.match))}`);

export const sameSearch = (rule: JsonObject, match: string): boolean => rule.search === true && words(text(rule.match)) === words(match);

/** As `classify`, for the events still to come of a calendar whose searches changed. `changed`: the one that was added or removed. */
export function searchAgain(dashboard: JsonObject, source: JsonObject, changed: JsonObject, now: Date): void {
  for (const event of rows(dashboard.events)) {
    const title = text(event.title);
    if (event.sourceID !== source.sourceID || Date.parse(text(event.startsAt)) <= now.getTime() || !searchTakes(changed, title)) continue;
    const said = rows(source.mappings).find((rule) => rule.exact && ruleTakes(rule, title));
    const named = rows(dashboard.courses).find((course) => ` ${words(title)} `.includes(` ${words(text(course.name))} `));
    // The name of a course that has the words and more says better what it is.
    const name = named ? words(text(named.name)) : "";
    const search = rows(source.mappings).find((rule) => searchTakes(rule, title) && !(name !== words(text(rule.match)) && ` ${name} `.includes(` ${words(text(rule.match))} `)));
    Object.assign(event, { courseCode: (said ?? search)?.courseCode ?? (said ? null : (named?.code ?? null)), lessonNumber: null });
  }
  settleCalendars(dashboard);
}

/** As `leave_out_what_is_no_lesson`: only lessons are recorded, unless every event of the calendar is. */
export function settleCalendars(dashboard: JsonObject): void {
  for (const source of rows(dashboard.sources)) {
    for (const event of rows(dashboard.events)) {
      if (event.sourceID !== source.sourceID) continue;
      const excluded = rows(source.mappings).some((rule) => rule.exact && rule.courseCode === null && ruleTakes(rule, text(event.title)));
      const lesson = event.courseCode !== null || (source.importMode === "all_timed" && !excluded);
      if (!lesson && event.eligibility === "SCHEDULED") Object.assign(event, { eligibility: "CANCELLED", reasonCode: "NOT_A_LESSON", recordingEnabled: false });
      if (lesson && event.reasonCode === "NOT_A_LESSON") {
        Object.assign(event, { eligibility: "SCHEDULED", recordingEnabled: true });
        delete event.reasonCode;
      }
    }
  }
}

function titlesOf(source: JsonObject, events: readonly JsonObject[], now: Date): JsonObject[] {
  const found = new Map<string, { title: string; courseCode: Json; count: number; records: number; next: string; eventIDs: string[] }>();
  const ahead = events.filter((event) => event.sourceID === source.sourceID && event.sourceEligibility === "SCHEDULED" && Date.parse(text(event.endsAt)) > now.getTime());
  for (const event of ahead.sort((a, b) => text(a.startsAt).localeCompare(text(b.startsAt)))) {
    const key = JSON.stringify([nameKey(text(event.title)), event.courseCode ?? null]);
    const row = found.get(key) ?? { title: text(event.title), courseCode: event.courseCode ?? null, count: 0, records: 0, next: text(event.startsAt), eventIDs: [] };
    const records = event.eligibility === "SCHEDULED";
    if (records && row.records === 0) row.next = text(event.startsAt);
    found.set(key, { ...row, count: row.count + 1, records: row.records + (records ? 1 : 0), eventIDs: [...row.eventIDs, text(event.id)] });
  }
  return [...found.values()].sort((a, b) => b.count - a.count || a.next.localeCompare(b.next));
}

/** `capture.dashboard` as the engine answers it: with the names of each calendar. */
export function calendarView(dashboard: JsonObject, now: Date): JsonObject {
  const events = rows(dashboard.events);
  return { ...dashboard, ...(Array.isArray(dashboard.sources) ? { sources: rows(dashboard.sources).map((source) => ({ modeChosen: false, ...source, titles: titlesOf(source, events, now) })) } : {}) };
}
