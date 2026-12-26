/**
 * Generate notes flow: pure view-model (unit-tested in model.test.ts). No strings here.
 *
 * - `flowView(job)`: which face the sheet shows (setup, live stepper, or an outcome).
 * - `outcomeOf(job)`: every backend outcome → one problem + one fix (UX-SPEC §3 outcome table).
 * - `stageTimeline(job, timings, now)`: StageStepper input, elapsed per stage, never a percentage.
 * - `sourceChecklist(plan, library, lectureIds)`: per lesson, its transcript (the library knows) and
 *   its slides and files (`notes.plan` knows, once they are gathered).
 */
import { z } from "zod";

import type { Job, Library, LibraryLesson, MethodParams, MethodResult, NotesStop } from "../../../rpc";
import { notesRunScopeSchema } from "../../../rpc/schema";
import { backendDate, isTranscribed, lectureIdOf, lectureIdOfLesson, publishedNotes, recordingsOf } from "../../../rpc/lessons";
import type { StageTiming } from "../../../state/slices/jobs";

const optionalText = z.string().nullish().catch(null);
/** A row nobody described carries its code: codes never appear in the UI (UX-SPEC §5). */
const CODE = /^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+$/;

export const NOTES_STAGES = ["CHECKING", "GENERATING", "BUILDING_WORD", "UPDATING_WORD"] as const;
/** A lesson taken from its audio: the same, after the transcription. */
export const LESSON_STAGES = ["CHECKING", "TRANSCRIBING", "GENERATING", "BUILDING_WORD", "UPDATING_WORD"] as const;
export type NotesStage = (typeof LESSON_STAGES)[number];
/** The steps this job goes through: one that was given a text has nothing to transcribe. */
export const stagesOf = (job: Pick<Job, "kind" | "request"> | null): readonly NotesStage[] => (job?.kind === "lesson" && !job.request?.transcript ? LESSON_STAGES : NOTES_STAGES);
/** The stepper's last row; it has no timing of its own. */
export const DONE_STAGE = "DONE";

export type OutcomeKind =
  // The run ended with an answer.
  | "completed"
  | "warnings"
  // Everything it was asked was in the Word already: nothing was written.
  | "unchanged"
  // The agent stopped before the last lessons: the others are in the Word.
  | "incomplete"
  // It wrote only the beginning of a lesson and ended as if it had finished: never "ready".
  | "partWritten"
  | "undone"
  | "needsTranscript"
  // Two texts for one lesson, or another text for one that has its own: the student chooses.
  | "twoTexts"
  | "occupied"
  | "awaitingApproval"
  | "partial"
  | "conflict"
  // It stopped: one kind for each cause the engine tells (`stop.code`).
  | StopKind;

export type StopKind =
  | "quota"
  | "signIn"
  | "offline"
  | "slept"
  | "unavailable"
  | "timeout"
  | "endless"
  | "agentError"
  | "cancelled"
  | "interrupted"
  | "noAnswer"
  | "earlierAnswer"
  | "noLesson"
  | "filesChanged"
  | "olderVersion"
  | "wordFailed"
  | "wordMissing"
  | "wordUnreadable"
  | "wordLocked"
  // Like `partWritten`, but the Word kept the fuller notes of before.
  | "partOnly"
  // Its text is another lesson's now.
  | "changedMeanwhile"
  | "textElsewhere"
  | "diskFull"
  | "running"
  | "notStarted"
  | "needsReview";

/** `resume` finishes the same writing. `rewrite` is a new one: it is paid again, so it always asks first. */
export type OutcomeAction = "openWord" | "undo" | "transcribe" | "openLesson" | "replaceText" | "setup" | "writeOthers" | "restoreWord" | "findWord" | "resume" | "rewrite" | "signIn" | "settings" | "openPreview" | "approve" | "decline" | "askAssistant" | "copyDetails";

export interface Outcome {
  kind: OutcomeKind;
  /** Raw status for the StatusChip (`notes` table); never shown as text. */
  status: string;
  tone: "success" | "warning" | "danger";
  /** The one fix button; null when the only thing to do is wait. */
  fix: OutcomeAction | null;
  /** Quieter actions next to it. */
  others: readonly OutcomeAction[];
  /** What going on takes, for a run that stopped: `unsaid` when the engine gave no reason, null when nothing goes on. */
  cost: "free" | "request" | "rewrite" | "unsaid" | null;
  /** The engine's own words: what happened and what going on costs, in Italian. */
  message: string | null;
  /** The code of a refusal, for its words in English. */
  refused?: string;
  /** For `incomplete`: how many lessons got their notes, of how many, and which did not. */
  short?: { written: number; asked: number; missing: readonly number[] };
  /** The lessons a run went on without: they had no text, or two. No agent stopped before them. */
  without?: readonly number[];
  /** For `partWritten`, and for notes waiting for approval: the lessons whose notes stop before the end. */
  halves?: readonly Half[];
  /** For `conflict`: why the lesson stays as it is in the Word, when it is not an edit of the student. */
  stays?: Stays;
  /** For `quota`: when the allowance is back, if the agent said it. */
  retryAt?: string;
  /** For a run of several lessons that stopped at one of them. */
  place?: Place;
  /** For `undone`: the lessons that are out of the Word. An undo takes back one update, so one lesson of several. */
  takenOut?: string[];
  /** The Word has the version these lessons had before the run, not nothing. */
  earlier?: boolean;
}

/** Where a run of several lessons stopped. */
export interface Place {
  /** Already done by this run. */
  written: readonly number[];
  /** They are in a Word that waits for the student's yes. */
  toApprove: boolean;
  at: number | null;
  /** How many times going on calls the agent, for all the lessons that are missing; null for an older engine. */
  requests: number | null;
}

export interface Half {
  lectureId: string;
  /** How far the notes go and what a whole version costs, in Italian. */
  words: string | null;
  /** The course Word still has the fuller version of before. */
  kept: boolean;
}

type OutcomeSpec = Pick<Outcome, "kind" | "tone" | "fix"> & { others?: readonly OutcomeAction[] };

/** The runs that ended with an answer, by its status. */
const ANSWERS: Record<string, OutcomeSpec> = {
  COMPLETED: { kind: "completed", tone: "success", fix: "openWord", others: ["undo"] },
  COMPLETED_WITH_WARNINGS: { kind: "warnings", tone: "warning", fix: "openWord", others: ["undo"] },
  NEEDS_TRANSCRIPT: { kind: "needsTranscript", tone: "warning", fix: "transcribe" },
  AWAITING_APPROVAL: { kind: "awaitingApproval", tone: "warning", fix: "openPreview", others: ["decline"] },
  // Some lessons met the student's own edits, which stay: their new notes are in a Word of their own (`lessonWords`).
  PARTIALLY_PUBLISHED: { kind: "partial", tone: "warning", fix: "askAssistant", others: ["openWord"] },
  PERSONAL_CONTENT_CONFLICT: { kind: "conflict", tone: "warning", fix: "askAssistant" },
};

interface StopSpec {
  kind: StopKind;
  status: string;
  tone?: "danger";
  /** What comes before going on; whether that is resuming, writing again or waiting is the engine's to say. */
  fix?: OutcomeAction;
  others?: readonly OutcomeAction[];
}

/** The runs that stopped, by `stop.code`. */
const STOPS: Record<string, StopSpec> = {
  quota_exhausted: { kind: "quota", status: "PAUSED_QUOTA" },
  sign_in_needed: { kind: "signIn", status: "PAUSED_AUTH", fix: "signIn" },
  offline: { kind: "offline", status: "PAUSED_NETWORK" },
  computer_slept: { kind: "slept", status: "PAUSED_SLEEP" },
  agent_unavailable: { kind: "unavailable", status: "STOPPED", fix: "settings" },
  agent_timeout: { kind: "timeout", status: "STOPPED" },
  answer_endless: { kind: "endless", status: "STOPPED", others: ["settings"] },
  agent_error: { kind: "agentError", status: "STOPPED" },
  interrupted: { kind: "interrupted", status: "STOPPED" },
  no_answer: { kind: "noAnswer", status: "STOPPED" },
  earlier_answer: { kind: "earlierAnswer", status: "STOPPED", others: ["rewrite"] },
  no_lesson_in_answer: { kind: "noLesson", status: "STOPPED" },
  files_changed: { kind: "filesChanged", status: "STOPPED" },
  older_version: { kind: "olderVersion", status: "STOPPED" },
  word_failed: { kind: "wordFailed", status: "STOPPED" },
  course_word_missing: { kind: "wordMissing", status: "COURSE_WORD_MISSING", others: ["findWord"] },
  course_word_unreadable: { kind: "wordUnreadable", status: "STOPPED" },
  course_word_not_writable: { kind: "wordLocked", status: "STOPPED" },
  lesson_incomplete: { kind: "partOnly", status: "INCOMPLETE" },
  changed_meanwhile: { kind: "changedMeanwhile", status: "STOPPED" },
  text_elsewhere: { kind: "textElsewhere", status: "STOPPED" },
  disk_full: { kind: "diskFull", status: "STOPPED" },
  already_running: { kind: "running", status: "GENERATING" },
};
/** The `stop.code` of the statuses that earlier versions saved without one: a job stopped before an update keeps its reason. */
const EARLIER: Record<string, string> = {
  PAUSED_QUOTA: "quota_exhausted",
  PAUSED_AUTH: "sign_in_needed",
  PAUSED_NETWORK: "offline",
  PAUSED_SLEEP: "computer_slept",
  TIMED_OUT: "agent_timeout",
  INTERRUPTED: "interrupted",
};
/** The request broke before anything was saved: asking the same again is not a second time. */
const NOT_STARTED: Outcome = { kind: "notStarted", status: "STOPPED", tone: "danger", fix: "resume", others: ["askAssistant"], cost: null, message: null };
/** What opens the way, when it is not trying again. */
const REFUSED: Record<string, Pick<Outcome, "fix"> & Partial<Pick<Outcome, "others">>> = {
  AGENT_NOT_CHOSEN: { fix: "settings", others: ["resume"] },
  LESSON_NEEDS_REVIEW: { fix: "openLesson" },
  LESSON_RENUMBERED: { fix: "openLesson" },
  LESSON_REMOVED: { fix: "openLesson" },
};
/** An error nobody foresaw. Resuming often gets past it; if it does not, there must still be a way out. */
const UNFORESEEN: StopSpec = { kind: "needsReview", status: "NEEDS_REVIEW", tone: "danger", others: ["askAssistant", "copyDetails", "rewrite"] };

/** Statuses and causes the tables cover, for tests and the gallery. */
export const ANSWER_STATUSES = Object.keys(ANSWERS);
export const STOP_CODES = Object.keys(STOPS);

function placeOf(stop: NotesStop, toApprove: boolean): Place | null {
  const written = numbersOf(stop.written ?? []);
  // An older engine writes them all in one request, and stops without a place.
  if (!stop.lecture_id || (written.length === 0 && (stop.lectures ?? []).length < 2)) return null;
  return { written, toApprove, at: lessonNumberOf(stop.lecture_id), requests: stop.next === "wait" ? null : (stop.requests ?? null) };
}

function stopped(stop: NotesStop, toApprove = false): Outcome {
  const place = placeOf(stop, toApprove);
  const spec = STOPS[stop.code] ?? UNFORESEEN;
  const { kind, status, tone = "warning", others = [] } = spec;
  const first = (kind === "wordMissing" || kind === "wordUnreadable") && stop.can_restore ? "restoreWord" : spec.fix;
  const next: OutcomeAction | null = stop.next === "wait" ? null : stop.next === "regenerate" ? "rewrite" : "resume";
  const cost = next === null ? null : next === "rewrite" ? "rewrite" : stop.cost === "free" ? "free" : stop.cost === "one_request" || stop.cost === "several_requests" ? "request" : "unsaid";
  return {
    kind,
    status,
    tone,
    fix: first ?? next,
    others: [
      ...(toApprove ? (["openPreview", "decline"] as const) : []),
      ...(first && next ? [next] : []),
      // Kept as it is, the lesson that came out short lets the others go on.
      ...(kind === "partOnly" && place && (stop.lectures ?? []).length > 1 ? (["resume"] as const) : []),
      ...others.filter((action) => action !== next),
    ],
    cost,
    message: stop.message ?? null,
    ...(place ? { place } : {}),
    ...(stop.retry_at ? { retryAt: stop.retry_at } : {}),
  };
}

const sentence = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);

/** Why the notes of a lesson cannot start; `words` are the engine's, in Italian. */
export interface SourceBlock {
  lectureId: string;
  code: string;
  words: string | null;
}

const blockSchema = z.looseObject({ lecture_id: z.string(), code: optionalText, reason: optionalText, message: optionalText });
const blocksSchema = z.looseObject({ lessons_needing_preparation: z.array(blockSchema) });

/** What keeps the notes from starting, in a plan (`code`, `reason`) or in the answer of a run (`reason`, `message`). */
export function blocksOf(answer: unknown): SourceBlock[] {
  const parsed = blocksSchema.safeParse(answer ?? {});
  return (parsed.success ? parsed.data.lessons_needing_preparation : []).flatMap(({ lecture_id: lectureId, code, reason, message }) => {
    const why = code ?? (reason && CODE.test(reason) ? reason : null);
    // The files of the lesson are read when the notes start: nothing to do.
    return why === null || why === "NOT_READ_YET" ? [] : [{ lectureId, code: why, words: sentence(message) ?? (code ? sentence(reason) : null) }];
  });
}

/** Choosing between two texts comes first: transcribing would only add a third. */
export function blocked(blocks: readonly SourceBlock[]): Outcome {
  const two = blocks.filter((block) => block.code === "AMBIGUOUS_TRANSCRIPT");
  const words = (two.length > 0 ? two : blocks).flatMap((block) => block.words ?? []);
  const message = words.length > 0 ? words.join(" ") : null;
  if (two.length > 0) return { kind: "twoTexts", status: "STOPPED", tone: "warning", fix: "openLesson", others: [], cost: null, message };
  return { kind: "needsTranscript", status: "NEEDS_TRANSCRIPT", tone: "warning", fix: "transcribe", others: [], cost: null, message };
}

/** The setup's file stayed out: its lesson has another text, or its notes. */
function textTaken(job: Job): boolean {
  const transcription = job.result?.transcription;
  return typeof transcription === "object" && transcription !== null && (transcription as { code?: unknown }).code === "LESSON_HAS_TRANSCRIPT";
}

type Scope = z.output<typeof notesRunScopeSchema>;

/** What the engine says it did with each lesson: `notes.run`'s own answer, or the one inside `lesson.process`. */
function scopeOf(job: Pick<Job, "result">): Scope | null {
  const parsed = notesRunScopeSchema.safeParse(job.result?.notes ?? job.result);
  return parsed.success ? parsed.data : null;
}

/** The answer of the run that wrote, also when it is a part of `lesson.process`. */
export const runAnswer = (job: Pick<Job, "result">): unknown => job.result?.notes ?? job.result ?? {};

/** Lessons of a run that went on without them: they had no text yet, or two. */
function notReady(job: Pick<Job, "result">): string[] {
  return job.result?.status === "NEEDS_TRANSCRIPT" ? [] : blocksOf(job.result).map((block) => block.lectureId);
}

/** The lessons a run set out to write: not those it left out. */
function attempted(job: Pick<Job, "result" | "lectureIds">): string[] {
  const scope = scopeOf(job);
  // `lectures` has all those of the request that is resumed; `requested_lectures` may be about the last job only.
  const told = [...new Set([...(scope?.requested_lectures ?? []), ...(scope?.lectures ?? [])])].sort((a, b) => (lessonNumberOf(a) ?? 0) - (lessonNumberOf(b) ?? 0));
  const asked = told.length > 0 ? told : (job.lectureIds ?? []);
  const left = [...leftOut(job), ...notReady(job)];
  return asked.filter((id) => !left.includes(id));
}

/** The lessons a finished run has no notes for: the agent stopped before them, or a newer run wrote them. */
function skippedBy(job: Pick<Job, "result" | "stop">): string[] {
  return job.stop ? [] : [...Object.keys(scopeOf(job)?.unwritten ?? {}), ...notReady(job)];
}

/** Written by a run that stopped after them, and waiting for a yes: they can be seen and approved all the same. */
function waitsForYes(job: Pick<Job, "result" | "stop">): boolean {
  if (!job.stop?.written?.length) return false;
  return z.looseObject({ publication: z.looseObject({ status: z.literal("AWAITING_APPROVAL") }) }).safeParse(runAnswer(job)).success;
}

/** The lessons a run is about now: those still missing once it stopped, else those it has written or is writing. */
export function lessonsOf(job: Pick<Job, "result" | "lectureIds" | "stop">): string[] {
  if (job.stop?.lectures?.length) return job.stop.lectures;
  const written = writtenBy(job);
  return written.length > 0 ? written : (job.lectureIds ?? []);
}

/** The lessons the Word has because of this run, or will have. */
export function writtenBy(job: Pick<Job, "result" | "lectureIds" | "stop">): string[] {
  if (job.stop?.lectures?.length) return job.stop.written ?? [];
  const skipped = skippedBy(job);
  return attempted(job).filter((id) => !skipped.includes(id));
}

/** The lessons of a run that still wait for a yes: the student may have said no to some, or asked for them again since. */
export function waitingIn(job: Job, library: Library | null, jobs: readonly Job[]): string[] {
  const declined = declinedIn(library);
  return writtenBy(job).filter((id) => !declined.has(id) && latestNotesJob(jobs, id)?.jobId === job.jobId);
}

/** The outcome of a run after a no to some of its lessons: only the others are left to approve, and to say no to. */
export function stillWaiting(outcome: Outcome, waiting: readonly string[]): Outcome {
  const { place } = outcome;
  const others = waiting.length > 0 ? outcome.others : outcome.others.filter((action) => action !== "decline" && !(place && action === "openPreview"));
  return { ...outcome, others, ...(place?.toApprove ? { place: { ...place, written: numbersOf(waiting), toApprove: waiting.length > 0 } } : {}) };
}

/** The lessons whose notes the student did not want in the Word. */
export function declinedIn(library: Library | null): ReadonlySet<string> {
  return new Set((library?.lessons ?? []).filter((lesson) => lesson.notes_declined && !lesson.hidden).flatMap((lesson) => lectureIdOfLesson(lesson) ?? []));
}

/** The lessons a run left as they were, because the Word has them already. */
export function leftOut(job: Pick<Job, "result">): string[] {
  const scope = scopeOf(job);
  return scope?.reused ? [] : (scope?.already_in_word ?? []);
}

/** What a new writing is asked for. Only the engine knows what a run that stopped had already done: doing it again would be paid again. */
function toWriteAgain(job: Job): string[] {
  if (job.stop?.lectures?.length) return job.stop.lectures;
  const halves = halfWritten(job);
  return halves.length > 0 ? halves : attempted(job);
}

/** The files the engine could not compare with those of the notes, for the student to look at: nothing to worry about, nothing paid. */
export interface NotCompared {
  lectureId: string;
  /** In Italian. */
  words: string | null;
  files: ReadonlyArray<{ name: string; change: string }>;
}

function notComparedIn(scope: Pick<Scope, "not_compared"> | null): NotCompared[] {
  return (scope?.not_compared ?? []).map((row) => ({ lectureId: row.lecture_id, words: row.reason ?? null, files: row.files ?? [] }));
}

export const notComparedBy = (job: Pick<Job, "result">): NotCompared[] => notComparedIn(scopeOf(job));

function halvesIn(scope: Pick<Scope, "incomplete"> | null): Half[] {
  return (scope?.incomplete ?? []).map((row) => ({ lectureId: row.lecture_id, words: sentence(row.reason), kept: row.kept === true }));
}

/** The lessons of a run whose notes stop before the end: a run that stopped there is about that one only. */
export function halfWritten(job: Pick<Job, "result" | "stop">): string[] {
  if (job.stop?.code !== "lesson_incomplete") return halvesIn(scopeOf(job)).map((half) => half.lectureId);
  return job.stop.lecture_id ? [job.stop.lecture_id] : (job.stop.lectures ?? []);
}

/** What the engine says of a lesson the agent never got to (batch.py). */
const NOT_WRITTEN = "lesson_not_written";

/** An answer that ended before the last lessons: the ones it has are in the Word, the others were never written. */
function incomplete(job: Job): Outcome | null {
  const rows = z.looseObject({ warnings: z.array(warningSchema.catch({ message: null, reason: null, lecture_id: null, code: null, names: [] })) }).safeParse(runAnswer(job));
  const left = [...new Set((rows.success ? rows.data.warnings : []).flatMap((row) => (row.code === NOT_WRITTEN && row.lecture_id ? [row.lecture_id] : [])))];
  const missing = numbersOf(left);
  if (missing.length === 0) return null;
  const written = writtenBy(job).filter((id) => !left.includes(id)).length;
  return { kind: "incomplete", status: "COMPLETED_WITH_WARNINGS", tone: "warning", fix: "writeOthers", others: ["openWord", "undo"], cost: null, message: null, short: { written, asked: written + missing.length + notReady(job).length, missing } };
}

/** Outcome of a finished notes job; `null` while it runs. Why it stopped is the engine's to say (`job.stop`). */
export function outcomeOf(job: Job): Outcome | null {
  if (job.state === "running") return null;
  // The student stopped it: that is no error, and nothing waits for them.
  const cancelled = job.state === "cancelled" ? ({ kind: "cancelled", status: "CANCELLED", tone: "warning" } as const) : {};
  if (job.stop) {
    const outcome = stopped(job.stop, waitsForYes(job));
    const short = halvesIn(scopeOf(job)).filter((half) => halfWritten(job).includes(half.lectureId));
    if (outcome.kind === "partOnly" && short.length > 0) return { ...outcome, halves: short };
    return job.stop.code === "interrupted" ? { ...outcome, ...cancelled } : outcome;
  }
  if (textTaken(job)) return { kind: "occupied", status: "STOPPED", tone: "warning", fix: "replaceText", others: ["setup"], cost: null, message: sentence(job.result?.message) };
  if (scopeOf(job)?.reused && (job.result?.status === "COMPLETED" || job.result?.status === "COMPLETED_WITH_WARNINGS")) return { kind: "unchanged", status: "COMPLETED", tone: "success", fix: "openWord", others: ["rewrite"], cost: null, message: null };
  const blocks = blocksOf(job.result);
  // One lesson without a text does not stop the others: then it is one of the things to look at.
  if (blocks.length > 0 && notReady(job).length === 0) return blocked(blocks);
  // `lesson.process` ended before the notes: it is the audio that needs the student.
  const status = job.result?.stage === "TRANSCRIBING" ? "NEEDS_TRANSCRIPT" : (job.result?.status ?? (job.state === "succeeded" ? "COMPLETED" : ""));
  const spec = ANSWERS[status];
  const halves = halvesIn(scopeOf(job));
  if (spec && (spec.kind === "completed" || spec.kind === "warnings")) {
    const short = incomplete(job);
    if (short) return short;
  }
  // The student's own edits, met by another lesson of the run, come first: the list says of the halves too.
  const met = Object.keys(publicationOf(runAnswer(job))).filter((id) => !halves.some((half) => half.kept && half.lectureId === id));
  if (spec && halves.length > 0 && spec.kind !== "awaitingApproval" && met.length === 0) return { kind: "partWritten", status: "INCOMPLETE", tone: "warning", fix: "rewrite", others: ["openWord", ...(halves.every((half) => half.kept) ? [] : (["undo"] as const))], cost: "rewrite", message: null, halves };
  if (spec?.kind === "awaitingApproval" && halves.length > 0) return { others: [], ...spec, status, cost: null, message: null, halves };
  if (spec?.kind === "warnings" && blocks.length > 0) return { ...spec, others: ["openLesson", ...(spec.others ?? [])], status, cost: null, message: null, without: numbersOf(notReady(job)) };
  if (spec) return { others: [], ...spec, status, cost: null, message: null, ...(spec.kind === "needsTranscript" && job.refusal ? { message: job.refusal.message, refused: job.refusal.code } : {}), ...(spec.kind === "conflict" ? { stays: whyItStays(runAnswer(job)) } : {}) };
  const earlier = EARLIER[status];
  if (earlier && job.batchId) return { ...stopped({ code: earlier, next: "resume", message: null }), ...cancelled };
  // Stopped while the audio was heard: nothing was asked of the agent, and no saved work is there to go on with.
  if (job.kind === "lesson" && !job.batchId && !job.result && job.state !== "succeeded" && job.state !== "failed") return { kind: "needsTranscript", status: "NEEDS_TRANSCRIPT", tone: "warning", fix: "transcribe", others: [], cost: null, message: job.refusal?.message ?? null };
  // No reason given. Resuming never pays twice: the engine refuses, and then says why.
  const message = job.refusal?.message ?? sentence(job.result?.message);
  const refused = job.refusal ? { refused: job.refusal.code } : {};
  if (job.state === "failed" && !job.batchId) return { ...NOT_STARTED, message, ...refused, ...(REFUSED[job.refusal?.code ?? ""] ?? {}) };
  return { ...stopped({ code: "", next: "resume", message }), ...refused, ...cancelled };
}

/** Going on asks the agent for something, or may: the student says yes first. */
export const mayCost = (outcome: Outcome): boolean => outcome.cost !== null && outcome.cost !== "free";

/** The update was undone: the notes are saved, and resuming puts them back without asking the agent. */
const UNDONE: Outcome = { kind: "undone", status: "NONE", tone: "warning", fix: "resume", others: [], cost: null, message: null };

/** The run left something to look at. Any other end left the course Word, and the notes in it, as they were. */
export function broughtNotes(outcome: Outcome): boolean {
  return ["completed", "warnings", "incomplete", "partWritten", "awaitingApproval", "partial", "conflict"].includes(outcome.kind);
}

/** The library is read again within seconds of a new Word; until then a job that just ended knows better. */
const LIBRARY_LAG_MS = 15_000;

/** The library may not have been read since this run ended. */
export function justEnded(job: Pick<Job, "finishedAt">, now: Date): boolean {
  const finishedAt = backendDate(job.finishedAt);
  return finishedAt !== null && now.getTime() - finishedAt.getTime() <= LIBRARY_LAG_MS;
}

/** Of several lessons asked for together, this one is done while the run goes on with the others. */
export function doneInRun(job: Job, lesson: LibraryLesson): boolean {
  const written = publishedNotes(lesson);
  const startedAt = backendDate(job.startedAt);
  return job.state === "running" && Boolean(job.chain) && job.chain?.lectureId !== lectureIdOfLesson(lesson) && written?.inWord === true && written.updatedAt !== null && startedAt !== null && written.updatedAt >= startedAt;
}

/** This run put the lesson in the course Word, and the engine says it is not there any more. */
export function wasTakenOut(job: Job, lesson: LibraryLesson, now: Date): boolean {
  const kind = outcomeOf(job)?.kind;
  if (!kind || !["completed", "warnings", "incomplete", "partWritten", "unchanged"].includes(kind) || publishedNotes(lesson)?.inWord !== false) return false;
  return job.settled === true || !justEnded(job, now);
}

const publishedSchema = z.looseObject({ publication: z.looseObject({ status: z.literal("PUBLISHED"), lectures: z.array(z.string()) }) });

/** The last update of this run is not the one the Word has now: the lesson went back to an earlier version, by an undo or from the history. */
export function wasSetBack(job: Job, lesson: LibraryLesson, now: Date): boolean {
  const kind = outcomeOf(job)?.kind;
  const published = publishedSchema.safeParse(runAnswer(job));
  if ((kind !== "completed" && kind !== "warnings") || !published.success || !published.data.publication.lectures.includes(lectureIdOfLesson(lesson) ?? "")) return false;
  const [writtenAt, startedAt] = [publishedNotes(lesson)?.updatedAt, backendDate(job.startedAt)];
  // The record counts in whole seconds.
  return Boolean(writtenAt && startedAt && writtenAt.getTime() < startedAt.getTime() - 1000) && (job.settled === true || !justEnded(job, now));
}

const courseOf = (job: Job): string | null => job.courseCode ?? job.lectureIds?.[0]?.replace(/-L\d+$/, "") ?? null;

/** What the student chose for a run, `lesson.process` too: `notes.run` takes it again as it was. */
function choicesOf(job: Job): Partial<MethodParams<"notes.run">> {
  const asked = runChoicesSchema.safeParse(isNotesJob(job) ? job.request : {});
  return asked.success ? asked.data : {};
}

const numbersOf = (lectureIds: readonly string[]): number[] => jobLessonNumbers({ lectureIds: [...lectureIds] });
const numbersIn = (lectureIds: readonly string[]): string => numbersOf(lectureIds).join(",");

/** What continues a run: its batch, with the very lessons it has. Its own choices are saved with it. */
export function resumeParams(job: Job): MethodParams<"notes.run"> | null {
  const course = courseOf(job);
  const batch = job.stop?.batch_id ?? job.batchId;
  // A run can stop in the saved work of some of its lessons: that is the batch, and those are its lessons.
  const lessons = numbersIn((batch && job.stop?.lectures) || (scopeOf(job)?.lectures ?? job.lectureIds ?? []));
  if (!course || !lessons) return null;
  // Without a batch nothing was saved: the same request again. The engine never pays twice unasked.
  return batch ? { course, lessons, resume: batch } : { ...choicesOf(job), course, lessons };
}

/**
 * The notes of an undone update, back in the Word. A run of several lessons has saved work for each:
 * but for the last one, the engine finds it when they are asked for with the same choices; the plan says that it is free.
 */
export function putBackParams(job: Job, takenOut: readonly string[], jobs: readonly Job[]): MethodParams<"notes.run"> | null {
  const course = courseOf(job);
  const lessons = numbersIn(takenOut);
  if (!course || !lessons) return null;
  // The saved work a job remembers is that of the last lesson it wrote.
  if (job.chain && job.batchId && takenOut.length === 1 && takenOut[0] === job.chain.lectureId) return { course, lessons, resume: job.batchId };
  if (!job.chain) return resumeParams(job);
  return { ...firstChoices(job, jobs), course, lessons };
}

/** Resuming names only the saved work: what the student chose is in the run that first asked for it. */
function firstChoices(job: Job, jobs: readonly Job[]): Partial<MethodParams<"notes.run">> | undefined {
  const seen = new Set<string>();
  for (let at: Job | undefined = job; at && !seen.has(at.jobId); ) {
    const choices = choicesOf(at);
    if (choices.quality !== undefined) return choices;
    seen.add(at.jobId);
    const batches: unknown[] = [at.request?.resume, at.batchId].filter(Boolean);
    at = jobs.find((other) => !seen.has(other.jobId) && (batches.includes(other.batchId) || batches.includes(other.stop?.batch_id)));
  }
  return undefined;
}

/** A new writing of the same lessons, with the choices of the run that first asked for it. The student has agreed. */
export function rewriteParams(job: Job, jobs: readonly Job[]): MethodParams<"notes.run"> | null {
  const course = courseOf(job);
  const lessons = numbersIn(toWriteAgain(job));
  if (!course || !lessons) return null;
  return { ...firstChoices(job, jobs), course, lessons, regenerate: true };
}

/** The lessons an answer never got to, asked for with the same choices. The student has agreed. */
export function othersParams(job: Job, missing: readonly number[], jobs: readonly Job[]): MethodParams<"notes.run"> | null {
  const again = rewriteParams(job, jobs);
  return again && { ...again, lessons: missing.join(","), regenerate: undefined };
}

export type FlowView = { view: "setup" } | { view: "running"; job: Job } | { view: "outcome"; job: Job; outcome: Outcome };

/** Which face the sheet shows for the lesson's latest notes job. */
export function flowView(job: Job | null | undefined, library: Library | null = null, now = new Date()): FlowView {
  if (!job) return { view: "setup" };
  const mine = lessonsOf(job);
  const listed = (library?.lessons ?? []).filter((lesson) => !lesson.hidden);
  // One that the student said no to is out of the Word because of that, not of an undo.
  const lessons = listed.filter((lesson) => !lesson.notes_declined && mine.includes(lectureIdOfLesson(lesson) ?? ""));
  const told = outcomeOf(job);
  const every = (test: (lesson: LibraryLesson) => boolean) => lessons.length > 0 && lessons.every(test);
  // The Word was put back after the run missed it, with the notes in it: there is nothing to go on with.
  const added = (kind: "COMPLETED" | "COMPLETED_WITH_WARNINGS", others: readonly OutcomeAction[] = []): Outcome => ({ others, ...ANSWERS[kind], status: kind, cost: null, message: null }) as Outcome;
  const back = told?.kind === "wordMissing" && every((lesson) => Boolean(publishedNotes(lesson)?.word));
  // The others may have been written since, one at a time.
  const stillShort = (outcome: Outcome): Outcome => {
    const done = listed.flatMap((lesson) => (lesson.course === courseOf(job) && publishedNotes(lesson)?.inWord ? [lesson.number] : []));
    const missing = (outcome.short?.missing ?? []).filter((number) => !done.includes(number));
    if (missing.length === 0 || !outcome.short) return added(warningsOf(runAnswer(job)).length > 0 ? "COMPLETED_WITH_WARNINGS" : "COMPLETED");
    return { ...outcome, short: { ...outcome.short, missing } };
  };
  const those = (test: typeof wasTakenOut) => lessons.filter((lesson) => test(job, lesson, now)).flatMap((lesson) => lectureIdOfLesson(lesson) ?? []);
  const gone = those(wasTakenOut);
  const takenOut = gone.length > 0 ? gone : those(wasSetBack);
  const undone: Outcome = { ...UNDONE, others: gone.length < lessons.length ? ["openWord"] : [], takenOut, ...(gone.length === 0 ? { earlier: true } : {}) };
  const outcome = takenOut.length > 0 ? undone : back ? { ...added("COMPLETED"), others: [] } : told?.short ? stillShort(told) : told;
  return outcome ? { view: "outcome", job, outcome } : { view: "running", job };
}

export interface StageTimeline {
  /** Running stage id, or `"done"` once every stage finished. */
  current: string;
  timings: Record<string, { startedAt: string; finishedAt: string | null }>;
  /** Seconds since the job started (until it finished). */
  totalSeconds: number;
}

/**
 * StageStepper input. Timings come from the job's progress notifications; a stage the app did
 * not see start (the app opened mid-job) shows as done without a time rather than an invented one.
 */
export function stageTimeline(job: Job, history: readonly StageTiming[], now: Date): StageTimeline {
  const stages = stagesOf(job);
  const isStage = (stage: string | null | undefined): stage is NotesStage => stages.some((candidate) => candidate === stage);
  const timings: StageTimeline["timings"] = {};
  for (const timing of history) {
    if (isStage(timing.stage)) timings[timing.stage] = { startedAt: timing.startedAt, finishedAt: timing.finishedAt };
  }
  const end = job.finishedAt ? Date.parse(job.finishedAt) : now.getTime();
  const totalSeconds = Math.max(0, (end - Date.parse(job.startedAt)) / 1000);
  if (job.state === "succeeded" && (job.result?.status === "COMPLETED" || job.result?.status === "COMPLETED_WITH_WARNINGS" || !job.result)) {
    return { current: "done", timings, totalSeconds };
  }
  const current = isStage(job.stage) ? job.stage : (history.filter((timing) => isStage(timing.stage)).at(-1)?.stage ?? stages[0] ?? "CHECKING");
  if (!timings[current] && isStage(current) && job.stageStartedAt) {
    timings[current] = { startedAt: job.stageStartedAt, finishedAt: null };
  }
  return { current, timings, totalSeconds };
}

// ---------------------------------------------------------------------------------------------
// Sources (library and notes.plan)
// ---------------------------------------------------------------------------------------------

export interface SourceRow {
  lectureId: string;
  lessonNumber: number | null;
  transcript: boolean;
  /** File names; `null` while MyNotes has not gathered them: it does when notes start. */
  files: string[] | null;
}

type Plan = MethodResult<"notes.plan">["data"];

export function lessonNumberOf(lectureId: string): number | null {
  const match = /-L(\d{1,3})$/.exec(lectureId);
  return match?.[1] ? Number(match[1]) : null;
}

const baseName = (path: string): string => path.split(/[\\/]/).pop() ?? path;

/** The slides and files gathered for a lesson, without its transcript and audio; `null` before that. */
export function gatheredFiles(plan: Plan | null, library: Library | null, lectureId: string): string[] | null {
  const gathered = plan?.sources?.[lectureId]?.sources;
  if (!gathered) {
    // Not read yet: what a run would find, when the engine looked.
    const row = plan?.lessons_needing_preparation?.find((lesson) => lesson.lecture_id === lectureId);
    return row?.materials ? [...row.materials, ...(row.personal_notes ? [row.personal_notes] : [])].map(baseName) : null;
  }
  // `asr/transcript.json` is the transcript MyNotes wrote for a recording.
  const heard = new Set(["transcript.json", ...[...(library?.transcripts ?? []), ...(library?.recordings ?? [])].map((file) => baseName(file.path))]);
  return Object.keys(gathered).map(baseName).filter((name) => !heard.has(name));
}

/** One row per requested lesson, in the requested order. */
export function sourceChecklist(plan: Plan | null, library: Library | null, lectureIds: readonly string[]): SourceRow[] {
  return lectureIds.map((lectureId) => {
    const lesson = library?.lessons?.find((row) => !row.hidden && lectureIdOfLesson(row) === lectureId);
    const files = gatheredFiles(plan, library, lectureId);
    return {
      lectureId,
      lessonNumber: lessonNumberOf(lectureId),
      // Files are gathered around a transcript: a lesson that has them has one too.
      transcript: plan?.sources?.[lectureId]?.sources !== undefined || (lesson !== undefined && isTranscribed(lesson, recordingsOf(lesson, library))),
      files,
    };
  });
}

/** Lessons whose notes are in the course Word already, whoever wrote them: writing them again is paid again. */
export function alreadyWritten(library: Library | null, lectureIds: readonly string[]): string[] {
  return lectureIds.filter((lectureId) => library?.lessons?.some((lesson) => !lesson.hidden && lectureIdOfLesson(lesson) === lectureId && publishedNotes(lesson)?.inWord));
}

/** The lessons a request names, which can be fewer than those on the sheet; `others` when it names none. */
export function askedLessons(params: MethodParams<"notes.run">, others: readonly string[]): readonly string[] {
  const named = (params.lessons ?? "").split(",").flatMap((number) => lectureIdOf(params.course, Number(number)) ?? []);
  return named.length > 0 ? named : others;
}

/** Changes whenever the texts of these lessons do: what the plan said of them is old then. */
export function sourcesStamp(library: Library | null, lectureIds: readonly string[]): string {
  return JSON.stringify(
    (library?.lessons ?? [])
      .filter((lesson) => !lesson.hidden && lectureIds.includes(lectureIdOfLesson(lesson) ?? ""))
      .map((lesson) => [lesson.transcript_ids, lesson.revision_required, lesson.in_course_word, recordingsOf(lesson, library).map((recording) => recording.transcription_status)]),
  );
}

export interface Rewritten {
  lectureId: string;
  code: string | null;
  words: string | null;
  /** For `renumbered`: the lesson number its notes have in the Word. */
  was: number | null;
  files: ReadonlyArray<{ name: string; change: string }>;
}

export function rewrittenIn(plan: Pick<Plan, "rewritten"> | null): Rewritten[] {
  return (plan?.rewritten ?? []).map((row) => ({ lectureId: row.lecture_id, code: row.code ?? null, words: row.reason ?? null, was: lessonNumberOf(row.was ?? ""), files: row.files ?? [] }));
}

export interface RunScope {
  /** What is left to do, `rewritten` and `ready` included. */
  todo: string[];
  /** In the Word already, and left as they are. */
  done: string[];
  /** In the Word, and written again: `words` say why, in Italian. */
  rewritten: Rewritten[];
  /** Among `done`: the engine could not tell whether a file of theirs changed. */
  notCompared: NotCompared[];
  /** Among `done`: their notes stop before the end of the lesson. */
  halves: Half[];
  /** Their notes are written and paid for: they only have to go in the Word. */
  ready: string[];
  /** Among `ready`: written before their files changed. They go in the Word as they are; `words` say so, in Italian. */
  before: Array<{ lectureId: string; words: string | null; files: string[] }>;
  /** What the agent is asked to write. None: the run is free. */
  paid: string[];
}

/** What a request for these lessons would do, as the plan says; without it, or with an older engine, what the library knows. */
export function runScope(plan: Plan | null, library: Library | null, lectureIds: readonly string[]): RunScope {
  const written = plan?.already_in_word ?? alreadyWritten(library, lectureIds);
  const done = lectureIds.filter((id) => written.includes(id));
  const todo = lectureIds.filter((id) => !done.includes(id));
  const ready = [...new Set((plan?.saved_work ?? []).filter((work) => work.answer_saved !== false).flatMap((work) => work.lectures))];
  return {
    todo,
    done,
    rewritten: rewrittenIn(plan),
    notCompared: notComparedIn(plan),
    halves: halvesIn(plan).filter((half) => done.includes(half.lectureId)),
    ready,
    before: (plan?.saved_work ?? []).flatMap((work) => work.outdated ?? []).map((row) => ({ lectureId: row.lecture_id, words: row.reason ?? null, files: (row.files ?? []).map((file) => file.name) })),
    paid: todo.filter((id) => !ready.includes(id)),
  };
}

/** Why these lessons cannot be written now, as far as the plan can tell; an older engine leaves it to the library. */
export function planBlocks(plan: Plan | null, library: Library | null, lectureIds: readonly string[]): SourceBlock[] {
  if (!plan) return [];
  if (!plan.already_in_word) return missingTranscripts(sourceChecklist(plan, library, lectureIds)).map(({ lectureId }) => ({ lectureId, code: "MISSING_TRANSCRIPT", words: null }));
  // Two texts are chosen on the lesson's page. Until it shows them the run goes: it costs nothing, and brings them there.
  const chosenThere = (lectureId: string) => library?.lessons?.some((lesson) => !lesson.hidden && lectureIdOfLesson(lesson) === lectureId && lesson.revision_required);
  return blocksOf(plan).filter((block) => lectureIds.includes(block.lectureId) && (block.code !== "AMBIGUOUS_TRANSCRIPT" || chosenThere(block.lectureId)));
}

/** Lessons that still need a transcript before notes can start. */
export function missingTranscripts(rows: readonly SourceRow[]): SourceRow[] {
  return rows.filter((row) => !row.transcript);
}

// ---------------------------------------------------------------------------------------------
// Warnings and details
// ---------------------------------------------------------------------------------------------

const warningSchema = z.union([
  z.string().transform((message) => ({ message, reason: null, lecture_id: null, code: null, same_as: null, names: [], why: null })),
  z.looseObject({ message: optionalText, reason: optionalText, lecture_id: optionalText, code: optionalText, same_as: optionalText, names: z.array(z.string()).catch([]), why: optionalText }),
]);
const resultWarningsSchema = z.looseObject({ warnings: z.array(z.unknown()).optional() });

export interface ReviewPoint {
  /** `null` when the engine named the point by its code only: the screen says it in its own words. */
  text: string | null;
  /** The lesson it is about, when the engine says so. */
  lessonNumber: number | null;
  code: string | null;
  /** For `same_lecture`: the other lesson. */
  sameAs?: number;
  /** The files or recordings it is about, and what is wrong with them. */
  names?: readonly string[];
  why?: string;
}

/** What is worth checking in the notes: the engine writes it for the student, in `reason`. */
export function warningsOf(source: unknown): ReviewPoint[] {
  const parsed = resultWarningsSchema.safeParse(source ?? {});
  const points: ReviewPoint[] = [];
  for (const raw of parsed.success ? (parsed.data.warnings ?? []) : []) {
    const warning = warningSchema.safeParse(raw);
    // A lesson that was not written is no point to check in the notes: the outcome says it.
    if (!warning.success || warning.data.code === NOT_WRITTEN) continue;
    const written = [warning.data.message, warning.data.reason].map((value) => value?.trim() ?? "").find((value) => value !== "") ?? "";
    const sameAs = lessonNumberOf(warning.data.same_as ?? "");
    const { names, why } = warning.data;
    const point: ReviewPoint = { text: written === "" || CODE.test(written) ? null : written, lessonNumber: lessonNumberOf(warning.data.lecture_id ?? ""), code: warning.data.code ?? null, ...(sameAs === null ? {} : { sameAs }), ...(names.length > 0 ? { names } : {}), ...(why ? { why } : {}) };
    if (!points.some((other) => other.text === point.text && other.lessonNumber === point.lessonNumber)) points.push(point);
  }
  return points;
}

const deliverySchema = z.looseObject({
  delivery: z.looseObject({ files: z.array(z.looseObject({ kind: z.string(), lecture_id: optionalText, path: z.string() })) }),
});

/** What the plan says elsewhere on the sheet, with a button of its own. */
const SAID_APART: ReadonlySet<string | null> = new Set(["not_ready"]);
/** What to know before the notes start: everything the engine gives a reason for, also with a code this app has never seen. */
export const knowBefore = (plan: unknown): ReviewPoint[] => warningsOf(plan).filter((point) => point.text !== null && !SAID_APART.has(point.code));

/** `not_ours`: nothing proves that MyNotes wrote it. `marks`: where the lesson begins and ends can't be found, as when it was copied twice. */
const STAYS = ["not_ours", "marks"] as const;
export type Stays = (typeof STAYS)[number];

/** Why the course Word kept all these lessons, when it is one reason and not an edit. */
export function whyItStays(result: unknown): Stays | undefined {
  const kept = Object.values(publicationOf(result));
  return kept.length === 0 ? undefined : STAYS.find((code) => kept.every((reasons) => Array.isArray(reasons) && (reasons[0] as { code?: unknown } | undefined)?.code === code));
}

/** The lessons the course Word kept as they were, with the reasons. */
function publicationOf(result: unknown): Record<string, unknown> {
  const parsed = z.looseObject({ publication: z.looseObject({ conflicts: z.record(z.string(), z.unknown()).nullish() }) }).safeParse(result ?? {});
  return (parsed.success && parsed.data.publication.conflicts) || {};
}

export interface LessonWord {
  lessonNumber: number;
  path: string;
}

/** The Word of each lesson the course notes did not take, because of the student's own edits. */
export function lessonWords(result: unknown): LessonWord[] {
  const parsed = deliverySchema.safeParse(result ?? {});
  if (!parsed.success) return [];
  const kept = Object.keys(publicationOf(result));
  return parsed.data.delivery.files.flatMap((file) => {
    const lessonNumber = lessonNumberOf(file.lecture_id ?? "");
    if (file.kind !== "standalone" || lessonNumber === null) return [];
    return kept.length === 0 || kept.includes(file.lecture_id ?? "") ? [{ lessonNumber, path: file.path }] : [];
  });
}

/** "Copy details": codes and ids, which never appear in the UI itself (UX-SPEC §5). */
export function jobDetails(job: Job): string {
  const lines = [
    `job: ${job.jobId}`,
    `state: ${job.state}`,
    job.result?.status ? `status: ${job.result.status}` : null,
    job.batchId ? `batch: ${job.batchId}` : null,
    job.exitCode !== null && job.exitCode !== undefined ? `exit code: ${job.exitCode}` : null,
    job.stage ? `stage: ${job.stage}` : null,
    job.courseCode ? `course: ${job.courseCode}` : null,
    job.lectureIds?.length ? `lessons: ${job.lectureIds.join(", ")}` : null,
    `started: ${job.startedAt}`,
    job.finishedAt ? `finished: ${job.finishedAt}` : null,
  ];
  return lines.filter((line): line is string => line !== null).join("\n");
}

/** Lesson numbers of a notes job, sorted, for "Lesson 7" / "Lessons 5–7". */
export function jobLessonNumbers(job: Pick<Job, "lectureIds">): number[] {
  return (job.lectureIds ?? [])
    .map(lessonNumberOf)
    .filter((n): n is number => n !== null)
    .sort((a, b) => a - b);
}

/** It writes notes: `notes.run`, or `lesson.process` once it has heard the audio. */
export function isNotesJob(job: Pick<Job, "kind">): boolean {
  return job.kind === "notes" || job.kind === "lesson";
}

/** The run has something to say of this lesson: one that stopped speaks only for the lessons that are missing, or wait for a yes. */
export function speaksFor(job: Job, lectureId: string): boolean {
  if (!isNotesJob(job) || !(job.lectureIds ?? []).includes(lectureId) || skippedBy(job).includes(lectureId)) return false;
  return !job.stop?.lectures?.length || job.stop.lectures.includes(lectureId) || (waitsForYes(job) && job.stop.written?.includes(lectureId) === true);
}

/** Latest notes job that covers one lesson (jobs are newest first). */
export function latestNotesJob(jobs: readonly Job[], lectureId: string): Job | null {
  return jobs.find((job) => speaksFor(job, lectureId)) ?? null;
}

const QUALITIES = ["standard", "approfondito", "revisione"] as const;
const runChoicesSchema = z.object({
  quality: z.enum(QUALITIES).optional(),
  instructions: z.string().optional(),
  imageLimit: z.number().optional(),
  speakerFocus: z.enum(["lecture", "professor"]).optional(),
  contextLessons: z.string().optional(),
});

/** The parameters `notes.run` gets from the sheet's options. */
export interface GenerateOptions {
  quality: (typeof QUALITIES)[number];
  instructions: string;
  /** `null`: keep the course's saved image limit. */
  imageLimit: number | null;
  focusLecturer: boolean;
  contextLessons: string;
}

export const DEFAULT_OPTIONS: GenerateOptions = { quality: "standard", instructions: "", imageLimit: null, focusLecturer: false, contextLessons: "" };

/** Lesson numbers typed by a student ("4, 5" or "2-4") → the CLI's `--context-lessons` value. */
export function normalizeLessonList(text: string): string | null {
  const parts = text
    .split(/[\s,;]+/)
    .map((part) => part.trim().replace(/[–—]/g, "-"))
    .filter(Boolean);
  if (parts.length === 0) return null;
  if (!parts.every((part) => /^\d{1,3}(-\d{1,3})?$/.test(part))) return null;
  return parts.join(",");
}

/** Another text for a lesson that has its own, after a yes: the same file as before, which now takes its place. */
export function replaceTextParams(job: Job): MethodParams<"lesson.process"> | null {
  const asked = z.object({ lectureId: z.string(), audio: z.string().optional(), transcript: z.string().optional() }).safeParse(job.request);
  return asked.success ? { ...asked.data, regenerate: true } : null;
}

/** The same choices for a lesson taken from its audio. */
export function processParams(lectureId: string, options: GenerateOptions): MethodParams<"lesson.process"> {
  const { course: _course, lessons: _lessons, ...choices } = runParams("", [], options);
  return { lectureId, ...choices };
}

export function runParams(course: string, lessonNumbers: readonly number[], options: GenerateOptions) {
  const context = normalizeLessonList(options.contextLessons);
  return {
    course,
    lessons: lessonNumbers.join(","),
    quality: options.quality,
    ...(options.instructions.trim() ? { instructions: options.instructions.trim() } : {}),
    ...(options.imageLimit !== null ? { imageLimit: options.imageLimit } : {}),
    ...(options.focusLecturer ? { speakerFocus: "professor" as const } : {}),
    ...(context ? { contextLessons: context } : {}),
  };
}
