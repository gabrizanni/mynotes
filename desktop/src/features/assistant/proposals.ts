/**
 * What a link of a reply proposes for a calendar, as it stands today (pure). The words of the button are
 * made from what the calendar and the courses really have, never from the reply; the student presses it.
 */
import type { CaptureDashboard, CaptureSource } from "../../rpc";
import { countOf, findTitles, isSearchable, namesWith, recordedFor, savedSearches, takesRules, titleKey, type Courses, type FoundTitle } from "../calendar/search";
import type { Proposal } from "./links";

export type Offer = {
  readonly source: CaptureSource;
  /** The names it is about, and how many events still to come: none, when they are over or the calendar changed. */
  readonly names: readonly FoundTitle[];
  readonly events: number;
  /** It is so already. */
  readonly settled: boolean;
} & ({ readonly kind: "record"; readonly text: string; readonly course: Courses[number]; /** Some have the words, and a search changes nothing for them. */ readonly kept: boolean } | { readonly kind: "skip"; readonly title: string });

/** Null for a calendar or a course that is not there, and for a calendar that takes no rules: nothing is offered. */
export function offerOf(proposal: Proposal, dashboard: CaptureDashboard, courses: Courses, now: Date): Offer | null {
  const source = dashboard.sources.find((candidate) => candidate.sourceID === proposal.source);
  if (!source || !takesRules(source)) return null;
  if (proposal.kind === "record") {
    const { text } = proposal;
    const course = courses.find((candidate) => candidate.code === proposal.course);
    if (!course || !isSearchable(text)) return null;
    const found = findTitles(source, dashboard, courses, text, now);
    const names = recordedFor(found, course.code);
    const saved = savedSearches(source, courses).some((search) => search.courseCode === course.code && titleKey(search.text) === titleKey(text));
    return { kind: "record", source, text, course, names, events: countOf(names), kept: found.length > names.length, settled: saved || (names.length > 0 && names.every((row) => row.courseCode === course.code)) };
  }
  // By a name of the calendar, or by the title of one event, which can have the number of its lesson too.
  const asked = titleKey(proposal.title);
  const titles = new Map(dashboard.events.map((event) => [event.id, event.title]));
  const isAsked = (title: string | undefined) => title !== undefined && titleKey(title) === asked;
  const title = source.titles?.find((row) => isAsked(row.title) || row.eventIDs.some((id) => isAsked(titles.get(id))))?.title;
  if (asked === "" || title === undefined) return { kind: "skip", source, title: proposal.title, names: [], events: 0, settled: false };
  const same = (name: string) => titleKey(name) === titleKey(title);
  const names = namesWith(source, dashboard, courses, now, (_title, name) => same(name));
  const recorded = source.titles?.some((row) => same(row.title) && (row.records > 0 || row.courseCode !== null)) === true;
  return { kind: "skip", source, title, names, events: countOf(names), settled: !recorded };
}
