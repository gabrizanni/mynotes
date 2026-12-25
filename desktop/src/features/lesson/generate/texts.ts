/** What each end of a notes run says: the same words in the sheet, on the lesson's page and in the toast. */
import { localeFor, type Lang, type Messages } from "../../../i18n";
import { refusalInEnglish } from "../../../i18n/engine.en";
import { createFormatters } from "../../../i18n/format";
import type { LessonDetail } from "../model";
import { jobLessonNumbers, type Half, type NotCompared, type Outcome, type OutcomeKind, type ReviewPoint, type Rewritten, type StopKind } from "./model";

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
  /** "Lesson 3": asked for with the others, and left as they were in the Word. */
  leftOut?: { lessons: string; count: number } | null;
}

/** Why the engine left a lesson as it is although a file of it changed. */
export function notComparedWords(t: Messages, lang: Lang, { words, files }: NotCompared): string {
  return (lang === "it" && words) || t.lesson.generate.notCompared(files.map((file) => file.name).join(", "));
}

/** Why a lesson that is in the Word is written again. The Italian words have the names of the files in them. */
export function rewrittenWords(t: Messages, lang: Lang, { code, words, was, files }: Rewritten): string {
  if (lang === "it" && words) return words;
  const g = t.lesson.generate;
  if (code === "renumbered" && was !== null) return g.renumbered(t.lesson.lessonsLabel([was]));
  const why = (code && g.rewritten[code]) || g.rewritten.sources_unknown || "";
  return files.length > 0 ? `${why} (${files.map((file) => file.name).join(", ")})` : why;
}

/** One thing to check in the notes, or to know before they start. The engine's sentence is Italian: only the app in Italian shows it. */
export function pointWords(t: Messages, lang: Lang, { text, code, lessonNumber, sameAs, names = [], why }: ReviewPoint): string {
  if (lang === "it" && text) return text;
  const o = t.lesson.outcome;
  if (code === "same_lecture" && lessonNumber !== null && sameAs !== undefined) return o.sameLecture(t.lesson.lessonsLabel([lessonNumber, sameAs].sort((a, b) => a - b)));
  const named: Readonly<Record<string, (files: string, count: number) => string>> = o.pointsNamed;
  const about = names.length > 0 ? (named[`${code ?? ""}_${why ?? ""}`] ?? named[code ?? ""]) : undefined;
  const points: Readonly<Record<string, string>> = o.points;
  return about?.(names.map(o.quoted).join(", "), names.length) ?? points[code ?? ""] ?? o.lookCloser;
}

/** One line for each thing to know. With `several` lessons it names them, and those with the same thing share the line. */
export function pointLines(t: Messages, lang: Lang, points: readonly ReviewPoint[], several: boolean): string[] {
  const lines = new Map<string, number[]>();
  const pairs = new Set<string>();
  for (const point of points) {
    if (point.code === "same_lecture" && point.lessonNumber !== null && point.sameAs !== undefined) {
      // Each of the two lessons has the warning: it is one thing to check.
      const pair = [point.lessonNumber, point.sameAs].sort((a, b) => a - b).join();
      if (pairs.has(pair)) continue;
      pairs.add(pair);
    }
    const words = pointWords(t, lang, point);
    // The sentence about two equal lessons names them both already.
    const numbers = point.lessonNumber === null || point.code === "same_lecture" ? [] : [point.lessonNumber];
    lines.set(words, [...new Set([...(lines.get(words) ?? []), ...numbers])]);
  }
  return [...lines].map(([words, numbers]) => (several && numbers.length > 0 ? `${t.lesson.lessonsLabel(numbers.sort((a, b) => a - b))}: ${words}` : words));
}

/** Why the notes in the Word are to be written again, null when they are not: the engine's own words in Italian. */
export function outdatedWords(t: Messages, lang: Lang, { notes, transcriptId }: Pick<LessonDetail, "notes" | "transcriptId">): string | null {
  if (!notes.outdated) return null;
  const { words, files } = notes.outdated;
  // No file changed, and the lesson has no text: the one of the notes was given to another lesson.
  const elsewhere = files.length === 0 && transcriptId === null;
  return (lang === "it" && words) || (elsewhere ? t.lesson.rail.textElsewhere : t.lesson.rail.outdated(files.join(", ")));
}

/** How far the notes of these lessons go, and what a whole version costs. */
export function halvesWords(t: Messages, lang: Lang, halves: readonly Half[], count: number): OutcomeWords {
  const o = t.lesson.outcome;
  const named = (list: readonly Half[]) => t.lesson.lessonsLabel(jobLessonNumbers({ lectureIds: list.map((half) => half.lectureId) }));
  // The engine's sentence has the cost, and where the parts are.
  if (lang === "it" && halves.every((half) => half.words)) return { headline: halves.map((half) => (count > 1 ? `${named([half])}: ${half.words ?? ""}` : half.words)).join(" "), detail: null };
  return { headline: o.partWritten(named(halves)), detail: `${halves.every((half) => half.kept) ? o.partKept : o.partInWord} ${o.wholeCosts}` };
}

/**
 * One line for a run of several lessons: what is done, where it stopped, what is left and how many
 * requests that takes. The Italian sentence of the engine has all of it, but for what waits for a yes.
 */
export function placeWords(t: Messages, lang: Lang, { place, message }: Outcome, missing: readonly number[], inWord: (lessonNumber: number) => boolean): string | null {
  if (!place) return null;
  if (lang === "it" && message) return place.toApprove ? t.lesson.outcome.placeToApprove(t.lesson.lessonsLabel(place.written)) : null;
  const o = t.lesson.outcome;
  const label = (numbers: readonly number[]) => t.lesson.lessonsLabel(numbers);
  const there = place.written.filter(inWord);
  const others = place.written.filter((number) => !there.includes(number));
  return [
    // What is in the Word now is the library's to say: a lesson the student edited may be in one of its own.
    there.length > 0 && o.placeInWord(label(there)),
    others.length > 0 && (place.toApprove ? o.placeToApprove : o.placeWritten)(label(others)),
    place.at !== null && o.placeAt(label([place.at])),
    missing.length > 0 && o.placeLeft(label(missing), place.requests),
  ]
    .filter(Boolean)
    .join(" ");
}

/** Why the audio got no transcript, when the engine said it; null when there simply is none yet. */
export function noTranscriptWords(lang: Lang, { message, refused }: Outcome): string | null {
  return lang === "it" ? message : refusalInEnglish(refused ?? null);
}

const isStop = (t: Messages, kind: OutcomeKind): kind is StopKind => kind in t.lesson.outcome.stops;

export function outcomeWords(t: Messages, lang: Lang, outcome: Outcome, { assistant, lessons, count, points = 0, separate = false, leftOut = null }: OutcomeSubject): OutcomeWords {
  const o = t.lesson.outcome;
  const { kind, message, cost } = outcome;
  const left = leftOut && o.leftOut(leftOut.lessons, leftOut.count);
  const told = lang === "it" ? message : null;
  if (isStop(t, kind)) {
    // The engine writes for a student who reads Italian; any other language has the app's own words, by cause.
    if (told) return { headline: told, detail: separate ? o.separateWord : null };
    if (kind === "wordMissing") return { headline: o.stops.wordMissing(), detail: outcome.fix === "restoreWord" ? o.wordMissingRestore : separate ? o.wordMissingBody : o.wordMissingResume };
    if (kind === "earlierAnswer") return { headline: o.stops.earlierAnswer(), detail: o.earlierBody };
    if (kind === "wordUnreadable" && outcome.fix === "restoreWord") return { headline: o.stops.wordUnreadable(), detail: o.unreadableRestore };
    // Of several lessons, a line of its own says what is done and how many requests are left.
    const price = cost && (cost === "rewrite" || typeof outcome.place?.requests !== "number") ? o.cost[cost] : null;
    if (kind === "quota" && outcome.retryAt) {
      const format = createFormatters(localeFor(lang, navigator.languages));
      const back = new Date(outcome.retryAt);
      return { headline: `${o.stops.quota(assistant)} ${o.quotaBack(`${format.dayShort(back)}, ${format.time(back)}`)}`, detail: price };
    }
    if (kind === "partOnly" && outcome.halves) return halvesWords(t, lang, outcome.halves, count);
    const say: (assistant: string) => string = o.stops[kind];
    const refused = lang === "it" ? null : refusalInEnglish(outcome.refused ?? null);
    return { headline: refused ?? say(assistant), detail: price };
  }
  switch (kind) {
    case "completed":
      return { headline: o.completed(lessons, count), detail: left };
    case "warnings":
      if (outcome.without) return { headline: o.incomplete(count, count + outcome.without.length), detail: [o.completed(lessons, count), left].filter(Boolean).join(" ") };
      return { headline: o.warnings(points || 1, count), detail: left };
    case "unchanged":
      return { headline: o.unchanged(lessons, count), detail: null };
    case "incomplete": {
      const { written, asked, missing } = outcome.short ?? { written: count, asked: count, missing: [] };
      return { headline: o.incomplete(written, asked), detail: [missing.length > 0 && o.incompleteBody(t.lesson.lessonsLabel(missing), missing.length), left].filter(Boolean).join(" ") || null };
    }
    case "partWritten": {
      const { headline, detail } = halvesWords(t, lang, outcome.halves ?? [], count);
      return { headline, detail: [detail, left].filter(Boolean).join(" ") || null };
    }
    case "undone":
      return { headline: outcome.earlier ? o.setBack(lessons, count) : o.undone(lessons, count), detail: o.undoneBody };
    case "needsTranscript":
      return { headline: noTranscriptWords(lang, outcome) ?? o.needsTranscript(lessons, count), detail: null };
    case "twoTexts":
      return { headline: told ?? o.twoTexts(lessons, count), detail: null };
    case "occupied":
      return { headline: told ?? o.occupied(lessons), detail: null };
    case "awaitingApproval":
      if (outcome.halves) {
        // Known before the student says yes.
        const { headline, detail } = halvesWords(t, lang, outcome.halves, count);
        return { headline: o.awaitingApproval, detail: [headline, detail, o.awaitingApprovalBody].filter(Boolean).join(" ") };
      }
      return { headline: o.awaitingApproval, detail: o.awaitingApprovalBody };
    case "partial":
      return { headline: o.partial, detail: o.separateWord };
    case "conflict":
      if (outcome.stays) return { headline: (outcome.stays === "marks" ? o.marksLost : o.notOurs)(lessons), detail: null };
      return { headline: o.conflict(lessons, count), detail: separate ? o.separateWord : null };
  }
}
