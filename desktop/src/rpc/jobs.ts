/**
 * Jobs at the wire boundary. The server sends job records (`id`, `method`, `params`, upper-case
 * `state`, epoch-second times, `result: {exitCode, data}`, docs/SERVE.md "Jobs"); features read
 * the app's `Job` (`kind`, lower-case `state`, ISO times, course and lessons, `result.status`).
 * Everything that turns one into the other lives here.
 */
import type { RpcClient } from "./client";
import { refusalCode, RpcCode, RpcError } from "./errors";
import { requireDone } from "./outcome";
import { jobResults, notesStopSchema, type Job, type JobMethod, type JobRecord, type JobResult, type MethodParams, type NotesStop, type NotificationParams, type QueueJob } from "./schema";

export type JobFinished = NotificationParams<"job.finished">;
export type JobStarted = NotificationParams<"job.started">;

const KIND_BY_METHOD: Readonly<Record<string, string>> = {
  "notes.run": "notes",
  "lesson.process": "lesson",
  "transcription.run": "transcription",
  "provider.login": "login",
  "setup.run": "setup",
  "speech.installModel": "speech-model",
  "word.installRenderer": "office",
  "update.download": "app-update",
  // Not a notes run: publishing approves one that already ran.
  "notes.publish": "publish",
};

/** How long `runJob` waits by default; LibreOffice renders take longer. */
const JOB_TIMEOUT_MS: Readonly<Record<JobMethod, number>> = {
  "capture.connect": 120_000,
  "capture.sync": 120_000,
  "capture.enable": 60_000,
  "capture.disable": 60_000,
  // It may build the Word of a whole course.
  "course.restoreWord": 600_000,
  // A whole recording comes down from the cloud.
  "library.download": 1_800_000,
  "models.refresh": 60_000,
  "notes.publish": 300_000,
  // The installer, on a slow connection.
  "update.download": 3_600_000,
};

const STATE_BY_SERVER: Readonly<Record<string, string>> = {
  RUNNING: "running",
  COMPLETED: "succeeded",
  FAILED: "failed",
  CANCELLED: "cancelled",
  INTERRUPTED: "interrupted",
};

type Bag = Readonly<Record<string, unknown>>;

function isBag(value: unknown): value is Bag {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

export function jobKind(method: string): string {
  return KIND_BY_METHOD[method] ?? method.split(".")[0] ?? method;
}

export function jobState(state: string): string {
  return STATE_BY_SERVER[state] ?? state.toLowerCase();
}

/** Epoch seconds (the server) or an ISO string (progress lines) → ISO; null when absent. */
export function isoTime(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value * 1000).toISOString();
  if (typeof value === "string" && !Number.isNaN(Date.parse(value))) return new Date(Date.parse(value)).toISOString();
  return null;
}

/** Since when the queue has been hearing this one. Before the worker reports its own start, the RUNNING transition is the queue's timestamp. */
export function heardSince(job: QueueJob): string | null {
  return isoTime(job.started_at) ?? (job.status === "RUNNING" && (job.elapsed_seconds ?? null) === null ? isoTime(job.updated) : null);
}

const lectureList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);

/** Lessons a job covers: `lectureId`, or `course` + `lessons: "6,7"` (notes.run). */
function lectureIdsOf(params: Bag): string[] {
  const single = text(params.lectureId);
  if (single) return [single];
  const course = text(params.course);
  const lessons = text(params.lessons);
  if (!course || !lessons) return [];
  return lessons
    .split(",")
    .map((part) => part.trim())
    .filter((part) => /^\d+$/.test(part))
    .map((number) => `${course}-L${number.padStart(2, "0")}`);
}

/** The command's own answer (`result.data`) when it carries a `status`: what outcomes read. */
export function jobOutcome(result: unknown): { status: string; [key: string]: unknown } | null {
  if (!isBag(result) || !isBag(result.data)) return null;
  const status = text(result.data.status);
  return status ? { ...result.data, status } : null;
}

/** What the notes run answered: the whole result of `notes.run`, the `notes` part of `lesson.process`. */
function runData(result: unknown): Bag | null {
  if (!isBag(result) || !isBag(result.data)) return null;
  return isBag(result.data.notes) ? result.data.notes : result.data;
}

/** One candidate holds the new pages of every lesson of the run: it is published once, for all. */
function candidateOf(params: Bag, result: unknown): string | null {
  const data = runData(result);
  return text(params.candidate) ?? text(data?.candidate) ?? (isBag(data?.publication) ? text(data.publication.candidate) : null);
}

/** The course Word that has the notes of the run, once they are really in it. */
function wordOf(result: unknown): string | null {
  const publication = runData(result)?.publication;
  return isBag(publication) && (publication.status === "PUBLISHED" || publication.status === "SKIPPED") ? text(publication.output) : null;
}

/** What each answer of `notes.publish` makes of the run that was waiting for it. */
const RUN_AFTER_PUBLISH: Readonly<Record<string, string>> = {
  PUBLISHED: "COMPLETED",
  SKIPPED: "COMPLETED",
  PERSONAL_CONTENT_CONFLICT: "PERSONAL_CONTENT_CONFLICT",
  PARTIALLY_PUBLISHED: "PARTIALLY_PUBLISHED",
};

/**
 * The server's record of a run says AWAITING_APPROVAL for good: that the student approved it is
 * told by a finished `notes.publish` of the same candidate, whichever app or session started it.
 */
export function settleApprovals(byId: Readonly<Record<string, Job>>): Readonly<Record<string, Job>> {
  const jobs = Object.values(byId);
  const settled = jobs.flatMap((run): Job[] => {
    if (!run.candidate || !run.result) return [];
    // A run that stopped halfway has a candidate too, with the lessons it had written.
    const halfway = run.stop && isBag(run.result.publication) && run.result.publication.status === "AWAITING_APPROVAL" ? run.result.publication : null;
    if (run.result.status !== "AWAITING_APPROVAL" && !halfway) return [];
    const answers = jobs.filter((job) => job.kind === "publish" && job.candidate === run.candidate && job.state === "succeeded");
    const answer = answers.find((job) => RUN_AFTER_PUBLISH[job.result?.status ?? ""] !== undefined)?.result;
    const status = answer ? RUN_AFTER_PUBLISH[answer.status] : undefined;
    if (!answer || !status) return [];
    if (halfway) return [{ ...run, result: { ...run.result, publication: { ...halfway, status: answer.status } } }];
    // Which lessons met the student's own edits: known only now.
    const publication = isBag(answer.conflicts) ? { publication: { ...(isBag(run.result.publication) ? run.result.publication : {}), conflicts: answer.conflicts } } : {};
    // As the engine ends a run that needs no approval (notes_run.py).
    const warned = status === "COMPLETED" && Array.isArray(run.result.warnings) && run.result.warnings.length > 0;
    return [{ ...run, result: { ...run.result, ...publication, status: warned ? "COMPLETED_WITH_WARNINGS" : status } }];
  });
  return settled.length === 0 ? byId : { ...byId, ...Object.fromEntries(settled.map((run) => [run.jobId, run])) };
}

/** Why a notes run stopped: the engine says it, for every one that did (docs/SERVE.md). Nothing here is worked out. */
function notesStop(record: { stop?: unknown; result?: unknown }): NotesStop | null {
  const said = notesStopSchema.safeParse(record.stop ?? runData(record.result)?.stop);
  return said.success ? said.data : null;
}

/** Why a command did nothing: its error, or an answer that says it failed (`lesson.process` nests the one of the audio). */
function refusalIn(record: { error?: unknown; result?: unknown }): Job["refusal"] {
  const data = isBag(record.result) && isBag(record.result.data) ? record.result.data : null;
  const told = refusalCode(record.error) !== null ? record.error : data?.status === "FAILED" || data?.status === "BUSY" ? (isBag(data.transcription) ? data.transcription : data) : null;
  const code = refusalCode(told) ?? (isBag(told) ? (text(told.code) ?? (told.status === "BUSY" ? "BUSY" : null)) : null);
  const message = isBag(told) ? text(told.message) : null;
  return code && message ? { code, message } : null;
}

function batchIdOf(params: Bag, record: { lastProgress?: unknown; result?: unknown; resumeHint?: unknown; stop?: unknown }): string | null {
  const progress = isBag(record.lastProgress) ? text(record.lastProgress.batch_id) : null;
  const data = text(runData(record.result)?.batch_id) ?? (isBag(record.stop) ? text(record.stop.batch_id) : null);
  const hint = isBag(record.resumeHint) && isBag(record.resumeHint.params) ? text(record.resumeHint.params.resume) : null;
  return progress ?? data ?? hint ?? text(params.resume);
}

/** Which of the lessons asked for together a progress line is about; null when there is only one. */
export function chainOf(progress: unknown): Job["chain"] {
  if (!isBag(progress)) return null;
  const lectureId = text(progress.lecture_id);
  const { position, total } = progress;
  return lectureId && typeof position === "number" && typeof total === "number" && total > 1 ? { lectureId, position, total } : null;
}

/** How much of a download is here (downloads.py). */
export function progressOf(event: unknown): Job["progress"] {
  if (!isBag(event)) return null;
  const { done, total } = event;
  return typeof done === "number" && typeof total === "number" && total > 0 ? { done: Math.min(done, total), total } : null;
}

/** A server job record as the app's Job. */
export function toJob(record: JobRecord): Job {
  const params: Bag = isBag(record.params) ? record.params : {};
  const kind = jobKind(record.method);
  const batch = batchIdOf(params, record);
  const asked = lectureIdsOf(params);
  // Resumed by its batch alone, from the terminal: only the answer names the lessons.
  const lectureIds = asked.length > 0 ? asked : lectureList(runData(record.result)?.lectures ?? (isBag(record.stop) ? record.stop.lectures : null));
  const progress = isBag(record.lastProgress) ? record.lastProgress : null;
  const startedAt = isoTime(record.startedAt) ?? new Date(0).toISOString();
  return {
    jobId: record.id,
    kind,
    state: jobState(record.state),
    stage: progress ? text(progress.stage) : null,
    detail: progress ? text(progress.detail) : null,
    chain: chainOf(progress),
    progress: progressOf(progress),
    startedAt,
    finishedAt: isoTime(record.finishedAt),
    stageStartedAt: (progress ? isoTime(progress.at) : null) ?? startedAt,
    courseCode: text(params.course) ?? text(params.lectureId)?.replace(/-L\d+$/, "") ?? null,
    lectureIds,
    batchId: batch,
    exitCode: record.exitCode ?? null,
    candidate: candidateOf(params, record.result),
    word: wordOf(record.result),
    result: jobOutcome(record.result),
    stop: notesStop(record),
    refusal: refusalIn(record),
    request: { ...params },
  };
}

/** `job.started` carries the method and params only: the job starts running now. */
export function startedJob(event: JobStarted, now: Date): Job {
  return toJob({ id: event.jobId, method: event.method, params: event.params ?? {}, state: "RUNNING", startedAt: now.getTime() / 1000 });
}

/** The fields `job.finished` changes on a Job. */
export function finishedFields(event: JobFinished, at: string): Pick<Job, "state" | "exitCode" | "result" | "finishedAt" | "stop" | "refusal"> & { batchId?: string; candidate?: string; word?: string } {
  const batch = batchIdOf({}, event);
  const candidate = candidateOf({}, event.result);
  const word = wordOf(event.result);
  return {
    state: jobState(event.state),
    exitCode: event.exitCode ?? null,
    result: jobOutcome(event.result),
    finishedAt: at,
    stop: notesStop(event),
    refusal: refusalIn(event),
    ...(batch ? { batchId: batch } : {}),
    ...(candidate ? { candidate } : {}),
    ...(word ? { word } : {}),
  };
}

/**
 * Starts a job method and resolves with its `job.finished` notification, or `null` after
 * `timeoutMs` (the job keeps running on the server). The listener is attached before the call,
 * so a job that ends before its `{jobId}` answer arrives is not missed.
 */
export async function untilJobFinished(rpc: RpcClient, start: () => Promise<{ jobId: string }>, timeoutMs = 120_000): Promise<JobFinished | null> {
  const seen = new Map<string, JobFinished>();
  let wanted: string | null = null;
  let settle: (event: JobFinished | null) => void = () => undefined;
  const done = new Promise<JobFinished | null>((resolve) => {
    settle = resolve;
  });
  const off = rpc.on("job.finished", (event) => {
    if (event.jobId === wanted) settle(event);
    else seen.set(event.jobId, event);
  });
  const timer = setTimeout(() => settle(null), timeoutMs);
  try {
    const { jobId } = await start();
    wanted = jobId;
    const early = seen.get(jobId);
    if (early) settle(early);
    return await done;
  } finally {
    clearTimeout(timer);
    off();
  }
}

/**
 * The command's answer from a `job.finished` event, as a direct call would return it: the
 * `{exitCode, data}` result when the command did what it was asked (outcome.ts), else an
 * RpcError: `NotDone` with that answer, or the command's own (`-32001` with the CLI's message, …).
 */
export function jobAnswer<M extends JobMethod>(method: M, finished: JobFinished | null, params?: MethodParams<M>): JobResult<M> {
  if (!finished) throw new RpcError(method, RpcCode.Timeout, `${method} did not finish in time; it keeps running`);
  if (finished.result) {
    const parsed = jobResults[method].safeParse(finished.result);
    if (!parsed.success) throw new RpcError(method, RpcCode.InvalidResult, "The backend answered in an unexpected shape", parsed.error.issues);
    requireDone(method, params, parsed.data);
    return parsed.data as JobResult<M>;
  }
  const error = finished.error;
  if (isBag(error) && typeof error.code === "number" && typeof error.message === "string") {
    throw new RpcError(method, error.code, error.message, error.data);
  }
  throw new RpcError(method, RpcCode.InternalError, `${method} ended ${finished.state} without a result`);
}

/**
 * Starts a job-lane method (docs/SERVE.md "Jobs": `{jobId}` at once, then `job.progress`, then
 * `job.finished`) and resolves with its command's `{exitCode, data}`, so a screen awaits it
 * like a direct call and keeps the same loading, success and error states.
 */
export async function runJob<M extends JobMethod>(rpc: RpcClient, method: M, params: MethodParams<M>, timeoutMs: number = JOB_TIMEOUT_MS[method]): Promise<JobResult<M>> {
  // The client's rest-parameter overloads do not resolve for a generic method name.
  const start = rpc.call.bind(rpc) as (name: M, params: MethodParams<M>) => Promise<{ jobId: string }>;
  return jobAnswer(method, await untilJobFinished(rpc, () => start(method, params), timeoutMs), params);
}
