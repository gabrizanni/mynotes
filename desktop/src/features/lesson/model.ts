/**
 * Lesson detail view-model (unit-tested in model.test.ts). Pure functions, no strings:
 * - `deriveLesson`: one lesson from the library, the queue, the calendar and notes jobs;
 * - `lessonChips`: the recording / transcript / notes chips (also used by the Lessons table);
 * - `lessonNotes`: what became of a lesson's notes, whoever wrote them (every screen asks here);
 * - transcript search (accent- and case-insensitive, Italian-friendly) and match stepping;
 * - the audio player state machine (play, ±15 s, speed, keys).
 */
import type { CaptureDashboard, CaptureEvent, CaptureSession, Config, Job, Library, LibraryLesson, LibraryRecording, LibraryTranscript, QueueJob, QueueStatus } from "../../rpc";
import type { ChipKind } from "../../components/StatusChip";
import { refusalCode } from "../../rpc/errors";
import { audioTrouble, backendDate, courseWord, isTranscribed, lectureIdOfLesson, lessonPhase, lessonTimes, needsAudio, publishedNotes, recordingsOf, type AudioTrouble, type CourseWord, type PublishedNotes } from "../../rpc/lessons";
import { attempts, failedAttempt, liveRecording, liveStatus } from "../../rpc/recorder";
import { broughtNotes, doneInRun, justEnded, latestNotesJob, lessonsOf, outcomeOf, wasSetBack, wasTakenOut, type Half } from "./generate/model";

export interface Chip {
  kind: ChipKind;
  status: string;
}

/**
 * What the main column shows (UX-SPEC §3 Lesson detail › States).
 * - `removed`: hidden in the registry; the engine refuses every change but restoring it.
 * - `inCloud`: its audio is known, but only a placeholder of the file is on this computer.
 * - `lostAudio`: its audio is known, but the file is not where MyNotes saved it;
 * - `recording`: its first recording is under way, or waits for the microphone.
 */
/** `onlyNotes`: written from a text file, or found in an existing Word: it needs no audio and no transcript. */
export type LessonState = "removed" | "onlyNotes" | "recording" | "noAudio" | "inCloud" | "lostAudio" | "chooseSource" | "transcribing" | "notTranscribed" | "transcriptProblem" | "ready";

/**
 * Why the engine writes no notes for this lesson, whatever it has (lesson_registry.assert_generation_allowed):
 * - `confirm`: its number changed under files made for the old one; the student confirms which of
 *   them is right, a transcript or, while there is none, the recording;
 * - `elsewhere`: `lesson` had this number until it changed, and is still waiting for that.
 */
export type NotesBlock =
  | { readonly kind: "confirm"; readonly from: number | null; readonly transcripts: readonly LibraryTranscript[]; readonly recording: LibraryRecording | null }
  | { readonly kind: "elsewhere"; readonly lesson: LibraryLesson };

/** What `transcription.run` and `library.transcript` take. */
export type LessonSource = { lectureId: string } | { recordingId: string };

/** Null: nothing to say, since the notes are written and neither audio nor transcript was ever needed. */
export interface LessonChips {
  recording: Chip | null;
  transcript: Chip | null;
  notes: Chip;
}

/**
 * The audio of a lesson that has a text already, while no text of the lesson comes from it: the notes do
 * without it. Not what the student left out, by hand or by choosing another one.
 */
export interface Unheard {
  /** The engine can transcribe them now. */
  readonly ready: readonly LibraryRecording[];
  /** In the queue, or heard right now. */
  readonly hearing: readonly LibraryRecording[];
  readonly failed: readonly LibraryRecording[];
  readonly inCloud: readonly LibraryRecording[];
}

export interface LessonDetail {
  /** The lecture id, or the registry id of a lesson that has no number yet. */
  id: string;
  /** `COURSE-LNN`, what transcription and notes take; null until the lesson has a number. */
  lectureId: string | null;
  /** What `library.editLesson` and import targets take; null when only the calendar knows it. */
  registryId: string | null;
  /** The lesson's own title, which the calendar often fills with the course name. */
  title: string;
  courseCode: string | null;
  courseName: string;
  number: number | null;
  startsAt: Date | null;
  /** From a local edit or the calendar event; null when neither says. */
  endsAt: Date | null;
  recordings: LibraryRecording[];
  /** Why it has no transcript, when something is in the way. */
  trouble: AudioTrouble | null;
  /** The recording the player and transcription use. */
  recording: LibraryRecording | null;
  /** The recording whose file is not where MyNotes saved it, when that leaves the lesson without audio. */
  lostAudio: string | null;
  transcriptId: string | null;
  transcriptPath: string | null;
  /** What to ask `library.transcript` for; null without a transcript, or for a TXT the server cannot name. */
  transcriptSource: LessonSource | null;
  /** Another lesson of the course has this number too: a lecture id would name either. */
  sharedNumber: boolean;
  notesBlock: NotesBlock | null;
  /** The queue job for this lesson's audio, if any. */
  transcription: QueueJob | null;
  /** The job that is hearing it now: one that only transcribes, or one that writes the notes after. */
  transcriptionJob: Job | null;
  unheard: Unheard;
  /** The attempt at recording it that failed, while it has no audio. */
  failed: CaptureSession | null;
  /** The student left all its audio out: nothing is transcribed until one is taken back. */
  leftOut: boolean;
  /** Marked as cancelled, or as not recorded while it has an audio: the engine leaves its audio alone. */
  setAside: "cancelled" | "notRecorded" | null;
  state: LessonState;
  chips: LessonChips;
  notes: LessonNotes;
}

export interface LessonInput {
  library: Library | null;
  queue: QueueStatus | null;
  dashboard: CaptureDashboard | null;
  config: Config | null;
  jobs: readonly Job[];
  now: Date;
}

const TRANSCRIPTION_ACTIVE = new Set(["QUEUED", "RUNNING", "CANCELLING", "WAITING"]);
const TRANSCRIPTION_PROBLEM = new Set(["FAILED", "INTERRUPTED", "NEEDS_REVIEW", "OUTDATED"]);
const LIVE = new Set(["RECORDING", "MIC_WAITING", "EXPORTING"]);
const NOTES_RUNNING = new Set(["CHECKING", "GENERATING", "BUILDING_WORD", "UPDATING_WORD"]);

export function courseNameOf(code: string | null, input: Pick<LessonInput, "config" | "dashboard">): string {
  if (!code) return "";
  return input.config?.courses?.find((course) => course.code === code)?.name ?? input.dashboard?.courses.find((course) => course.code === code)?.name ?? code;
}

/** Chip of a notes job: its live stage while running, its outcome after. */
export function notesChipOf(job: Job): Chip {
  // `lesson.process` hears the audio first: nothing is being written yet.
  if (job.state === "running" && job.stage === "TRANSCRIBING") return { kind: "transcription", status: "RUNNING" };
  if (job.state === "running") return { kind: "notes", status: job.stage && NOTES_RUNNING.has(job.stage) ? job.stage : "CHECKING" };
  return { kind: "notes", status: outcomeOf(job)?.status ?? "NEEDS_REVIEW" };
}

/** What became of a lesson's notes, as every screen says it. */
export interface LessonNotes {
  readonly chip: Chip;
  /** The last notes job, while it says something the course Word does not; null otherwise. */
  readonly job: Job | null;
  /** `job` left the notes of before in the Word: the chip speaks of them. */
  readonly kept: boolean;
  /** `job` wrote only the beginning of this lesson. */
  readonly half: Half | null;
  /** The run whose update was undone: its notes are saved, and can go back in the Word for nothing. */
  readonly undone: Job | null;
  /** After an undo the Word has the version of before `undone`, not nothing. */
  readonly setBack: boolean;
  /**
   * The student said no to the notes: ready, and out of the Word. `job` waits for a yes to this lesson alone, so it can be
   * read again as it was; null when nobody here remembers it, or it has other lessons too.
   */
  readonly declined: { readonly job: Job | null } | null;
  /** In the Word, but written before the files of the lesson changed. */
  readonly outdated: PublishedNotes["outdated"];
  /** A file changed, and nobody knows yet whether they are still good. */
  readonly toCheck: boolean;
  /** They are in the course Word: nothing to write, whoever wrote them. */
  readonly inWord: boolean;
  readonly updatedAt: Date | null;
  readonly word: CourseWord;
}

const ADDED = new Set(["completed", "warnings", "incomplete", "partWritten", "unchanged"]);

/**
 * One lesson's notes, from the engine's own record of the course Word and this app's jobs. The
 * record wins over a job that ended before it was made: notes finished in another app are done,
 * and an update that was undone is not. An engine without that record leaves the jobs and
 * `inCourseNotes` (from `notes.history`), which know only part of it.
 */
export function lessonNotes(lesson: LibraryLesson, input: Pick<LessonInput, "library" | "config" | "jobs" | "now">, inCourseNotes = false): LessonNotes {
  const published = publishedNotes(lesson);
  const latest = latestNotesJob(input.jobs, lectureIdOfLesson(lesson) ?? lesson.id);
  const outcome = latest ? outcomeOf(latest) : null;
  const added = outcome !== null && ADDED.has(outcome.kind);
  const finishedAt = backendDate(latest?.finishedAt);
  // A run after the no that brought nothing has something to say of its own.
  const declined = lesson.notes_declined === true && (outcome ? broughtNotes(outcome) : latest === null);
  const setBack = !declined && latest !== null && wasSetBack(latest, lesson, input.now);
  const undone = latest && !declined && (setBack || wasTakenOut(latest, lesson, input.now)) ? latest : null;
  // The transcript a run was missing has come since, or the one to use was chosen: its answer is old. A student who stopped the transcription knows.
  const answered = (outcome?.kind === "needsTranscript" && (latest?.state === "cancelled" || isTranscribed(lesson, recordingsOf(lesson, input.library)))) || (outcome?.kind === "twoTexts" && !lesson.revision_required);
  const newerWord = outcome !== null && published?.updatedAt && finishedAt !== null && published.updatedAt > finishedAt;
  const job = declined || undone || answered || newerWord || (latest && doneInRun(latest, lesson)) ? null : latest;
  const inWord = published?.inWord || (published ? added && job !== null : added || inCourseNotes);
  const word = published?.inWord ? { path: published.word, missing: published.word === null, restorable: published.word === null && lesson.can_restore_word === true } : added && job?.word ? { path: job.word, missing: false } : courseWord(lesson.course ?? null, input);
  // One run, several lessons: how far the notes go is said of each.
  const half = (job && outcome?.kind === "partWritten" && outcome.halves?.find(({ lectureId }) => lectureId === (lectureIdOfLesson(lesson) ?? lesson.id))) || null;
  const whole = outcome?.kind === "partWritten" && !half;
  const kept = inWord && job !== null && outcome !== null && (!broughtNotes(outcome) || half?.kept === true);
  // A run that ended now knows better than a library read before it.
  const settled = job === null || (job.state !== "running" && (kept || (added && !justEnded(job, input.now))));
  const outdated = (settled && published?.outdated) || null;
  return {
    chip: outdated && !word.missing && !half ? { kind: "notes", status: "OUTDATED" } : job && !kept && !whole ? notesChipOf(job) : { kind: "notes", status: !inWord ? (declined || undone ? "DECLINED" : "NONE") : word.missing ? "COURSE_WORD_MISSING" : "COMPLETED" },
    job,
    kept,
    half,
    undone,
    setBack,
    declined: declined ? { job: outcome?.kind === "awaitingApproval" && latest && lessonsOf(latest).length === 1 ? latest : null } : null,
    outdated,
    toCheck: settled && published?.toCheck === true,
    inWord,
    updatedAt: published?.updatedAt ?? (added && job ? finishedAt : null),
    word,
  };
}

function eventOf(lesson: Pick<LibraryLesson, "event_ids">, dashboard: CaptureDashboard | null): CaptureEvent | undefined {
  return dashboard?.events.find((event) => lesson.event_ids.includes(event.id));
}

type Unrecorded = Pick<LibraryLesson, "date" | "end_override" | "event_ids" | "cancelled">;

/** The lesson has not ended, so having no audio is no news yet. */
export function isAhead(lesson: Unrecorded, { dashboard, now }: Pick<LessonInput, "dashboard" | "now">): boolean {
  return lessonPhase(lessonTimes(lesson, eventOf(lesson, dashboard)), now) === "ahead";
}

/** Recording status of a lesson without audio: "Missed" only once the lesson has ended. */
export function noAudioStatus(lesson: Unrecorded, input: Pick<LessonInput, "dashboard" | "now">): string {
  const { dashboard, now } = input;
  const event = eventOf(lesson, dashboard);
  const live = liveRecording(dashboard);
  if (event && live?.session.event.id === event.id) return liveStatus(live);
  // Its audio is written once the recording has stopped: a minute or more after a long lesson.
  if (dashboard?.running && attempts(dashboard).some((session) => session.status === "EXPORTING" && lesson.event_ids.includes(session.event.id))) return "EXPORTING";
  if (lesson.cancelled || event?.eligibility === "CANCELLED") return "CANCELLED";
  const failed = failedAttempt(lesson.event_ids, dashboard);
  if (failed) return failed.status;
  return { ahead: "SCHEDULED", over: "MISSED", undated: "NONE" }[lessonPhase(lessonTimes(lesson, event), now)];
}

/** The notes are in the course Word and there is no audio or transcript: none is missing. */
export function hasOnlyNotes(notes: Pick<LessonNotes, "inWord"> | null, lesson: LibraryLesson, recordings: readonly LibraryRecording[]): boolean {
  return notes?.inWord === true && recordings.length === 0 && !isTranscribed(lesson, recordings);
}

interface ChipInput {
  lesson: LibraryLesson;
  recordings: readonly LibraryRecording[];
  transcription: QueueJob | null;
  notes: LessonNotes;
  input: Pick<LessonInput, "dashboard" | "now">;
}

function lessonChips({ lesson, recordings, transcription, notes, input }: ChipInput): LessonChips {
  if (hasOnlyNotes(notes, lesson, recordings)) {
    const status = noAudioStatus(lesson, input);
    return { recording: LIVE.has(status) ? { kind: "recording", status } : null, transcript: null, notes: notes.chip };
  }
  const audio = recordings.some(isLocal);
  // Recorded, wherever the file is now: the page says when it has to be downloaded or found.
  const recording: Chip = { kind: "recording", status: audio || (lesson.recording_ids.length > 0 && !lesson.not_recorded) ? "COMPLETED" : noAudioStatus(lesson, input) };
  const transcribed = isTranscribed(lesson, recordings);
  // A lesson with a transcript took place, whatever the day of its file says, and one not recorded missed nothing.
  if ((transcribed && recording.status === "SCHEDULED") || (["MISSED", "FAILED", "INTERRUPTED"].includes(recording.status) && !needsAudio(lesson, recordings))) recording.status = "NONE";
  let transcriptStatus = transcribed ? "COMPLETED" : (transcription?.status ?? recordings.find((r) => r.transcription_status)?.transcription_status ?? "NOT_STARTED");
  if (!transcribed && transcriptStatus === "COMPLETED") transcriptStatus = "NOT_STARTED";
  return {
    recording,
    transcript: { kind: "transcription", status: audio || transcribed ? transcriptStatus : "NOT_STARTED" },
    notes: notes.chip,
  };
}

function eventLesson(id: string, dashboard: CaptureDashboard | null): LibraryLesson | null {
  const parsed = /^([A-Z0-9]+)-L(\d{1,3})$/.exec(id);
  if (!parsed?.[1] || !parsed[2]) return null;
  const code = parsed[1];
  const number = Number(parsed[2]);
  const event = dashboard?.events.find((candidate) => candidate.courseCode === code && candidate.lessonNumber === number);
  if (!event) return null;
  return {
    id,
    course: code,
    number,
    title: event.title,
    date: event.startsAt,
    recording_ids: [],
    transcript_ids: [],
    event_ids: [event.id],
    not_recorded: false,
    hidden: false,
    revision_required: false,
  };
}

/** A page's id is a lecture id (Today, Calendar, jobs) or a registry id (a lesson without a number). */
export function registryLesson(id: string, library: Library | null): LibraryLesson | null {
  const named = (library?.lessons ?? []).filter((candidate) => candidate.id === id || lectureIdOfLesson(candidate) === id);
  // A removed lesson keeps its number: the one in use wins.
  return named.find((candidate) => !candidate.hidden) ?? named[0] ?? null;
}

/** The text the notes are written from, as far as the engine says it: the one chosen, or the one of the audio chosen. */
export function usedTranscript(lesson: Pick<LibraryLesson, "transcript_ids" | "preferred_transcript">, recordings: readonly LibraryRecording[], transcripts: readonly LibraryTranscript[] = []): string | null {
  const { preferred_transcript: preferred, transcript_ids: ids } = lesson;
  if (preferred && ids.includes(preferred)) return preferred;
  if (ids.length < 2) return ids[0] ?? null;
  const heard = recordings.find((recording) => recording.source_selected);
  return transcripts.find((transcript) => ids.includes(transcript.id) && heard !== undefined && transcript.recording_id === heard.id)?.id ?? null;
}

/** Read from the registry, so a lesson the engine would refuse says so before the student asks. */
export function notesBlockOf(lesson: LibraryLesson, library: Library | null): NotesBlock | null {
  if (lesson.revision_required) {
    const recordings = recordingsOf(lesson, library);
    return {
      kind: "confirm",
      from: lesson.review_original ?? null,
      transcripts: (library?.transcripts ?? []).filter((transcript) => lesson.transcript_ids.includes(transcript.id)),
      recording: recordings.find(isLocal) ?? recordings[0] ?? null,
    };
  }
  const lectureId = lectureIdOfLesson(lesson);
  const other = lectureId ? library?.lessons?.find((row) => row.id !== lesson.id && row.revision_required && row.aliases?.includes(`lesson:${lectureId}`)) : undefined;
  return other ? { kind: "elsewhere", lesson: other } : null;
}

/** The lesson where the student settles what the engine refused to write (`LESSON_…`); null for any other refusal. */
export function lessonToOpen(error: unknown, library: Library | null, lectureIds: readonly string[]): string | null {
  const code = refusalCode(error);
  if (code !== "LESSON_NEEDS_REVIEW" && code !== "LESSON_RENUMBERED" && code !== "LESSON_REMOVED") return null;
  for (const id of lectureIds) {
    const lesson = registryLesson(id, library);
    const block = lesson && notesBlockOf(lesson, library);
    // The files are confirmed under the number the lesson has now.
    if (block?.kind === "elsewhere") return lectureIdOfLesson(block.lesson) ?? block.lesson.id;
    if (block || lesson?.hidden) return id;
  }
  return lectureIds[0] ?? null;
}

/** The lectures whose audio is being transcribed now, by a job of this app or by the queue. */
export function transcribingLectures(jobs: readonly Job[], queue: QueueStatus | null, library: Library | null): string[] {
  const running = jobs.filter((job) => job.state === "running" && (job.kind === "transcription" || (job.kind === "lesson" && job.stage === "TRANSCRIBING"))).flatMap((job) => job.lectureIds ?? []);
  const recordings = new Set((queue?.jobs ?? []).filter((job) => TRANSCRIPTION_ACTIVE.has(job.status)).map((job) => job.recording_id));
  const queued = (library?.lessons ?? []).filter((lesson) => !lesson.hidden && lesson.recording_ids.some((id) => recordings.has(id))).flatMap((lesson) => lectureIdOfLesson(lesson) ?? []);
  return [...new Set([...running, ...queued])];
}

/** The last time the student had this lesson transcribed outside the queue (`jobs`: newest first). Without a number, it goes by its recording. */
export function lastTranscriptionOf(id: string | null, recordings: readonly Pick<LibraryRecording, "id">[], jobs: readonly Job[]): Job | null {
  const transcribes = (job: Job) => job.kind === "transcription" || job.kind === "lesson";
  return jobs.find((job) => transcribes(job) && ((id !== null && (job.lectureIds ?? []).includes(id)) || recordings.some((recording) => recording.id === job.request?.recordingId))) ?? null;
}

/** The file is on this computer: it can be played and transcribed. */
export function isLocal(recording: Pick<LibraryRecording, "audio_available">): boolean {
  return recording.audio_available !== false;
}

/** Only a placeholder of the file is here: the engine can bring the rest down. */
export function isInCloud(recording: Pick<LibraryRecording, "audio_available" | "actions">): boolean {
  return !isLocal(recording) && recording.actions?.includes("download") === true;
}

/** Another recording of its lesson was chosen: it does not count, until it is taken back. */
export function isAside(recording: LibraryRecording, recordings: readonly LibraryRecording[]): boolean {
  return !recording.source_excluded && recording.source_selected === false && recordings.some((other) => other.source_selected && !other.source_excluded);
}

const NONE_UNHEARD: Unheard = { ready: [], hearing: [], failed: [], inCloud: [] };

function unheardOf(lesson: LibraryLesson, recordings: readonly LibraryRecording[], { library, queue }: Pick<LessonInput, "library" | "queue">, job: Job | null): Unheard {
  const written = new Set((library?.transcripts ?? []).filter((transcript) => lesson.transcript_ids.includes(transcript.id)).map((transcript) => transcript.recording_id));
  const active = new Set((queue?.jobs ?? []).filter((row) => TRANSCRIPTION_ACTIVE.has(row.status)).map((row) => row.recording_id));
  // Asked for by lesson, it is the chosen one that is heard.
  const heardNow = (recording: LibraryRecording) => job?.kind === "transcription" && !job.request?.again && (job.request?.recordingId ? job.request.recordingId === recording.id : recording.source_selected === true);
  const found: Record<keyof Unheard, LibraryRecording[]> = { ready: [], hearing: [], failed: [], inCloud: [] };
  for (const recording of recordings) {
    const status = recording.transcription_status ?? "NOT_STARTED";
    if (recording.source_excluded || isAside(recording, recordings) || status === "COMPLETED" || written.has(recording.id)) continue;
    if (active.has(recording.id) || ["QUEUED", "RUNNING", "CANCELLING"].includes(status) || heardNow(recording)) found.hearing.push(recording);
    else if (isInCloud(recording)) found.inCloud.push(recording);
    else if (TRANSCRIPTION_PROBLEM.has(status)) found.failed.push(recording);
    else if (status === "NOT_STARTED" && recording.can_transcribe === true && isLocal(recording)) found.ready.push(recording);
  }
  return found;
}

/**
 * One lesson, or `null` when neither the library nor the calendar knows it. `inCourseNotes`
 * says whether a saved copy already holds the lesson (`notes.history`, for engines without `in_course_word`).
 */
export function deriveLesson(pageId: string, input: LessonInput, inCourseNotes = false): LessonDetail | null {
  const known = registryLesson(pageId, input.library);
  const lesson = known ?? eventLesson(pageId, input.dashboard);
  if (!lesson) return null;
  const lectureId = lectureIdOfLesson(lesson);
  const id = lectureId ?? lesson.id;
  const recordings = recordingsOf(lesson, input.library);
  const transcriptions = (input.queue?.jobs ?? []).filter((job) => recordings.some((recording) => recording.id === job.recording_id));
  const transcription = transcriptions.find((job) => TRANSCRIPTION_ACTIVE.has(job.status)) ?? transcriptions[0] ?? null;
  // Here, and not left out of the lesson by the student.
  const usable = recordings.filter((recording) => isLocal(recording) && !recording.source_excluded);
  const preferred =
    usable.find((recording) => recording.id === transcription?.recording_id) ??
    usable.find((recording) => recording.source_selected) ??
    usable[0] ??
    recordings.find((recording) => recording.id === transcription?.recording_id) ??
    recordings.find(isLocal) ??
    recordings[0] ??
    null;
  const transcriptId = usedTranscript(lesson, recordings, input.library?.transcripts) ?? lesson.transcript_ids[0] ?? null;
  const transcript = input.library?.transcripts?.find((candidate) => candidate.id === transcriptId) ?? null;
  const transcribed = isTranscribed(lesson, recordings);
  const sharedNumber = lectureId !== null && (input.library?.lessons ?? []).filter((row) => !row.hidden && lectureIdOfLesson(row) === lectureId).length > 1;
  // The server reads a transcript by lecture id or by recording, never by file: a TXT of its own in
  // a lesson without a number of its own has neither.
  const heard = transcript?.recording_id ?? recordings.find((recording) => recording.transcription_status === "COMPLETED")?.id ?? (transcriptId ? preferred?.id : null);
  const transcriptSource: LessonSource | null = !transcribed ? null : lectureId && !sharedNumber ? { lectureId } : heard ? { recordingId: heard } : null;
  const notes = lessonNotes(lesson, input, inCourseNotes);
  const hasAudio = recordings.some(isLocal);
  // The engine no longer lists a recording whose file is gone; an older one lists it as not available.
  const gone = lesson.audio_missing ? lesson.recording_ids.find((recordingId) => !recordings.some((recording) => recording.id === recordingId)) : recordings.length > 0 && !hasAudio ? recordings[0]?.id : undefined;
  const lostAudio = !hasAudio && !recordings.some(isInCloud) && gone ? gone : null;
  const lastTranscription = lastTranscriptionOf(id, recordings, input.jobs);
  const transcriptionJob = lastTranscription?.state === "running" ? lastTranscription : null;
  // Refused before it touched the audio: the recording has nothing to say about it.
  const refused = lastTranscription?.state === "failed" ? (lastTranscription.refusal ?? null) : null;

  let state: LessonState;
  if (lesson.hidden) state = "removed";
  else if (transcribed) state = "ready";
  // Its audio may still be only where the student took it from.
  else if (transcriptionJob?.kind === "lesson") state = "transcribing";
  else if (hasOnlyNotes(notes, lesson, recordings)) state = "onlyNotes";
  else if (!hasAudio) state = recordings.some(isInCloud) ? "inCloud" : lostAudio ? "lostAudio" : LIVE.has(noAudioStatus(lesson, input)) ? "recording" : "noAudio";
  else if (transcriptionJob || (transcription && TRANSCRIPTION_ACTIVE.has(transcription.status))) state = "transcribing";
  else if (transcription && TRANSCRIPTION_PROBLEM.has(transcription.status)) state = "transcriptProblem";
  else if (usable.length > 1 && !usable.some((recording) => recording.source_selected)) state = "chooseSource";
  // The queue was cleared, or the attempt was made elsewhere.
  else if (TRANSCRIPTION_PROBLEM.has(preferred?.transcription_status ?? "")) state = "transcriptProblem";
  else state = refused ? "transcriptProblem" : "notTranscribed";

  const courseCode = lesson.course ?? null;
  const trouble = state === "transcriptProblem" || state === "notTranscribed" ? (audioTrouble(preferred, transcription) ?? (refused && { code: refused.code, words: refused.message })) : null;
  const chips = lessonChips({ lesson, recordings, transcription, notes, input });
  const setAside = lesson.cancelled ? "cancelled" : lesson.not_recorded && (hasAudio || state === "noAudio") ? "notRecorded" : null;
  return {
    id,
    lectureId,
    registryId: known?.id ?? null,
    title: lesson.title,
    courseCode,
    courseName: courseNameOf(courseCode, input) || lesson.title,
    number: lesson.number ?? null,
    ...lessonTimes(lesson, eventOf(lesson, input.dashboard)),
    recordings,
    trouble,
    recording: preferred,
    lostAudio,
    failed: chips.recording?.status === "FAILED" || chips.recording?.status === "INTERRUPTED" ? failedAttempt(lesson.event_ids, input.dashboard) : null,
    leftOut: hasAudio && usable.length === 0,
    setAside,
    transcriptId,
    transcriptPath: transcript?.path ?? null,
    transcriptSource,
    sharedNumber,
    notesBlock: known ? notesBlockOf(known, input.library) : null,
    transcription,
    transcriptionJob,
    unheard: state === "ready" && setAside === null ? unheardOf(lesson, recordings, input, transcriptionJob) : NONE_UNHEARD,
    state,
    chips: {
      ...chips,
      ...(transcriptionJob && (!transcribed || transcriptionJob.kind === "transcription") ? { transcript: { kind: "transcription" as const, status: "RUNNING" } } : {}),
      // The transcript's own chip says that it is being heard.
      ...(chips.notes.kind === "transcription" ? { notes: { kind: "notes" as const, status: notes.inWord ? "COMPLETED" : "NONE" } } : {}),
    },
    notes,
  };
}

/** The highest lesson number the engine writes notes for. */
const LAST_NUMBER = 99;
/** Nothing was wrong with the audio or with this computer: the same attempt can go well. */
const JUST_STOPPED = new Set(["INTERRUPTED", "JOB_INTERRUPTED", "ENGINE_TIMEOUT"]);

/** `lesson.process` can take this lesson from its audio to the course Word: all it lacks is a transcript that nothing prevents. */
export function canProcess(lesson: LessonDetail): boolean {
  // The queue may have forgotten the attempt, or remember an earlier one that went well.
  const ended = lesson.trouble ? [lesson.trouble.code] : [lesson.transcription?.status, lesson.recording?.transcription_status];
  const open = lesson.state === "notTranscribed" ? lesson.trouble === null : lesson.state === "transcriptProblem" && ended.some((code) => JUST_STOPPED.has(code ?? ""));
  if (!open || !lesson.lectureId || (lesson.number ?? 0) > LAST_NUMBER || lesson.sharedNumber || lesson.notesBlock || lesson.setAside || lesson.leftOut) return false;
  // With its notes in the Word the engine has nothing to hear the audio for.
  return !lesson.notes.inWord && lesson.notes.undone === null && lesson.notes.declined === null;
}

/** Its audio is here and was heard: the student can have it heard once more, for example after correcting the language of the course. */
export function canTranscribeAgain(lesson: LessonDetail): boolean {
  const { recording, transcription } = lesson;
  if (lesson.state !== "ready" || lesson.notesBlock || lesson.leftOut || !recording || !isLocal(recording) || recording.transcription_status !== "COMPLETED") return false;
  return lesson.transcriptionJob === null && !(transcription && TRANSCRIPTION_ACTIVE.has(transcription.status)) && lessonSource(lesson) !== null;
}

/**
 * What `transcription.run` is asked for: the lecture id, or the recording of a lesson without a
 * number of its own. Null when there is neither.
 */
export function lessonSource(lesson: LessonDetail, recording = lesson.recording): LessonSource | null {
  if (lesson.lectureId && !lesson.sharedNumber) return { lectureId: lesson.lectureId };
  return recording ? { recordingId: recording.id } : null;
}

/** The title, when it says more than the course name and "Lesson 7" already on the page. */
export function ownTitle(lesson: Pick<LessonDetail, "title" | "courseName" | "number">): string | null {
  const title = lesson.title.trim();
  if (!title || title === lesson.courseName || (lesson.number !== null && /^(lezione|lesson)\s+\d+$/i.test(title))) return null;
  return title;
}

// ---------------------------------------------------------------------------------------------
// Transcript search
// ---------------------------------------------------------------------------------------------

export interface Match {
  segment: number;
  /** Character offsets in the original text, end exclusive. */
  start: number;
  end: number;
}

/** Lower-case, accent-free text plus a map from each folded character to its original index. */
export function fold(text: string): { folded: string; map: number[] } {
  let folded = "";
  const map: number[] = [];
  let index = 0;
  for (const char of text) {
    const plain = char.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
    for (const piece of plain) {
      folded += piece;
      map.push(index);
    }
    index += char.length;
  }
  return { folded, map };
}

// ---------------------------------------------------------------------------------------------
// Transcript text (`library.transcript`)
// ---------------------------------------------------------------------------------------------

/** One transcript line; `start_seconds` is null for a line without a timestamp (a plain TXT). */
export interface TranscriptSegment {
  readonly start_seconds: number | null;
  readonly end_seconds: number | null;
  readonly speaker: string | null;
  readonly text: string;
  /** The speech engine marked the passage as uncertain (`[passaggio incerto]`). */
  readonly uncertain: boolean;
}

const TIMED_LINE = /^\[(\d{1,3}:\d{2}:\d{2})\s*[–-]\s*(\d{1,3}:\d{2}:\d{2})\]\s*(.*)$/u;
const SPEAKER = /^([^:[\]]{1,60}?)( \[passaggio incerto\])?:\s(.*)$/u;

function clockSeconds(value: string): number {
  return value.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

/**
 * Lines of the transcript TXT that MyNotes writes (asr.write_transcript_text:
 * `[00:01:02–00:01:09] SPEAKER: text`), or of any plain text, as segments. Empty lines are
 * dropped; header lines and plain text keep no timestamp.
 */
export function parseTranscript(text: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const timed = TIMED_LINE.exec(line);
    if (!timed) {
      segments.push({ start_seconds: null, end_seconds: null, speaker: null, text: line, uncertain: false });
      continue;
    }
    const [, start = "0:00:00", end = "0:00:00", rest = ""] = timed;
    const spoken = SPEAKER.exec(rest);
    const speaker = spoken?.[1]?.trim() ?? null;
    segments.push({
      start_seconds: clockSeconds(start),
      end_seconds: clockSeconds(end),
      speaker: speaker && speaker !== "UNKNOWN" ? speaker : null,
      text: spoken ? (spoken[3] ?? "") : rest,
      uncertain: Boolean(spoken?.[2]),
    });
  }
  return segments;
}

/** Every match of `query` across the segments, in reading order (case- and accent-insensitive). */
export function findMatches(segments: readonly Pick<TranscriptSegment, "text">[], query: string): Match[] {
  const needle = fold(query.trim()).folded;
  if (needle.length < 2) return [];
  const matches: Match[] = [];
  segments.forEach((segment, segmentIndex) => {
    const { folded, map } = fold(segment.text);
    let from = folded.indexOf(needle);
    while (from !== -1) {
      const last = map[from + needle.length - 1];
      const first = map[from];
      if (first !== undefined && last !== undefined) {
        const lastChar = segment.text.codePointAt(last) ?? 0;
        matches.push({ segment: segmentIndex, start: first, end: last + (lastChar > 0xffff ? 2 : 1) });
      }
      from = folded.indexOf(needle, from + needle.length);
    }
  });
  return matches;
}

/** Next (`+1`) or previous (`-1`) match, wrapping around; `-1` when there is none. */
export function stepMatch(current: number, count: number, direction: 1 | -1): number {
  if (count === 0) return -1;
  if (current < 0) return direction === 1 ? 0 : count - 1;
  return (current + direction + count) % count;
}

export interface TextPart {
  text: string;
  /** Index of the match in the global list, or null for plain text. */
  match: number | null;
}

/** Split one segment's text into plain and highlighted parts. */
export function highlightParts(text: string, matches: readonly Match[], segment: number): TextPart[] {
  const parts: TextPart[] = [];
  let cursor = 0;
  matches.forEach((match, index) => {
    if (match.segment !== segment || match.start < cursor) return;
    if (match.start > cursor) parts.push({ text: text.slice(cursor, match.start), match: null });
    parts.push({ text: text.slice(match.start, match.end), match: index });
    cursor = match.end;
  });
  if (cursor < text.length || parts.length === 0) parts.push({ text: text.slice(cursor), match: null });
  return parts;
}

/** Index of the segment playing at `position` seconds (the last one that started), or -1. */
export function activeSegment(segments: readonly Pick<TranscriptSegment, "start_seconds">[], position: number): number {
  let active = -1;
  for (let index = 0; index < segments.length; index += 1) {
    const start = segments[index]?.start_seconds;
    if (start === null || start === undefined) continue; // A line without a timestamp never plays.
    if (start <= position + 0.25) active = index;
    else break;
  }
  return active;
}

// ---------------------------------------------------------------------------------------------
// Audio player
// ---------------------------------------------------------------------------------------------

export const SKIP_SECONDS = 15;
export const RATES = [1, 1.5, 2] as const;
export type Rate = (typeof RATES)[number];

export interface PlayerState {
  position: number;
  duration: number;
  playing: boolean;
  rate: Rate;
}

export type PlayerAction =
  | { type: "toggle" }
  | { type: "pause" }
  | { type: "seek"; to: number }
  | { type: "skip"; by: number }
  | { type: "rate"; rate: Rate }
  /** Time reported by the audio element (or the simulated clock). */
  | { type: "tick"; position: number }
  | { type: "duration"; duration: number }
  | { type: "ended" };

export function initialPlayer(duration: number): PlayerState {
  return { position: 0, duration: Math.max(0, duration), playing: false, rate: 1 };
}

const clampTo = (value: number, duration: number) => Math.min(Math.max(0, value), duration > 0 ? duration : Number.POSITIVE_INFINITY);

export function playerReducer(state: PlayerState, action: PlayerAction): PlayerState {
  switch (action.type) {
    case "toggle":
      if (!state.playing && state.duration > 0 && state.position >= state.duration) return { ...state, position: 0, playing: true };
      return { ...state, playing: !state.playing };
    case "pause":
      return state.playing ? { ...state, playing: false } : state;
    case "seek":
      return { ...state, position: clampTo(action.to, state.duration) };
    case "skip":
      return { ...state, position: clampTo(state.position + action.by, state.duration) };
    case "rate":
      return { ...state, rate: action.rate };
    case "tick": {
      const position = clampTo(action.position, state.duration);
      if (state.duration > 0 && position >= state.duration) return { ...state, position: state.duration, playing: false };
      return { ...state, position };
    }
    case "duration":
      return { ...state, duration: Math.max(0, action.duration), position: clampTo(state.position, action.duration) };
    case "ended":
      return { ...state, position: state.duration, playing: false };
  }
}

/** Space plays or pauses, ←/→ jump 15 s (UX-SPEC §3). Other keys are not the player's. */
export function playerKey(key: string): PlayerAction | null {
  if (key === " " || key === "Spacebar") return { type: "toggle" };
  if (key === "ArrowLeft") return { type: "skip", by: -SKIP_SECONDS };
  if (key === "ArrowRight") return { type: "skip", by: SKIP_SECONDS };
  return null;
}

/** Keys typed into a field, or pressed on a control that handles them, stay with that control. */
export function keyBelongsToControl(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  const role = target.getAttribute("role");
  if (role === "radio" || role === "slider" || role === "spinbutton" || role === "menuitem" || role === "switch") return true;
  return key === " " && (tag === "BUTTON" || tag === "A");
}
