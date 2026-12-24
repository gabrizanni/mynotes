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
import { backendDate, isTranscribed, lectureIdOfLesson, publishedNotes, recordingsOf } from "../../../rpc/lessons";
import type { StageTiming } from "../../../state/slices/jobs";

export const NOTES_STAGES = ["CHECKING", "GENERATING", "BUILDING_WORD", "UPDATING_WORD"] as const;
export type NotesStage = (typeof NOTES_STAGES)[number];
/** The stepper's last row; it has no timing of its own. */
export const DONE_STAGE = "DONE";

export type OutcomeKind =
  // The run ended with an answer.
  | "completed"
  | "warnings"
  | "undone"
  | "needsTranscript"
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
  | "agentError"
  | "cancelled"
  | "interrupted"
  | "noAnswer"
  | "noLesson"
  | "filesChanged"
  | "wordFailed"
  | "wordMissing"
  | "diskFull"
  | "running"
  | "notStarted"
  | "needsReview";

/** `resume` finishes the same writing. `rewrite` is a new one: it is paid again, so it always asks first. */
export type OutcomeAction = "openWord" | "viewWarnings" | "undo" | "transcribe" | "resume" | "rewrite" | "signIn" | "settings" | "openPreview" | "approve" | "askAssistant" | "copyDetails";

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
}

type OutcomeSpec = Pick<Outcome, "kind" | "tone" | "fix"> & { others?: readonly OutcomeAction[] };

/** The runs that ended with an answer, by its status. */
const ANSWERS: Record<string, OutcomeSpec> = {
  COMPLETED: { kind: "completed", tone: "success", fix: "openWord", others: ["undo"] },
  COMPLETED_WITH_WARNINGS: { kind: "warnings", tone: "warning", fix: "viewWarnings", others: ["openWord"] },
  NEEDS_TRANSCRIPT: { kind: "needsTranscript", tone: "warning", fix: "transcribe" },
  AWAITING_APPROVAL: { kind: "awaitingApproval", tone: "warning", fix: "openPreview" },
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
  agent_error: { kind: "agentError", status: "STOPPED" },
  interrupted: { kind: "interrupted", status: "STOPPED" },
  no_answer: { kind: "noAnswer", status: "STOPPED" },
  no_lesson_in_answer: { kind: "noLesson", status: "STOPPED" },
  files_changed: { kind: "filesChanged", status: "STOPPED" },
  word_failed: { kind: "wordFailed", status: "STOPPED" },
  course_word_missing: { kind: "wordMissing", status: "COURSE_WORD_MISSING" },
  disk_full: { kind: "diskFull", status: "STOPPED" },
  already_running: { kind: "running", status: "GENERATING" },
};
/** The request broke before anything was saved: asking the same again is not a second time. */
const NOT_STARTED: Outcome = { kind: "notStarted", status: "STOPPED", tone: "danger", fix: "resume", others: ["askAssistant"], cost: null, message: null };
/** An error nobody foresaw. Resuming often gets past it; if it does not, there must still be a way out. */
const UNFORESEEN: StopSpec = { kind: "needsReview", status: "NEEDS_REVIEW", tone: "danger", others: ["askAssistant", "copyDetails", "rewrite"] };

/** Statuses and causes the tables cover, for tests and the gallery. */
export const ANSWER_STATUSES = Object.keys(ANSWERS);
export const STOP_CODES = Object.keys(STOPS);

function stopped(stop: NotesStop): Outcome {
  const { kind, status, tone = "warning", fix: first, others = [] } = STOPS[stop.code] ?? UNFORESEEN;
  const next: OutcomeAction | null = stop.next === "wait" ? null : stop.next === "regenerate" ? "rewrite" : "resume";
  const cost = next === null ? null : next === "rewrite" ? "rewrite" : stop.cost === "free" ? "free" : stop.cost === "one_request" ? "request" : "unsaid";
  return {
    kind,
    status,
    tone,
    fix: first ?? next,
    others: [...(first && next ? [next] : []), ...others.filter((action) => action !== next)],
    cost,
    message: stop.message ?? null,
  };
}

/** Outcome of a finished notes job; `null` while it runs. Why it stopped is the engine's to say (`job.stop`). */
export function outcomeOf(job: Job): Outcome | null {
  if (job.state === "running") return null;
  // The student stopped it: that is no error, and nothing waits for them.
  const cancelled = job.state === "cancelled" ? ({ kind: "cancelled", status: "CANCELLED", tone: "warning" } as const) : {};
  if (job.stop) return job.stop.code === "interrupted" ? { ...stopped(job.stop), ...cancelled } : stopped(job.stop);
  // `lesson.process` ended before the notes: it is the audio that needs the student.
  const status = job.result?.stage === "TRANSCRIBING" ? "NEEDS_TRANSCRIPT" : (job.result?.status ?? (job.state === "succeeded" ? "COMPLETED" : ""));
  const spec = ANSWERS[status];
  if (spec) return { others: [], ...spec, status, cost: null, message: null };
  // No reason given. Resuming never pays twice: the engine refuses, and then says why.
  return job.state === "failed" && !job.batchId ? NOT_STARTED : { ...stopped({ code: "", next: "resume" }), ...cancelled };
}

/** Going on asks the agent for something, or may: the student says yes first. */
export const mayCost = (outcome: Outcome): boolean => outcome.cost !== null && outcome.cost !== "free";

/** The update was undone: the notes are saved, and resuming puts them back without asking the agent. */
const UNDONE: Outcome = { kind: "undone", status: "NONE", tone: "warning", fix: "resume", others: [], cost: null, message: null };

/** The run left something to look at. Any other end left the course Word, and the notes in it, as they were. */
export function broughtNotes(outcome: Outcome): boolean {
  return ["completed", "warnings", "awaitingApproval", "partial", "conflict"].includes(outcome.kind);
}

/** The library is read again within seconds of a new Word; until then a job that just ended knows better. */
const LIBRARY_LAG_MS = 15_000;

/** This run put the lesson in the course Word, and the engine says it is not there any more. */
export function wasTakenOut(job: Job, lesson: LibraryLesson, now: Date): boolean {
  const kind = outcomeOf(job)?.kind;
  if ((kind !== "completed" && kind !== "warnings") || publishedNotes(lesson)?.inWord !== false) return false;
  const finishedAt = backendDate(job.finishedAt);
  return job.settled === true || finishedAt === null || now.getTime() - finishedAt.getTime() > LIBRARY_LAG_MS;
}

const courseOf = (job: Job): string | null => job.courseCode ?? job.lectureIds?.[0]?.replace(/-L\d+$/, "") ?? null;

/** What the student chose for a run: `notes.run` takes it again as it was. */
function choicesOf(job: Job): Partial<MethodParams<"notes.run">> {
  const asked = runChoicesSchema.safeParse(job.kind === "notes" ? job.request : {});
  return asked.success ? asked.data : {};
}

/** What continues a run: its batch, with the very lessons it had. Its own choices are saved with it. */
export function resumeParams(job: Job): MethodParams<"notes.run"> | null {
  const course = courseOf(job);
  const lessons = jobLessonNumbers(job).join(",");
  if (!course || !lessons) return null;
  // Without a batch nothing was saved: the same request again. The engine never pays twice unasked.
  return job.batchId ? { course, lessons, resume: job.batchId } : { ...choicesOf(job), course, lessons };
}

/** A new writing of the same lessons, with the choices of the run that first asked for it. The student has agreed. */
export function rewriteParams(job: Job, jobs: readonly Job[]): MethodParams<"notes.run"> | null {
  const course = courseOf(job);
  const lessons = jobLessonNumbers(job).join(",");
  if (!course || !lessons) return null;
  const first = [job, ...jobs.filter((other) => job.batchId && other.batchId === job.batchId)].map(choicesOf).find((choices) => choices.quality !== undefined);
  return { ...first, course, lessons, regenerate: true };
}

export type FlowView = { view: "setup" } | { view: "running"; job: Job } | { view: "outcome"; job: Job; outcome: Outcome };

/** Which face the sheet shows for the lesson's latest notes job. */
export function flowView(job: Job | null | undefined, library: Library | null = null, now = new Date()): FlowView {
  if (!job) return { view: "setup" };
  const lessons = (library?.lessons ?? []).filter((lesson) => !lesson.hidden && (job.lectureIds ?? []).includes(lectureIdOfLesson(lesson) ?? ""));
  const outcome = lessons.length > 0 && lessons.every((lesson) => wasTakenOut(job, lesson, now)) ? UNDONE : outcomeOf(job);
  return outcome ? { view: "outcome", job, outcome } : { view: "running", job };
}

export interface StageTimeline {
  /** Running stage id, or `"done"` once every stage finished. */
  current: string;
  timings: Record<string, { startedAt: string; finishedAt: string | null }>;
  /** Seconds since the job started (until it finished). */
  totalSeconds: number;
}

function isNotesStage(stage: string | null | undefined): stage is NotesStage {
  return NOTES_STAGES.some((candidate) => candidate === stage);
}

/**
 * StageStepper input. Timings come from the job's progress notifications; a stage the app did
 * not see start (the app opened mid-job) shows as done without a time rather than an invented one.
 */
export function stageTimeline(job: Job, history: readonly StageTiming[], now: Date): StageTimeline {
  const timings: StageTimeline["timings"] = {};
  for (const timing of history) {
    if (isNotesStage(timing.stage)) timings[timing.stage] = { startedAt: timing.startedAt, finishedAt: timing.finishedAt };
  }
  const end = job.finishedAt ? Date.parse(job.finishedAt) : now.getTime();
  const totalSeconds = Math.max(0, (end - Date.parse(job.startedAt)) / 1000);
  if (job.state === "succeeded" && (job.result?.status === "COMPLETED" || job.result?.status === "COMPLETED_WITH_WARNINGS" || !job.result)) {
    return { current: "done", timings, totalSeconds };
  }
  const current = isNotesStage(job.stage) ? job.stage : (history.filter((timing) => isNotesStage(timing.stage)).at(-1)?.stage ?? NOTES_STAGES[0]);
  if (!timings[current] && isNotesStage(current) && job.stageStartedAt) {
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
  if (!gathered) return null;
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
      transcript: files !== null || (lesson !== undefined && isTranscribed(lesson, recordingsOf(lesson, library))),
      files,
    };
  });
}

/** Lessons whose notes are in the course Word already, whoever wrote them: writing them again is paid again. */
export function alreadyWritten(library: Library | null, lectureIds: readonly string[]): string[] {
  return lectureIds.filter((lectureId) => library?.lessons?.some((lesson) => !lesson.hidden && lectureIdOfLesson(lesson) === lectureId && publishedNotes(lesson)?.inWord));
}

/** Lessons that still need a transcript before notes can start. */
export function missingTranscripts(rows: readonly SourceRow[]): SourceRow[] {
  return rows.filter((row) => !row.transcript);
}

// ---------------------------------------------------------------------------------------------
// Warnings and details
// ---------------------------------------------------------------------------------------------

const optionalText = z.string().nullish().catch(null);
const warningSchema = z.union([
  z.string().transform((message) => ({ message, reason: null, lecture_id: null })),
  z.looseObject({ message: optionalText, reason: optionalText, lecture_id: optionalText }),
]);
const resultWarningsSchema = z.looseObject({ warnings: z.array(z.unknown()).optional() });
/** A row nobody described carries its code: codes never appear in the UI (UX-SPEC §5). */
const CODE = /^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+$/;

export interface ReviewPoint {
  /** `null` when the engine named the point by its code only: the screen says it in its own words. */
  text: string | null;
  /** The lesson it is about, when the engine says so. */
  lessonNumber: number | null;
}

/** What is worth checking in the notes: the engine writes it for the student, in `reason`. */
export function warningsOf(source: unknown): ReviewPoint[] {
  const parsed = resultWarningsSchema.safeParse(source ?? {});
  const points: ReviewPoint[] = [];
  for (const raw of parsed.success ? (parsed.data.warnings ?? []) : []) {
    const warning = warningSchema.safeParse(raw);
    if (!warning.success) continue;
    const written = [warning.data.message, warning.data.reason].map((value) => value?.trim() ?? "").find((value) => value !== "") ?? "";
    const point = { text: written === "" || CODE.test(written) ? null : written, lessonNumber: lessonNumberOf(warning.data.lecture_id ?? "") };
    if (!points.some((other) => other.text === point.text && other.lessonNumber === point.lessonNumber)) points.push(point);
  }
  return points;
}

const deliverySchema = z.looseObject({
  delivery: z.looseObject({ files: z.array(z.looseObject({ kind: z.string(), lecture_id: optionalText, path: z.string() })) }),
  publication: z.looseObject({ conflicts: z.record(z.string(), z.unknown()).nullish().catch(null) }).nullish().catch(null),
});

export interface LessonWord {
  lessonNumber: number;
  path: string;
}

/** The Word of each lesson the course notes did not take, because of the student's own edits. */
export function lessonWords(result: unknown): LessonWord[] {
  const parsed = deliverySchema.safeParse(result ?? {});
  if (!parsed.success) return [];
  const kept = Object.keys(parsed.data.publication?.conflicts ?? {});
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

/** Latest notes job that covers one lesson (jobs are newest first). */
export function latestNotesJob(jobs: readonly Job[], lectureId: string): Job | null {
  return jobs.find((job) => isNotesJob(job) && (job.lectureIds ?? []).includes(lectureId)) ?? null;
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
