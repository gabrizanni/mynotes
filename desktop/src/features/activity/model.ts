/**
 * Activity view-model: the transcription queue and notes jobs, sorted into the sections of
 * UX-SPEC §3 Activity. Pure; unit-tested in model.test.ts. Section rules follow the Swift
 * `WorkspaceActivity`: running before queued (queue order), ready and to-check oldest first,
 * hidden lessons never appear, transcribed recordings leave the list.
 */
import type { ChipKind } from "../../components/StatusChip";
import type { Job, Library, LibraryRecording, QueueJob, QueueJobAction, QueueStatus } from "../../rpc";
import { audioTrouble, lectureIdOfLesson, parseLectureId, type AudioTrouble } from "../../rpc/lessons";
import { heardSince } from "../../rpc/jobs";
import { notesChipOf } from "../lesson/model";
import { declinedIn, flowView, latestNotesJob, lessonsOf, outcomeOf } from "../lesson/generate/model";

export type RowAction = QueueJobAction | "finish";

export interface ActivityLesson {
  courseCode: string | null;
  courseName: string | null;
  lessonNumber: number | null;
  /** Fallback when no course is known: the recording's own title. */
  title: string;
  lectureId: string | null;
}

export type CheckReason = "failed" | "interrupted" | "review" | "outdated" | "waiting" | "archive";

export interface QueueRow {
  id: string;
  jobId: string | null;
  recordingId: string;
  lesson: ActivityLesson;
  chip: { kind: ChipKind; status: string };
  elapsedSeconds: number | null;
  startedAt: string | null;
  queuePosition: number | null;
  reason: CheckReason | null;
  /** What the engine says of it, when it does. */
  trouble: AudioTrouble | null;
  /** The one button of the row, and what goes in its menu. */
  primary: RowAction | null;
  more: RowAction[];
  /** Transcribed, but not saved in the library folder yet: `finish` completes that. */
  archivePending: boolean;
  createdAt: string | null;
}

/** A job that writes notes; while it runs, also one that only transcribes a lesson. */
export interface NotesRow {
  jobId: string;
  lessons: ActivityLesson[];
  /** The lesson a run of several stopped at. */
  stoppedAt: string | null;
  /** The lesson being written, of the ones asked for together. */
  chain: Job["chain"];
  chip: ReturnType<typeof notesChipOf>;
  stage: string | null;
  isLessonProcess: boolean;
  running: boolean;
  startedAt: string;
  finishedAt: string | null;
}

export interface ActivityModel {
  ready: boolean;
  paused: boolean;
  parallel: number;
  inProgress: QueueRow[];
  readyToTranscribe: QueueRow[];
  toCheck: QueueRow[];
  history: QueueRow[];
  notes: NotesRow[];
  transcribing: number;
  writing: number;
  otherActive: number;
  /** Jobs waiting for a free slot (QUEUED). */
  waiting: number;
  /** Why the waiting jobs do not start, when it is not only their turn: the engine's `wait_code`. */
  hold: string | null;
  /** Jobs that keep running while paused (RUNNING, CANCELLING). */
  finishing: number;
  /** Notes jobs that need the student (paused, to review, conflicts). */
  notesNeedingYou: number;
}

export interface ActivityInput {
  queue: QueueStatus | null;
  library: Library | null;
  jobs: readonly Job[];
  courses: ReadonlyArray<{ code: string; name: string }>;
}

const ACTIVE = new Set(["RUNNING", "CANCELLING", "QUEUED"]);
const PROBLEMS: Record<string, CheckReason> = {
  FAILED: "failed",
  INTERRUPTED: "interrupted",
  NEEDS_REVIEW: "review",
  OUTDATED: "outdated",
  WAITING: "waiting",
};
const DONE = new Set(["COMPLETED", "CANCELLED"]);
/** The first of these on offer is the row's button (Swift `FlowActions`). */
const PRIMARY: readonly RowAction[] = ["cancel", "recover", "retry", "restart", "remove"];
const KNOWN_ACTIONS: ReadonlySet<string> = new Set<RowAction>([...PRIMARY, "finish"]);
const NOTES_NEED_YOU = new Set([
  "AWAITING_APPROVAL",
  "PAUSED_QUOTA",
  "PAUSED_AUTH",
  "PAUSED_NETWORK",
  "PAUSED_SLEEP",
  "PERSONAL_CONTENT_CONFLICT",
  "PARTIALLY_PUBLISHED",
  "INCOMPLETE",
  "COURSE_WORD_MISSING",
  "NEEDS_REVIEW",
  "STOPPED",
  "NEEDS_TRANSCRIPT",
  "COMPLETED_WITH_WARNINGS",
]);

function isRowAction(value: string): value is RowAction {
  return KNOWN_ACTIONS.has(value);
}

/**
 * The engine offers `finish` for every completed transcript. It is the thing to do only while the
 * saving is unfinished; otherwise it writes the TXT copy again, which needs a library folder.
 */
function rowActions(offered: readonly string[] | undefined, archivePending: boolean, hasFolder: boolean): Pick<QueueRow, "primary" | "more" | "archivePending"> {
  const actions = (offered ?? []).filter(isRowAction).filter((action) => action !== "finish" || archivePending || hasFolder);
  const primary = PRIMARY.find((action) => actions.includes(action)) ?? (archivePending && actions.includes("finish") ? "finish" : null);
  return { primary, more: actions.filter((action) => action !== primary), archivePending };
}

function oldestFirst(a: QueueRow, b: QueueRow): number {
  return (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.id.localeCompare(b.id);
}

export function deriveActivity({ queue, library, jobs, courses }: ActivityInput): ActivityModel {
  const names = new Map(courses.map((course) => [course.code, course.name]));
  const recordings = new Map((library?.recordings ?? []).map((recording) => [recording.id, recording]));
  const hiddenRecordings = new Set<string>();
  for (const lesson of library?.lessons ?? []) if (lesson.hidden) for (const id of lesson.recording_ids) hiddenRecordings.add(id);

  const lessonOf = (lectureId: string | null | undefined, courseCode: string | null | undefined, title: string): ActivityLesson => {
    const parsed = lectureId ? parseLectureId(lectureId) : parseLectureId(title);
    const code = parsed?.courseCode ?? courseCode ?? null;
    return {
      courseCode: code,
      courseName: code ? (names.get(code) ?? code) : null,
      lessonNumber: parsed?.lessonNumber ?? null,
      title,
      lectureId: parsed ? (lectureId ?? title) : null,
    };
  };
  const lessonForRecording = (recording: LibraryRecording | undefined, job?: QueueJob): ActivityLesson =>
    lessonOf(recording?.lecture_id ?? null, recording?.course_code ?? job?.course_code ?? null, recording?.title ?? job?.title ?? "");

  const hasFolder = library?.folder_configured !== false;
  const inProgress: QueueRow[] = [];
  const toCheck: QueueRow[] = [];
  const history: QueueRow[] = [];
  const inQueue = new Set<string>();

  for (const job of queue?.jobs ?? []) {
    const recording = recordings.get(job.recording_id);
    const pending = job.archive_status === "PENDING";
    const row: QueueRow = {
      id: `job:${job.id}`,
      jobId: job.id,
      recordingId: job.recording_id,
      lesson: lessonForRecording(recording, job),
      chip: { kind: "transcription", status: job.status },
      elapsedSeconds: job.elapsed_seconds ?? null,
      startedAt: heardSince(job),
      queuePosition: job.queue_position ?? null,
      reason: pending && !ACTIVE.has(job.status) ? "archive" : (PROBLEMS[job.status] ?? null),
      trouble: PROBLEMS[job.status] ? audioTrouble(recording, job) : null,
      ...rowActions(job.status === "QUEUED" && !job.actions?.length ? ["remove"] : job.actions, pending, hasFolder),
      createdAt: job.created_at ?? null,
    };
    if (ACTIVE.has(job.status)) {
      inQueue.add(job.recording_id);
      inProgress.push(row);
    } else if (row.reason) {
      inQueue.add(job.recording_id);
      toCheck.push(row);
    } else if (DONE.has(job.status)) {
      history.push(row);
    }
  }

  const readyToTranscribe: QueueRow[] = [];
  for (const recording of library?.recordings ?? []) {
    if (inQueue.has(recording.id) || hiddenRecordings.has(recording.id)) continue;
    const status = recording.transcription_status ?? "NOT_STARTED";
    const base = {
      id: `recording:${recording.id}`,
      jobId: null,
      recordingId: recording.id,
      lesson: lessonForRecording(recording),
      elapsedSeconds: null,
      startedAt: null,
      queuePosition: null,
      createdAt: recording.recorded_at ?? recording.created_at,
      trouble: PROBLEMS[status] ? audioTrouble(recording) : null,
    };
    // Without a job in the queue only `finish` takes a recording.
    const pending = recording.archive_status === "PENDING";
    const offered = recording.actions?.filter((action) => action === "finish" && pending);
    if (pending || PROBLEMS[status]) {
      toCheck.push({ ...base, chip: { kind: "transcription", status }, reason: pending ? "archive" : (PROBLEMS[status] ?? null), ...rowActions(offered, pending, hasFolder) });
    } else if (status === "NOT_STARTED" && recording.can_transcribe === true && recording.audio_available !== false) {
      readyToTranscribe.push({ ...base, chip: { kind: "transcription", status: "NOT_STARTED" }, reason: null, ...rowActions([], false, hasFolder) });
    }
  }

  // Running first, then waiting jobs in queue order (Swift: QUEUED last, then rank).
  inProgress.sort((a, b) => {
    const queuedA = a.chip.status === "QUEUED";
    const queuedB = b.chip.status === "QUEUED";
    if (queuedA !== queuedB) return queuedA ? 1 : -1;
    return (a.queuePosition ?? 0) - (b.queuePosition ?? 0) || oldestFirst(a, b);
  });
  readyToTranscribe.sort(oldestFirst);
  toCheck.sort(oldestFirst);
  history.sort((a, b) => oldestFirst(b, a));

  // «Transcribe only» on a lesson's page is a job of its own: the queue does not know it.
  const declined = declinedIn(library);
  const refused = (job: Job) => outcomeOf(job)?.kind === "awaitingApproval" && lessonsOf(job).every((id) => declined.has(id));
  // Undone: the run went well, and its notes are not in the Word any more.
  const undone = (job: Job) => {
    const face = flowView(job, library);
    return face.view === "outcome" && face.outcome.kind === "undone" && !face.outcome.earlier && lessonsOf(job).every((id) => face.outcome.takenOut?.includes(id));
  };
  // Another lesson may have taken the number of a removed one.
  const listed = (hidden: boolean) => new Set((library?.lessons ?? []).flatMap((lesson) => ((lesson.hidden ?? false) === hidden ? (lectureIdOfLesson(lesson) ?? []) : [])));
  const [removed, shown] = [listed(true), listed(false)];
  const gone = (job: Job) => job.state !== "running" && lessonsOf(job).length > 0 && lessonsOf(job).every((id) => removed.has(id) && !shown.has(id));
  const transcribes = (job: Job) => job.kind === "transcription" && job.state === "running";
  // The last word on a lesson, as on its own page: a run that another has replaced for all its lessons has nothing left to say.
  const replaced = (job: Job) => job.state !== "running" && lessonsOf(job).length > 0 && lessonsOf(job).every((id) => (latestNotesJob(jobs, id) ?? job).jobId !== job.jobId);
  const notes: NotesRow[] = jobs
    .filter((job) => (job.kind === "notes" || job.kind === "lesson" || transcribes(job)) && !replaced(job) && !gone(job))
    .map((job) => ({
      jobId: job.jobId,
      lessons: lessonsOf(job).map((id) => lessonOf(id, job.courseCode, id)),
      stoppedAt: job.stop?.lecture_id ?? null,
      chain: job.state === "running" ? (job.chain ?? null) : null,
      chip: transcribes(job) ? { kind: "transcription" as const, status: "RUNNING" } : refused(job) || undone(job) ? { kind: "notes" as const, status: "DECLINED" } : notesChipOf(job),
      stage: transcribes(job) ? "TRANSCRIBING" : (job.stage ?? null),
      isLessonProcess: job.kind === "lesson",
      running: job.state === "running",
      startedAt: job.startedAt,
      finishedAt: job.finishedAt ?? null,
    }))
    .sort((a, b) => Number(b.running) - Number(a.running) || b.startedAt.localeCompare(a.startedAt));

  const activeNotes = notes.filter((row) => row.running);
  // Such a job takes the lesson's place in the queue too: one work, one row.
  const heard = new Set(activeNotes.filter((row) => row.stage === "TRANSCRIBING").flatMap((row) => row.lessons.map((lesson) => lesson.lectureId)));
  const queued = inProgress.filter((row) => row.chip.status !== "RUNNING" || !row.lesson.lectureId || !heard.has(row.lesson.lectureId));
  const transcribingNotes = activeNotes.filter((row) => row.stage === "TRANSCRIBING").length;
  const writing = activeNotes.filter((row) => row.stage === "GENERATING").length;

  return {
    ready: queue !== null,
    paused: queue?.paused ?? false,
    parallel: Math.min(4, Math.max(1, queue?.parallel ?? 1)),
    inProgress: queued,
    readyToTranscribe,
    toCheck,
    history,
    notes,
    transcribing: transcribingNotes + queued.filter((row) => row.chip.status === "RUNNING").length,
    writing,
    otherActive: activeNotes.length - transcribingNotes - writing + queued.filter((row) => row.chip.status === "CANCELLING").length,
    waiting: queued.filter((row) => row.chip.status === "QUEUED").length,
    hold: (queue?.jobs ?? []).some((job) => job.status === "QUEUED") ? (queue?.wait_code ?? null) : null,
    finishing: queued.filter((row) => row.chip.status !== "QUEUED").length,
    notesNeedingYou: notes.filter((row) => !row.running && NOTES_NEED_YOU.has(row.chip.status)).length,
  };
}
