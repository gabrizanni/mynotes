/**
 * Today's view-model: a pure function of the store and the clock (unit-tested in model.test.ts).
 * No strings here; `TodayPage` localizes every reason and status.
 *
 * Hero primary action, in priority order (UX-SPEC §3 Today):
 *   live recording → Stop · blocking error → Fix · AWAITING_APPROVAL → Review ·
 *   newest lesson without notes → Generate notes, or Transcribe and create them · otherwise → Record now.
 * What is being transcribed or written now is in `working`; the notes just put in the course Word are
 * in `notes`, whoever wrote them.
 */
import type { CaptureDashboard, CaptureEvent, Config, Job, Library, LibraryLesson, QueueStatus } from "../../rpc";
import { backendDate, isTranscribed, lectureIdOf, lectureIdOfLesson, leftCalendar, lessonOfEvent, needsAudio, needsCourse, newestFirst, parseLectureId, pastRecording, recordingsOf, type CourseWord } from "../../rpc/lessons";
import { attempts, liveRecording, type RecordingFailure } from "../../rpc/recorder";
import { deriveActivity, type NotesRow, type QueueRow } from "../activity/model";
import { buildItems } from "../library/model";
import { declinedIn, flowView, lessonsOf, outcomeOf, speaksFor, type Outcome } from "../lesson/generate/model";
import { canProcess, deriveLesson, lastTranscriptionOf, lessonNotes, notesBlockOf, notesChipOf, type LessonNotes } from "../lesson/model";
import type { DownloadId } from "../useDownload";
import type { ChipKind } from "../../components/StatusChip";
import type { Route } from "../../state/routes";

export interface LessonRef {
  lectureId: string | null;
  courseCode: string | null;
  courseName: string;
  lessonNumber: number | null;
}

export interface Chip {
  kind: ChipKind;
  status: string;
}

export type LessonPhase = "past" | "live" | "next" | "later";

export interface TodayLesson extends LessonRef {
  eventId: string;
  start: Date;
  end: Date;
  phase: LessonPhase;
  chip: Chip;
  /** Its page; null while the library does not list it. */
  page: string | null;
}

export type FixProblem = "microphone" | "recorderStopped" | "recordingFailed";

export type HeroAction =
  /** `waiting`: the microphone went away, and the recorder tries again until the end. */
  | { kind: "stop"; waiting?: true }
  /** `failure`: why, for `recordingFailed`, when the engine says it. */
  | { kind: "fix"; problem: FixProblem; failure?: RecordingFailure | null }
  | { kind: "review"; jobId: string; lesson: LessonRef }
  | { kind: "generate"; lesson: LessonRef }
  /** Recorded, and not transcribed yet: one job does both. */
  | { kind: "process"; lesson: LessonRef }
  | { kind: "record" };

export interface Hero {
  /** `live`: recording now; `next`: an upcoming lesson; `none`: nothing scheduled. */
  mode: "live" | "next" | "none";
  lesson: TodayLesson | null;
  /** Start of the live session (for the elapsed clock). */
  startedAt: Date | null;
  recorderChip: Chip;
  /** The recorder starts this lesson by itself: nobody has to press anything. */
  automatic: boolean;
  isToday: boolean;
  action: HeroAction;
}

export type NeedsReason =
  | "transcriptionToCheck"
  | "transcriptionWaiting"
  | "notesApproval"
  | "notesStopped"
  | "notesConflict"
  | "notesPartial"
  | "notesWarnings"
  | "notesNeedsTranscript"
  | "recordingMissed"
  | "recordingFailed"
  | "timeClash"
  | "needsCourse"
  | "filesWithoutCourse";

export interface NeedsItem {
  id: string;
  lesson: LessonRef;
  reason: NeedsReason;
  /** Why the notes stopped, for `notesStopped` and `notesNeedsTranscript`. */
  outcome?: Outcome;
  /** Why the recording failed, for `recordingFailed`. */
  failure?: RecordingFailure | null;
  /** How many there are, for `filesWithoutCourse`: one row for all of them. */
  files?: number;
  chip: Chip;
  severity: 0 | 1;
  target: Route;
}

/** What is being transcribed or written now, as Activity shows it. */
export interface WorkingNow {
  jobs: NotesRow[];
  queue: QueueRow[];
  /** Recordings in the queue that have not started. */
  waiting: number;
  paused: boolean;
  /** Why the queue does not go on, when it is not only a matter of turns. */
  hold: string | null;
}

/** Notes added to the course Word in the last day. */
export interface TodayNotes {
  /** The lesson's page: its lecture id, or its registry id. */
  id: string;
  lesson: LessonRef;
  chip: Chip;
  /** When they were added. */
  updatedAt: Date | null;
  word: CourseWord;
}

export type SetupItemId = "course" | DownloadId | "profile" | "schedule" | "microphone" | "automatic";

export interface SetupItem {
  id: SetupItemId;
  done: boolean;
  target: Route;
}

export interface TodayModel {
  ready: boolean;
  hero: Hero;
  working: WorkingNow;
  needsYou: NeedsItem[];
  needsYouTotal: number;
  notes: TodayNotes[];
  lessons: TodayLesson[];
  setup: SetupItem[];
}

export interface TodayInput {
  dashboard: CaptureDashboard | null;
  queue: QueueStatus | null;
  library: Library | null;
  config: Config | null;
  jobs: readonly Job[];
  /** What is not on this computer yet: it is part of the setup until it is. */
  missing?: readonly DownloadId[];
  now: Date;
}

export const NEEDS_YOU_LIMIT = 5;
/** A transcript newer than this without notes is offered as "Generate notes". */
const GENERATE_WINDOW_MS = 7 * 86_400_000;
const FAILURE_WINDOW_MS = 86_400_000;
/** How long notes added to the Word stay on Today, and how many. */
const FRESH_NOTES_MS = 86_400_000;
const FRESH_NOTES_LIMIT = 3;

function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

const NOTES_REASONS: Record<string, { reason: NeedsReason; severity: 0 | 1 }> = {
  AWAITING_APPROVAL: { reason: "notesApproval", severity: 1 },
  PERSONAL_CONTENT_CONFLICT: { reason: "notesConflict", severity: 0 },
  PARTIALLY_PUBLISHED: { reason: "notesPartial", severity: 1 },
  COMPLETED_WITH_WARNINGS: { reason: "notesWarnings", severity: 1 },
  NEEDS_TRANSCRIPT: { reason: "notesNeedsTranscript", severity: 1 },
};

const TRANSCRIPTION_PROBLEMS = new Set(["FAILED", "INTERRUPTED", "NEEDS_REVIEW", "OUTDATED"]);

/** What a finished notes job asks of the student; null when there is nothing to do, or only to wait. */
function notesNeed(outcome: Outcome): { reason: NeedsReason; severity: 0 | 1; outcome?: Outcome } | null {
  if (outcome.short || outcome.kind === "partWritten") return { reason: "notesStopped", severity: 1, outcome };
  const answered = NOTES_REASONS[outcome.status];
  if (answered) return answered.reason === "notesNeedsTranscript" ? { ...answered, outcome } : answered;
  if (outcome.cost === null && outcome.fix === null) return null;
  return ["completed", "unchanged", "cancelled"].includes(outcome.kind) ? null : { reason: "notesStopped", severity: outcome.tone === "danger" ? 0 : 1, outcome };
}

export function deriveToday(input: TodayInput): TodayModel {
  const { dashboard, queue, library, config, now } = input;
  const nowMs = now.getTime();
  const courseNames = new Map<string, string>();
  for (const course of config?.courses ?? []) courseNames.set(course.code, course.name);
  for (const course of dashboard?.courses ?? []) courseNames.set(course.code, course.name);

  const ref = (courseCode: string | null | undefined, lessonNumber: number | null | undefined, fallback = ""): LessonRef => ({
    lectureId: lectureIdOf(courseCode, lessonNumber),
    courseCode: courseCode ?? null,
    courseName: (courseCode && courseNames.get(courseCode)) || fallback || courseCode || "",
    lessonNumber: lessonNumber ?? null,
  });
  const refFromLecture = (lectureId: string | null | undefined, fallback = ""): LessonRef => {
    const parsed = lectureId ? parseLectureId(lectureId) : null;
    return parsed ? ref(parsed.courseCode, parsed.lessonNumber, fallback) : { lectureId: null, courseCode: null, courseName: fallback, lessonNumber: null };
  };

  const notesJobs = input.jobs.filter((job) => job.kind === "notes" || job.kind === "lesson");
  const notesByLecture = new Map<string, Job>();
  for (const job of notesJobs) {
    for (const id of job.lectureIds ?? []) if (!notesByLecture.has(id) && speaksFor(job, id)) notesByLecture.set(id, job);
  }

  const notesOf = new Map<LibraryLesson, LessonNotes>();
  for (const lesson of library?.lessons ?? []) if (!lesson.hidden) notesOf.set(lesson, lessonNotes(lesson, input));
  const declined = declinedIn(library);
  const lessonByLecture = new Map([...notesOf.keys()].map((lesson) => [lectureIdOfLesson(lesson), lesson]));
  /** The notes of a lecture; a job for a lesson the library does not list still speaks for itself. */
  const notesChip = (lectureId: string | null): Chip | null => {
    const lesson = lectureId ? lessonByLecture.get(lectureId) : undefined;
    const notes = lesson && notesOf.get(lesson);
    if (notes) return notes.job || notes.inWord || notes.declined ? notes.chip : null;
    const job = lectureId ? notesByLecture.get(lectureId) : undefined;
    return job ? notesChipOf(job) : null;
  };

  const recordings = library?.recordings ?? [];
  const recordingById = new Map(recordings.map((recording) => [recording.id, recording]));
  const transcriptionByLecture = new Map<string, string>();
  for (const recording of recordings) {
    if (recording.lecture_id && recording.transcription_status) transcriptionByLecture.set(recording.lecture_id, recording.transcription_status);
  }
  for (const job of queue?.jobs ?? []) {
    const lecture = recordingById.get(job.recording_id)?.lecture_id;
    if (lecture) transcriptionByLecture.set(lecture, job.status);
  }

  // Recorder state -----------------------------------------------------------------------------
  const runtime = dashboard?.runtime;
  const underWay = liveRecording(dashboard);
  const live = underWay?.session ?? null;
  const micBlocked = runtime?.microphonePermission === "DENIED" || runtime?.microphonePermission === "RESTRICTED";
  const recorderStopped = dashboard?.enabled === true && dashboard.running === false;
  const savedStatuses = new Set(["COMPLETED", "PARTIAL", "EXISTING", ...(dashboard?.running ? ["RECORDING", "EXPORTING"] : [])]);
  const sessions = attempts(dashboard);
  const sessionByEvent = new Map(sessions.map((session) => [session.event.id, session]));
  const saved = new Set(sessions.filter((session) => savedStatuses.has(session.status)).map((session) => session.event.id));

  // What a calendar has besides the lessons is in Calendar alone.
  const events = (dashboard?.events ?? []).filter((event) => event.reasonCode !== "NOT_A_LESSON").sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
  const takesPlace = (event: CaptureEvent) => event.eligibility !== "CANCELLED" && !leftCalendar(event);
  const upcoming = events.find((event) => takesPlace(event) && Date.parse(event.endsAt) > nowMs && !saved.has(event.id));

  const liveChip: Chip = { kind: "recording", status: !underWay?.waiting ? "RECORDING" : micBlocked ? "MIC_BLOCKED" : "MIC_WAITING" };

  const recorderChipFor = (event: CaptureEvent | undefined): Chip => {
    if (event && live?.event.id === event.id) return liveChip;
    if (micBlocked) return { kind: "recording", status: "MIC_BLOCKED" };
    if (dashboard && (!dashboard.enabled || dashboard.running === false)) return { kind: "recording", status: "OFF" };
    if (event?.eligibility === "CONFLICT") return { kind: "recording", status: "CONFLICT" };
    if (event?.eligibility === "NEEDS_REVIEW") return { kind: "recording", status: leftCalendar(event) ? "CANCELLED" : "NEEDS_COURSE" };
    return { kind: "recording", status: "SCHEDULED" };
  };

  // Today's lessons ------------------------------------------------------------------------------
  const todayEvents = events.filter((event) => sameLocalDay(new Date(event.startsAt), now));
  let nextAssigned = false;
  const lessons: TodayLesson[] = todayEvents.map((event) => {
    const start = new Date(event.startsAt);
    const end = new Date(event.endsAt);
    const lesson = ref(event.courseCode, event.lessonNumber, event.title);
    let phase: LessonPhase;
    if (live?.event.id === event.id) phase = "live";
    else if (end.getTime() <= nowMs || saved.has(event.id)) phase = "past";
    else if (!nextAssigned && takesPlace(event)) {
      phase = "next";
      nextAssigned = true;
    } else phase = "later";
    const listed = lessonOfEvent(event.id, library) ?? (lesson.lectureId ? lessonByLecture.get(lesson.lectureId) : undefined);
    return { ...lesson, eventId: event.id, start, end, phase, chip: lessonChip(event, phase, lesson.lectureId), page: listed ? (lectureIdOfLesson(listed) ?? listed.id) : null };
  });

  function lessonChip(event: CaptureEvent, phase: LessonPhase, lectureId: string | null): Chip {
    if (phase === "live") return liveChip;
    if (event.eligibility === "CANCELLED") return { kind: "recording", status: "CANCELLED" };
    if (phase !== "past") return recorderChipFor(event);
    const notes = notesChip(lectureId);
    if (notes) return notes;
    const transcription = lectureId ? transcriptionByLecture.get(lectureId) : undefined;
    if (transcription && transcription !== "NOT_STARTED") return { kind: "transcription", status: transcription };
    const lesson = lessonOfEvent(event.id, library);
    if (lesson && isTranscribed(lesson, [])) return { kind: "transcription", status: "COMPLETED" }; // A text the student added.
    return { kind: "recording", status: recordingOf(event) };
  }

  /** What became of a lesson that is over: an audio file added since counts as its recording. */
  function recordingOf(event: Pick<CaptureEvent, "id">): string {
    const lesson = lessonOfEvent(event.id, library);
    const audio = lesson ? recordingsOf(lesson, library) : [];
    return pastRecording(sessionByEvent.get(event.id)?.status, audio, !lesson || (notesOf.get(lesson)?.inWord !== true && needsAudio(lesson, audio)));
  }

  /** Every lesson of the job has moved on since, in this app or another, or has its notes all the same: nothing is left to ask. */
  function settledElsewhere(job: Job): boolean {
    const listed = (job.lectureIds ?? []).map((id) => {
      const lesson = lessonByLecture.get(id);
      return lesson && notesOf.get(lesson);
    });
    return listed.length > 0 && listed.every((notes) => notes !== undefined && (notes.job !== job || notes.kept));
  }

  // Needs you ----------------------------------------------------------------------------------
  const needs: NeedsItem[] = [];
  /** The page of the lesson has what to do about it; Activity, for what no lesson has. */
  const pageOf = (lectureId: string | null | undefined): Route => (lectureId && lessonByLecture.has(lectureId) ? { name: "lesson", id: lectureId } : { name: "activity" });
  /** The lesson to speak of: in a run of several, the student may have said no to the first. */
  const waitingFor = (job: Job) => lessonsOf(job).find((id) => !declined.has(id)) ?? lessonsOf(job)[0];
  for (const job of notesJobs) {
    const ended = outcomeOf(job);
    // The lessons an answer left out may have been written since.
    const view = ended?.short ? flowView(job, library, now) : null;
    const outcome = view?.view === "outcome" ? view.outcome : ended;
    const need = outcome && notesNeed(outcome);
    if (!need || settledElsewhere(job)) continue;
    const about = job.stop?.lecture_id ?? waitingFor(job);
    needs.push({ ...need, id: `notes:${job.jobId}`, lesson: refFromLecture(about, job.courseCode ?? ""), chip: notesChipOf(job), target: pageOf(about) });
  }
  for (const job of queue?.jobs ?? []) {
    const problem = TRANSCRIPTION_PROBLEMS.has(job.status);
    if (!problem && job.status !== "WAITING") continue;
    const lecture = recordingById.get(job.recording_id)?.lecture_id;
    needs.push({
      id: `queue:${job.id}`,
      lesson: refFromLecture(lecture, job.title),
      reason: problem ? "transcriptionToCheck" : "transcriptionWaiting",
      severity: job.status === "FAILED" ? 0 : 1,
      chip: { kind: "transcription", status: job.status },
      target: pageOf(lecture),
    });
  }
  // One the student asked for from its lesson has no place in the queue: Activity has it to check, and so has Today.
  const said = new Set(needs.map((need) => need.lesson.lectureId));
  const queued = new Set(queue?.jobs.flatMap((job) => (["COMPLETED", "CANCELLED"].includes(job.status) ? [] : job.recording_id)));
  for (const lesson of notesOf.keys()) {
    const id = lectureIdOfLesson(lesson);
    const audio = recordingsOf(lesson, library);
    const failed = audio.find((recording) => !queued.has(recording.id) && ["FAILED", "INTERRUPTED", "NEEDS_REVIEW"].includes(recording.transcription_status ?? ""));
    // Without a course it has its row below.
    if (!failed || !lesson.course || (id && (said.has(id) || declined.has(id))) || !needsAudio(lesson, audio)) continue;
    // The student stopped it, or is having it done again: there is nothing to tell them.
    const last = lastTranscriptionOf(id, audio, input.jobs)?.state;
    if (last === "cancelled" || last === "running") continue;
    needs.push({
      id: `recording:${failed.id}`,
      lesson: ref(lesson.course, lesson.number, lesson.title),
      reason: "transcriptionToCheck",
      severity: failed.transcription_status === "FAILED" ? 0 : 1,
      chip: { kind: "transcription", status: failed.transcription_status ?? "FAILED" },
      target: { name: "lesson", id: id ?? lesson.id },
    });
  }
  const asked = new Set<string>();
  for (const event of todayEvents) {
    if (live?.event.id === event.id) continue; // Not over: the hero speaks of it.
    const session = sessionByEvent.get(event.id);
    const lesson = ref(event.courseCode, event.lessonNumber, event.title);
    // Its panel in the calendar has the ways out.
    const calendar: Route = { name: "calendar", view: "week", date: null, event: event.id };
    if (session?.status === "FAILED" || session?.status === "MISSED") {
      if (recordingOf(event) !== session.status) continue; // Its audio was added since, or its notes are written.
      needs.push({
        id: `session:${session.id}`,
        lesson,
        reason: session.status === "FAILED" ? "recordingFailed" : "recordingMissed",
        failure: session.failure,
        severity: session.status === "FAILED" ? 0 : 1,
        chip: { kind: "recording", status: session.status },
        // The page of the lesson has the ways to get an audio.
        target: lesson.lectureId ? { name: "lesson", id: lesson.lectureId } : calendar,
      });
    } else if (event.eligibility === "CONFLICT") {
      needs.push({ id: `event:${event.id}`, lesson, reason: "timeClash", severity: 1, chip: { kind: "recording", status: "CONFLICT" }, target: calendar });
    } else if (needsCourse(event, library, now)) {
      needs.push({ id: `event:${event.id}`, lesson, reason: "needsCourse", severity: 1, chip: { kind: "recording", status: "NEEDS_COURSE" }, target: calendar });
      const lessonId = lessonOfEvent(event.id, library)?.id;
      if (lessonId) asked.add(lessonId);
    }
  }
  // Without a course they can become no notes, and only the Library says it: one row, however many they are.
  const loose = buildItems(library, [], input).filter((item) => item.unassigned && !item.hidden && !asked.has(item.lessonId ?? "") && item.recordings.length + item.transcripts.length > 0);
  if (loose[0]) {
    needs.push({
      id: "files-without-course",
      lesson: { lectureId: null, courseCode: null, courseName: loose[0].title, lessonNumber: null },
      reason: "filesWithoutCourse",
      files: loose.length,
      severity: 1,
      chip: { kind: "recording", status: "NEEDS_COURSE" },
      target: { name: "library", course: null, q: "", unassigned: true },
    });
  }

  // Hero action --------------------------------------------------------------------------------
  let action: HeroAction = { kind: "record" };
  const approval = notesJobs.find((job) => job.state !== "running" && notesChipOf(job).status === "AWAITING_APPROVAL" && !settledElsewhere(job));
  const nextNotes = (library?.lessons ?? [])
    .flatMap((lesson): Array<{ id: string; when: Date; title: string; kind: "generate" | "process" }> => {
      const id = lectureIdOfLesson(lesson);
      const when = backendDate(lesson.date);
      // Written once, here or anywhere else, they are never offered again: a second time is paid twice.
      if (!id || !when || lesson.hidden || notesByLecture.has(id) || declined.has(id) || notesOf.get(lesson)?.inWord || notesBlockOf(lesson, library)) return [];
      const age = nowMs - when.getTime();
      if (age < 0 || age >= GENERATE_WINDOW_MS) return [];
      if (isTranscribed(lesson, recordingsOf(lesson, library))) return [{ id, when, title: lesson.title, kind: "generate" }];
      const detail = deriveLesson(id, input);
      return detail?.state === "notTranscribed" && canProcess(detail) ? [{ id, when, title: lesson.title, kind: "process" }] : [];
    })
    .sort((a, b) => newestFirst(a.when, b.when))[0];

  // Every recorder keeps the failed ones for ever: after a day it is no longer what to do next.
  const last = sessions
    .flatMap((session) => {
      const at = session.isTest || !session.actualStart ? NaN : Date.parse(session.actualStart);
      return nowMs - at < FAILURE_WINDOW_MS ? [{ session, at }] : [];
    })
    .sort((a, b) => a.at - b.at)
    .at(-1)?.session;
  const failedLast = dashboard?.enabled && last?.status === "FAILED" && recordingOf(last.event) === "FAILED" ? last : null;

  // Without the permission there is nothing to wait for: it comes first.
  if (underWay && !(underWay.waiting && micBlocked)) action = underWay.waiting ? { kind: "stop", waiting: true } : { kind: "stop" };
  else if (micBlocked) action = { kind: "fix", problem: "microphone" };
  else if (recorderStopped) action = { kind: "fix", problem: "recorderStopped" };
  else if (failedLast) action = { kind: "fix", problem: "recordingFailed", failure: failedLast.failure };
  else if (approval) action = { kind: "review", jobId: approval.jobId, lesson: refFromLecture(waitingFor(approval), approval.courseCode ?? "") };
  else if (nextNotes) action = { kind: nextNotes.kind, lesson: refFromLecture(nextNotes.id, nextNotes.title) };

  // The hero already carries its item: do not repeat it below.
  const heroItem = action.kind === "review" ? `notes:${action.jobId}` : null;
  const needsYou = needs
    .filter((item) => item.id !== heroItem)
    .sort((a, b) => a.severity - b.severity);

  // At work now, as in Activity ------------------------------------------------------------------
  const activity = deriveActivity({ queue, library, jobs: input.jobs, courses: [...courseNames].map(([code, name]) => ({ code, name })) });
  const working: WorkingNow = {
    jobs: activity.notes.filter((row) => row.running),
    queue: activity.inProgress.filter((row) => row.chip.status === "RUNNING"),
    waiting: activity.waiting,
    paused: activity.paused,
    hold: activity.hold,
  };

  // Notes just added -----------------------------------------------------------------------------
  // Written from a TXT: older engines never list that lesson, the others at the next reading.
  const listed = new Set((library?.lessons ?? []).map(lectureIdOfLesson));
  const unlisted = [...notesByLecture].flatMap(([id, job]): TodayNotes[] => {
    const at = backendDate(job.finishedAt);
    if (listed.has(id) || !job.word || !at || nowMs - at.getTime() > FRESH_NOTES_MS) return [];
    return [{ id, lesson: refFromLecture(id, job.courseCode ?? ""), chip: notesChipOf(job), updatedAt: at, word: { path: job.word, missing: false } }];
  });
  const added = [...notesOf]
    .flatMap(([lesson, notes]): TodayNotes[] => {
      const age = notes.updatedAt ? nowMs - notes.updatedAt.getTime() : Number.POSITIVE_INFINITY;
      if (!notes.inWord || notes.job?.state === "running" || age > FRESH_NOTES_MS) return [];
      return [{ id: lectureIdOfLesson(lesson) ?? lesson.id, lesson: ref(lesson.course, lesson.number, lesson.title), chip: notes.chip, updatedAt: notes.updatedAt, word: notes.word }];
    })
    .concat(unlisted)
    .sort((a, b) => newestFirst(a.updatedAt, b.updatedAt))
    .slice(0, FRESH_NOTES_LIMIT);

  // Hero lesson ---------------------------------------------------------------------------------
  let hero: Hero;
  if (live) {
    const event = events.find((candidate) => candidate.id === live.event.id);
    const lesson = lessons.find((candidate) => candidate.eventId === live.event.id);
    const fallback: TodayLesson = {
      ...ref(live.event.courseCode, live.event.lessonNumber, live.event.title ?? ""),
      eventId: live.event.id,
      start: new Date(live.actualStart ?? now),
      end: event ? new Date(event.endsAt) : now,
      phase: "live",
      chip: liveChip,
      page: null,
    };
    hero = {
      mode: "live",
      lesson: lesson ?? fallback,
      startedAt: live.actualStart && !underWay?.waiting ? new Date(live.actualStart) : null,
      recorderChip: liveChip,
      automatic: false,
      isToday: true,
      action,
    };
  } else if (upcoming) {
    const start = new Date(upcoming.startsAt);
    const lesson = lessons.find((candidate) => candidate.eventId === upcoming.id) ?? {
      ...ref(upcoming.courseCode, upcoming.lessonNumber, upcoming.title),
      eventId: upcoming.id,
      start,
      end: new Date(upcoming.endsAt),
      phase: "next" as const,
      chip: recorderChipFor(upcoming),
      page: null,
    };
    const recorderChip = recorderChipFor(upcoming);
    hero = { mode: "next", lesson, startedAt: null, recorderChip, automatic: recorderChip.status === "SCHEDULED" && dashboard?.enabled === true && !dashboard.paused, isToday: sameLocalDay(start, now), action };
  } else {
    hero = { mode: "none", lesson: null, startedAt: null, recorderChip: recorderChipFor(undefined), automatic: false, isToday: false, action };
  }

  // Finish setup -------------------------------------------------------------------------------
  const completed = new Set(config?.onboarding.completed_groups ?? []);
  const setup: SetupItem[] = [
    // Everything else belongs to a course: listed only until there is one.
    ...(config?.courses?.length === 0 ? [{ id: "course" as const, done: false, target: { name: "new-course" as const, step: "course" as const } }] : []),
    ...(input.missing ?? []).map((id) => ({ id, done: false, target: { name: "settings" as const, section: id === "speech" ? ("transcription" as const) : ("diagnostics" as const) } })),
    { id: "profile", done: completed.has("personal"), target: { name: "settings", section: "profile" } },
    { id: "schedule", done: Boolean(dashboard?.configured && dashboard.sources.length > 0), target: { name: "settings", section: "calendars" } },
    { id: "microphone", done: runtime?.microphonePermission === "AUTHORIZED", target: { name: "settings", section: "recording" } },
    { id: "automatic", done: Boolean(dashboard?.enabled && !dashboard.paused), target: { name: "settings", section: "recording" } },
  ];

  return {
    ready: dashboard !== null,
    hero,
    working,
    needsYou: needsYou.slice(0, NEEDS_YOU_LIMIT),
    needsYouTotal: needsYou.length,
    notes: added,
    lessons,
    setup,
  };
}
