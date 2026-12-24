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

import type { Job, Library, MethodResult } from "../../../rpc";
import { isTranscribed, lectureIdOfLesson, recordingsOf } from "../../../rpc/lessons";
import type { StageTiming } from "../../../state/slices/jobs";

export const NOTES_STAGES = ["CHECKING", "GENERATING", "BUILDING_WORD", "UPDATING_WORD"] as const;
export type NotesStage = (typeof NOTES_STAGES)[number];
/** The stepper's last row; it has no timing of its own. */
export const DONE_STAGE = "DONE";

export type OutcomeKind =
  | "completed"
  | "warnings"
  | "needsTranscript"
  | "pausedQuota"
  | "pausedAuth"
  | "pausedNetwork"
  | "pausedSleep"
  | "awaitingApproval"
  | "partial"
  | "conflict"
  | "wordMissing"
  | "needsReview"
  | "cancelled";

/** The one fix button of an outcome. */
export type OutcomeFix = "openWord" | "viewWarnings" | "transcribe" | "resume" | "signIn" | "openPreview" | "askAssistant";

/** At most one quieter action next to the fix. */
export type OutcomeSecondary = "approve" | "copyDetails" | "openWord" | "resume" | "undo" | null;

export interface Outcome {
  kind: OutcomeKind;
  /** Raw status for the StatusChip (`notes` table); never shown as text. */
  status: string;
  tone: "success" | "warning" | "danger";
  fix: OutcomeFix;
  secondary: OutcomeSecondary;
  /** Progress is kept and `--resume BATCH` finishes the same notes job. */
  resumable: boolean;
  /**
   * "Try again": a new generation (`regenerate`) that keeps earlier attempts. After a failed paid
   * writing attempt, a plain rerun or a resume is refused by the server; this is the way out.
   */
  retry: boolean;
}

type OutcomeSpec = Omit<Outcome, "status" | "resumable" | "retry"> & { resumable?: boolean; retry?: boolean };

const OUTCOMES: Record<string, OutcomeSpec> = {
  COMPLETED: { kind: "completed", tone: "success", fix: "openWord", secondary: "undo" },
  COMPLETED_WITH_WARNINGS: { kind: "warnings", tone: "warning", fix: "viewWarnings", secondary: null },
  NEEDS_TRANSCRIPT: { kind: "needsTranscript", tone: "warning", fix: "transcribe", secondary: null },
  PAUSED_QUOTA: { kind: "pausedQuota", tone: "warning", fix: "resume", secondary: null, resumable: true },
  PAUSED_AUTH: { kind: "pausedAuth", tone: "warning", fix: "signIn", secondary: "resume", resumable: true },
  PAUSED_NETWORK: { kind: "pausedNetwork", tone: "warning", fix: "resume", secondary: null, resumable: true, retry: true },
  PAUSED_SLEEP: { kind: "pausedSleep", tone: "warning", fix: "resume", secondary: null, resumable: true, retry: true },
  AWAITING_APPROVAL: { kind: "awaitingApproval", tone: "warning", fix: "openPreview", secondary: "approve" },
  // Some lessons met the student's own edits, which stay: their new notes are in a Word of their own (`lessonWords`).
  PARTIALLY_PUBLISHED: { kind: "partial", tone: "warning", fix: "askAssistant", secondary: "openWord" },
  PERSONAL_CONTENT_CONFLICT: { kind: "conflict", tone: "warning", fix: "askAssistant", secondary: null },
  // The course Word was moved or deleted: once it is back, resuming adds the lessons without writing them again.
  COURSE_WORD_MISSING: { kind: "wordMissing", tone: "warning", fix: "resume", secondary: null, resumable: true },
  NEEDS_REVIEW: { kind: "needsReview", tone: "danger", fix: "askAssistant", secondary: "copyDetails", retry: true },
  STOPPED: { kind: "needsReview", tone: "danger", fix: "askAssistant", secondary: "copyDetails", retry: true },
};

/** Statuses the outcome table covers, for tests and the gallery. */
export const OUTCOME_STATUSES = Object.keys(OUTCOMES);

function spec(status: string, resumable: boolean): Outcome {
  const found = OUTCOMES[status] ?? OUTCOMES.NEEDS_REVIEW;
  if (!found) throw new Error("outcome table is empty");
  const known = OUTCOMES[status] !== undefined;
  return { ...found, status: known ? status : "NEEDS_REVIEW", resumable: (found.resumable ?? false) && resumable, retry: found.retry ?? false };
}

/**
 * Outcome of a finished notes job; `null` while it runs. A job the student stopped keeps its
 * progress ("cancelled" → Resume); unknown statuses fall back to "needs a closer look".
 */
export function outcomeOf(job: Job): Outcome | null {
  if (job.state === "running") return null;
  const hasBatch = Boolean(job.batchId);
  const status = job.result?.status;
  if (job.state === "cancelled" && (!status || status === "STOPPED")) {
    return { kind: "cancelled", status: "CANCELLED", tone: "warning", fix: "resume", secondary: null, resumable: hasBatch, retry: false };
  }
  if (status) return spec(status, hasBatch);
  if (job.state === "succeeded") return spec("COMPLETED", hasBatch);
  return spec("NEEDS_REVIEW", hasBatch);
}

export type FlowView = { view: "setup" } | { view: "running"; job: Job } | { view: "outcome"; job: Job; outcome: Outcome };

/** Which face the sheet shows for the lesson's latest notes job. */
export function flowView(job: Job | null | undefined): FlowView {
  if (!job) return { view: "setup" };
  const outcome = outcomeOf(job);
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

/** The parameters `notes.run` gets from the sheet's options. */
export interface GenerateOptions {
  quality: "standard" | "approfondito" | "revisione";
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
