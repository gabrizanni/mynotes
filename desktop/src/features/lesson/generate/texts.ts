/** What each end of a notes run says: the same words in the sheet, on the lesson's page and in the toast. */
import type { Lang, Messages } from "../../../i18n";
import type { Outcome, OutcomeKind, StopKind } from "./model";

export interface OutcomeWords {
  headline: string;
  /** What to know before the button: where the notes are, or what going on costs. */
  detail: string | null;
}

export interface OutcomeSubject {
  assistant: string;
  /** "Lesson 7" / "Lessons 5–7". */
  lessons: string;
  count: number;
  /** Points worth checking in the notes. */
  points?: number;
  /** Some of the new notes are in a Word of their own. */
  separate?: boolean;
}

const isStop = (t: Messages, kind: OutcomeKind): kind is StopKind => kind in t.lesson.outcome.stops;

export function outcomeWords(t: Messages, lang: Lang, outcome: Outcome, { assistant, lessons, count, points = 0, separate = false }: OutcomeSubject): OutcomeWords {
  const o = t.lesson.outcome;
  const { kind, message, cost } = outcome;
  if (isStop(t, kind)) {
    // The engine writes for a student who reads Italian; any other language has the app's own words, by cause.
    if (message && lang === "it") return { headline: message, detail: separate ? o.separateWord : null };
    if (kind === "wordMissing") return { headline: o.stops.wordMissing(), detail: separate ? o.wordMissingBody : o.wordMissingResume };
    const say: (assistant: string) => string = o.stops[kind];
    return { headline: (kind === "needsReview" && message) || say(assistant), detail: cost && o.cost[cost] };
  }
  switch (kind) {
    case "completed":
      return { headline: o.completed(lessons, count), detail: null };
    case "warnings":
      return { headline: o.warnings(points || 1), detail: null };
    case "undone":
      return { headline: o.undone(lessons, count), detail: o.undoneBody };
    case "needsTranscript":
      return { headline: o.needsTranscript(lessons, count), detail: null };
    case "awaitingApproval":
      return { headline: o.awaitingApproval, detail: o.awaitingApprovalBody };
    case "partial":
      return { headline: o.partial, detail: o.separateWord };
    case "conflict":
      return { headline: o.conflict(lessons, count), detail: separate ? o.separateWord : null };
  }
}
