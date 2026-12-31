/**
 * Zod schemas for every RPC method and notification the app uses (protocol 1).
 *
 * Rules:
 * - Shapes follow the real backend: `capture dashboard --json` (camelCase, capture_dashboard.py),
 *   `transcription-queue status|library --json` (snake_case, transcription_queue.py),
 *   `config show --json`, `batch-status --json` (batch_recovery.py).
 * - Objects are `z.looseObject`: fields the app does not model pass through untouched, so a
 *   newer backend never breaks parsing. Status values stay `z.string()` for the same reason;
 *   the UI maps the statuses it knows (see components/StatusChip/statusMap.ts).
 * - CLI-backed methods answer `{ exitCode, data }`, because exit codes 1–3 can still carry JSON.
 *
 * To add a method: add its params and result here, say in outcome.ts whether it only reads or
 * which statuses mean it did its work, add a fixture `tests/fixtures/rpc/<method>.json`, then call
 * it with `rpc.call("<method>", params)`. An answer that is not "done" throws (`RpcCode.NotDone`).
 */
import { z } from "zod";

const str = z.string();
const optStr = z.string().nullable().optional();
const optNum = z.number().nullable().optional();
const optBool = z.boolean().nullable().optional();

/** `{ exitCode, data }` envelope of every CLI-backed method. */
export function cli<T extends z.ZodType>(data: T) {
  return z.object({ exitCode: z.number().int(), data });
}

/** A watch topic's snapshot (`watch.subscribe`, `<topic>.changed`); `data` is null with `error`. */
export function snapshot<T extends z.ZodType>(data: T) {
  return z.looseObject({ topic: str, hash: str, data: data.nullable(), error: z.unknown().optional() });
}

// ---------------------------------------------------------------------------------------------
// system, session, watch
// ---------------------------------------------------------------------------------------------

export const helloSchema = z.looseObject({
  protocol: z.number().int(),
  methods: z.array(str).optional(),
  versions: z.looseObject({}).optional(),
  platform: str.optional(),
});

export const sessionSchema = z.looseObject({ sessionId: str });

// ---------------------------------------------------------------------------------------------
// capture (camelCase, capture_dashboard.dashboard)
// ---------------------------------------------------------------------------------------------

/** What the engine says of a recording, in Italian; `code` has the same words in English (`i18n/engine.en.ts`). */
const saidOfRecording = z.looseObject({ code: str, message: str });

export const captureSessionSchema = z.looseObject({
  id: str,
  event: z.looseObject({
    id: str,
    /** The calendar it comes from; `manual`: the student started it. `special`: a lesson added by hand, which the recorder starts. */
    sourceID: optStr,
    courseCode: optStr,
    lessonNumber: optNum,
    title: optStr,
  }),
  /** PENDING · RECORDING · EXPORTING · COMPLETED · PARTIAL · EXISTING · FAILED · MISSED · INTERRUPTED */
  status: str,
  outputPath: optStr,
  actualStart: optStr,
  /** A trial of the microphone, of no lesson. */
  isTest: z.boolean().optional(),
  /** Why it failed, as far as its recorder said. `audioSaved`: some of its audio is still on the computer. */
  failure: saidOfRecording.extend({ audioSaved: z.boolean() }).nullable().optional(),
});

export const captureRuntimeSchema = z.looseObject({
  recording: optBool,
  exporting: optBool,
  /** AUTHORIZED · DENIED · RESTRICTED · NOT_DETERMINED */
  microphonePermission: optStr,
  title: optStr,
  detail: optStr,
  currentSession: captureSessionSchema.nullable().optional(),
  /** The attempt that lost its microphone and is tried again by itself; older recorders do not say it. */
  waitingSession: captureSessionSchema.nullable().optional(),
  sessions: z.array(captureSessionSchema).optional(),
  scheduleIssues: z.array(str).optional(),
  blockedEvents: z.record(str, str).optional(),
});

export const captureEventSchema = z.looseObject({
  id: str,
  sourceID: str,
  courseCode: z.string().nullable(),
  lessonNumber: z.number().int().nullable(),
  title: str,
  startsAt: str,
  endsAt: str,
  recordAt: str.optional(),
  stopAt: str.optional(),
  timezone: str,
  /** SCHEDULED · CONFLICT · NEEDS_REVIEW · CANCELLED */
  eligibility: str,
  reason: str,
  reasonCode: str.optional(),
  localChanges: z.boolean(),
  recordingEnabled: z.boolean(),
  sourceEligibility: str,
  special: z.boolean(),
  recordingID: str.optional(),
});

/** What a calendar still has to come, by name (the number of a lesson is not part of it): most frequent first. */
const calendarTitleSchema = z.looseObject({
  title: str,
  courseCode: str.nullable(),
  count: z.number(),
  /** How many of them are recorded. */
  records: z.number(),
  /** The first that is recorded, or the first when none is. */
  next: str,
  eventIDs: z.array(str),
});

export const captureSourceSchema = z.looseObject({
  sourceID: str,
  label: str,
  host: str,
  timezone: str,
  lastSuccess: optStr,
  nextAttempt: optStr,
  error: optStr,
  code: optStr,
  message: optStr,
  retryable: optBool,
  suggestedAction: optStr,
  /**
   * `exact`: said of a whole name; without a course, what has that name is not a lesson.
   * `search`: words looked for in the titles (`capture.addSearch`): what has them is of the course.
   */
  mappings: z.array(z.looseObject({ match: str, courseCode: str.nullable(), firstLesson: optNum, exact: optBool, search: optBool })),
  importMode: optStr,
  /** The student said what is recorded of it. */
  modeChosen: optBool,
  titles: z.array(calendarTitleSchema).optional(),
  summary: z
    .looseObject({
      imported: z.number(),
      recognizedCourses: z.number(),
      pending: z.number(),
      excluded: z.number(),
      /** What is not in the calendar of MyNotes, and why. */
      issues: z.array(z.looseObject({ title: str, code: optStr, reason: str, startsAt: optStr, repeats: z.boolean().optional() })).optional(),
    })
    .nullable()
    .optional(),
});

export const captureCourseSchema = z.looseObject({ code: str, name: str, contextPending: optBool });

export const captureDashboardSchema = z.looseObject({
  schemaVersion: z.literal(1),
  configured: z.boolean(),
  enabled: z.boolean(),
  paused: z.boolean(),
  running: z.boolean().nullable(),
  processCheck: str,
  runtime: captureRuntimeSchema,
  sources: z.array(captureSourceSchema),
  events: z.array(captureEventSchema),
  courses: z.array(captureCourseSchema),
  responses: z.array(z.looseObject({ requestID: str, status: str, message: optStr })).optional(),
  refreshHours: z.number(),
  recordBeforeSeconds: z.number(),
  recordAfterSeconds: z.number(),
  outputDirectory: optStr,
  standaloneSupported: optBool,
  calendarRecordingsSupported: optBool,
});

export const captureActionSchema = z.looseObject({ status: str, requestID: optStr, message: optStr });

// ---------------------------------------------------------------------------------------------
// transcription queue and library (snake_case, transcription_queue.py)
// ---------------------------------------------------------------------------------------------

export const queueJobSchema = z.looseObject({
  id: str,
  created_at: optStr,
  recording_id: str,
  title: str,
  course_code: optStr,
  source_present: optBool,
  /** QUEUED · RUNNING · CANCELLING · COMPLETED · FAILED · INTERRUPTED · NEEDS_REVIEW · OUTDATED · WAITING */
  status: str,
  /** Italian, ready to show, with an engine that gives `error_code` too (null when the sentence says it all); technical otherwise. */
  error: optStr,
  error_code: optStr,
  phase: optStr,
  elapsed_seconds: optNum,
  actions: z.array(str).optional(),
  /** `PENDING`: transcribed, but the TXT or the audio is not in the library folder yet. */
  archive_status: optStr,
  queue_position: optNum,
  review_summary: optStr,
});

export const queueStatusSchema = z.looseObject({
  status: str.optional(),
  parallel: z.number().int(),
  paused: z.boolean(),
  ui_open: z.boolean(),
  jobs: z.array(queueJobSchema),
  wait_reason: optStr,
  /** Why nothing starts: `PAUSED`, `WINDOW_CLOSED`, `BUSY`, `AUDIO_NOT_HERE`, `MEMORY`, `DISK_FULL`, `FOLDER_AWAY`, `ENGINE_MISSING`. */
  wait_code: optStr,
  activity_counts: z.record(str, z.number()).optional(),
  history_events: z.array(z.looseObject({ id: str })).optional(),
});

/** `message` is Italian, ready to show; `cause` is the stable code of a transcription that failed. */
const recordingNotes = z.array(z.looseObject({ code: optStr, message: optStr, cause: optStr })).nullable().optional();

export const libraryRecordingSchema = z.looseObject({
  id: str,
  path: str,
  title: str,
  status: str,
  course_code: optStr,
  lecture_id: optStr,
  duration: optNum,
  created_at: str,
  recorded_at: optStr,
  transcription_status: optStr,
  can_transcribe: optBool,
  audio_available: optBool,
  association_state: optStr,
  origin: optStr,
  /** The name the file had; the copy MyNotes keeps can carry a code (rpc/lessons.ts `recordingFile`). */
  original_name: optStr,
  archive_status: optStr,
  /** The student left it out of the lesson. */
  source_excluded: optBool,
  /** The one its lesson uses, when it has several. */
  source_selected: optBool,
  /** What the engine offers for it now; `download`: the audio is only a cloud placeholder. */
  actions: z.array(str).optional(),
  warnings: recordingNotes,
  /** Why it cannot be used yet. */
  blocking_reasons: recordingNotes,
});

export const libraryTranscriptSchema = z.looseObject({
  id: str,
  path: str,
  title: str,
  status: str,
  course_code: optStr,
  recording_id: optStr,
  lecture_id: optStr,
  created_at: str,
  /** Made by joining others: their titles, in order. */
  parts_titles: z.array(str).optional(),
});

/**
 * `library.importTranscript`: the text of the student's own file, copied into a lesson. `CONFLICT`: the
 * lesson has another text (`existing`) or its notes (`in_course_word`), and nothing was written.
 */
export const transcriptImportSchema = z.looseObject({
  status: str,
  lecture_id: optStr,
  duplicate: optBool,
  existing: z.array(libraryTranscriptSchema).optional(),
  in_course_word: optBool,
  /** With `join`: the titles, in the order of the joined text. */
  parts: z.array(str).optional(),
  message: optStr,
});

/** `change`: new · changed · gone; `role: "transcript"` marks the text of the lesson. */
const changedFiles = z.array(z.looseObject({ name: str, change: str, role: optStr })).nullable().optional();

/** One row of the lesson registry (lesson_registry.snapshot). Dates and ids: rpc/lessons.ts. */
export const libraryLessonSchema = z.looseObject({
  /** `lesson-<hex>`, never `COURSE-LNN`. */
  id: str,
  course: optStr,
  number: optNum,
  title: str,
  /** Start with its offset: `2026-12-23T21:32:39+00:00`. */
  date: optStr,
  /** End saved by a local edit; otherwise it is the calendar event's. */
  end_override: optStr,
  /** Set on a hidden row whose files and number went to another lesson: nothing to restore. */
  merged_into: optStr,
  /** Created by hand, so it stays a lesson even without files or a calendar event. */
  manual: optBool,
  recording_ids: z.array(str),
  transcript_ids: z.array(str),
  event_ids: z.array(str),
  not_recorded: z.boolean(),
  hidden: z.boolean(),
  /**
   * The lesson's number changed under files made for the old one: the engine writes no notes until
   * `review-sources` says which transcript, or recording, is right for the number it has now.
   */
  revision_required: z.boolean(),
  /** `event:…`, `audio:…` and, after a new number, `lesson:STAT-L07` for the one it had. */
  aliases: z.array(str).optional(),
  /** The text the student chose among several; absent when nobody had to. */
  preferred_transcript: optStr,
  /** The number its files were made for, while `revision_required`. */
  review_original: optNum,
  /**
   * Whether the lesson's notes are in the course Word now, whoever put them there: this app, another
   * one or the assistant. Absent from engines that do not say (rpc/lessons.ts `publishedNotes`).
   */
  in_course_word: optBool,
  /** When they were written, `2026-12-24T07:55:12Z`; null when the engine does not know. */
  notes_updated_at: optStr,
  /** The course Word that has them; null while the file is not where MyNotes left it. */
  course_word: optStr,
  /** The Word is gone, and MyNotes has what it takes to put it back (`course.restoreWord`). */
  can_restore_word: optBool,
  /** They were written before the files of the lesson changed: the same judgement as `rewritten` in a plan. */
  notes_outdated: z.looseObject({ reason: optStr, files: changedFiles }).nullable().optional(),
  /** A file changed and nobody has compared it yet (`notes.plan` does): not outdated, as far as anyone knows. */
  notes_to_check: optBool,
  /** The student said no to the notes it has now: ready and paid for, and not in the Word, which may have an earlier version. */
  notes_declined: optBool,
  /** Marked as cancelled, here or elsewhere: the engine neither records nor transcribes it. Absent when it never was. */
  cancelled: optBool,
  /** It had a recording whose file is gone: that one is in `recording_ids`, and no longer in `recordings`. */
  audio_missing: optBool,
});

export const librarySchema = z.looseObject({
  lessons: z.array(libraryLessonSchema).optional(),
  recordings: z.array(libraryRecordingSchema),
  transcripts: z.array(libraryTranscriptSchema).optional(),
  folder: optStr,
  folder_configured: optBool,
  /** Linked folders that cannot be read now (a disk that is not connected): their recordings may be missing here. `message` is in Italian.
   *  With `links`, the folder is there: these recordings in it are only links to other files, which the engine never follows. */
  unavailable: z.array(z.looseObject({ folder: str, message: str, links: z.looseObject({ names: z.array(str), more: z.number() }).optional() })).optional(),
});

// ---------------------------------------------------------------------------------------------
// configuration, doctor, providers, setup
// ---------------------------------------------------------------------------------------------

const roleSchema = z.looseObject({ provider: optStr }).nullable().optional();
/** A course's notebook and its Word (`handout`); an empty string while there is none. */
const notePair = z.looseObject({ personal_notes: optStr, handout: optStr });

export const configSchema = z.looseObject({
  onboarding: z.looseObject({
    status: str,
    /** personal · paths · courses · style · providers (configuration.ONBOARDING_GROUPS) */
    completed_groups: z.array(str),
    next_group: optStr,
  }),
  personal: z.looseObject({ interface_language: optStr, background: optStr }).optional(),
  courses: z.array(z.looseObject({ code: str, name: str, notes_language: optStr, files: notePair.nullable().optional() })).optional(),
  providers: z
    .looseObject({
      default: optStr,
      /** An activity's own agent; without one it uses `default` (rpc/courses.ts roleProvider). */
      roles: z.looseObject({ chat: roleSchema, notes: roleSchema }).optional(),
    })
    .optional(),
  /** By course code, computed on every read: what `course.edit` takes as `expectedRevision`. */
  courseRevisions: z.record(str, str).optional(),
  /** By course code: whether the folder of the course (`folders.materials`) is there, as of this read. */
  courseFolderExists: z.record(str, z.boolean()).optional(),
  /** By course code: false while the linked Word is only a name, before the first notes. */
  courseWordExists: z.record(str, z.boolean()).optional(),
  /** By course code: Word or LibreOffice has the linked Word open, as of this read. */
  courseWordOpen: z.record(str, z.boolean()).optional(),
  ingestion: z.looseObject({ audio_extensions: z.array(str).optional() }).optional(),
});

export const doctorSchema = z.looseObject({
  status: optStr,
  checks: z.record(str, z.looseObject({ status: str, message: optStr })),
});

/** missing · incompatible · login_required · unverified · ready */
export const providerStatusSchema = z.looseObject({
  provider: str,
  status: str,
  version: optStr,
  /** Its last good answer, in any app. Null: none on record. Absent: an older engine. */
  last_success_at: optStr,
  /** The official page of its command-line program, and the line that installs it on this system. */
  install_url: optStr,
  install_command: optStr,
  /** The line that updates the program that is there. Absent: an older engine. */
  update_command: optStr,
});

export const setupStatusSchema = z.looseObject({
  /** idle · running · paused · failed · complete */
  state: str,
  stage: optStr,
  title: optStr,
  bytesDone: optNum,
  bytesTotal: optNum,
  lastDataAt: optStr,
  /** What the setup is doing with a component: prepare · download · retry · verify. */
  phase: optStr,
  /** For the log: the screen says `reason` in the student's words. */
  error: optStr,
  /** Why it is `idle` or `failed`: a refusal of `setup_run` or a code of `setup_runtime.py`. */
  reason: optStr,
  /** An update (`ENGINE_OUTDATED`): MyNotes on this computer, and the version this app needs. */
  installed: optStr,
  needed: optStr,
  platform: optStr,
});

/**
 * NEWER · CURRENT · UNKNOWN (offline, or GitHub did not answer). With NEWER: `version`, `notes` (its release page),
 * `url` (the file for this computer; on Linux the release page) and `canInstall`: the app downloads and opens it itself.
 */
export const updateCheckSchema = z.looseObject({ status: str, current: str, version: optStr, notes: optStr, url: optStr, canInstall: optBool });

// ---------------------------------------------------------------------------------------------
// notes and jobs
// ---------------------------------------------------------------------------------------------

/** One entry of `batch-status --json` lessons. */
export const batchLessonSchema = z.looseObject({
  lecture_id: str,
  content_validated: z.boolean(),
  /** The lesson's own Word. Not what `notes.publish` takes: that is the course's (`publication.candidate`). */
  word_candidate: optStr,
  status: str,
});

export const batchStatusSchema = z.looseObject({
  batch_id: str,
  status: str,
  lessons: z.array(batchLessonSchema),
  /** The saved `notes.run` of this batch: what its job answered. */
  notes_request: z.looseObject({ status: str, publication: z.looseObject({ candidate: optStr }).nullable().optional() }).nullable().optional(),
  problem: z.unknown().optional(),
  warnings: z.array(z.unknown()).optional(),
});

const lectureIds = z.array(str).nullable().optional();
/**
 * What a request leaves out, the same in a plan and in the result of a run (docs/SERVE.md): what is in
 * the Word already, what is there but is written again and why, and the answers that were already paid for.
 */
const notesScope = {
  requested_lectures: lectureIds,
  already_in_word: lectureIds,
  /** `reason` names the files in Italian; `files[].change`: new · changed · gone. */
  rewritten: z.array(z.looseObject({ lecture_id: str, code: optStr, reason: optStr, was: optStr, files: changedFiles })).nullable().optional(),
  /** For the student to know before starting: `reason` in Italian. */
  warnings: z.array(z.unknown()).nullable().optional(),
  /** Left out too, though a file of theirs may say something else. `change`: unsure (no text to compare) · unreadable. */
  not_compared: z.array(z.looseObject({ lecture_id: str, reason: optStr, files: changedFiles })).nullable().optional(),
  /** `outdated`: written before the files of the lesson changed; paid for, so they go in the Word as they are. */
  saved_work: z.array(z.looseObject({ batch_id: optStr, lectures: z.array(str), answer_saved: optBool, outdated: z.array(z.looseObject({ lecture_id: str, reason: optStr, files: changedFiles })).nullable().optional() })).nullable().optional(),
  /** Lessons whose notes stop before the end of the lesson. `kept`: the course Word still has the fuller version of before. */
  incomplete: z.array(z.looseObject({ lecture_id: str, code: optStr, reason: optStr, next: optStr, cost: optStr, kept: optBool })).nullable().optional(),
};
/** The part of a run's answer that says what it did with each lesson. `reused`: nothing was written. */
export const notesRunScopeSchema = z.looseObject({
  ...notesScope,
  lectures: lectureIds,
  reused: optBool,
  /** Lessons of the run that got no notes from it, with the reason: the agent left them out, or a newer run wrote them. */
  unwritten: z.record(str, z.unknown()).nullable().optional(),
});

/** `notes --plan-only`: what is ready for these lessons, without writing anything. */
export const notesPlanSchema = z.looseObject({
  /**
   * PLANNED; NEEDS_PREPARATION while the files of a lesson are not gathered yet, which is where
   * every first generation starts (`notes.run` gathers them); NEEDS_SELECTION.
   */
  status: str,
  /** By lecture id, once gathered: `sources` maps each file's path (transcript included) to its hash. */
  sources: z.record(str, z.looseObject({ sources: z.record(str, str).optional() })).optional(),
  /** `code` NOT_READ_YET means nothing to do; the others keep the notes from starting, and `reason` says why. */
  lessons_needing_preparation: z
    .array(z.looseObject({ lecture_id: str, code: optStr, reason: optStr, materials: z.array(str).nullable().optional(), personal_notes: optStr }))
    .optional(),
  ...notesScope,
  /** What would write them: the saved settings, or those of the batch that is resumed. */
  requested_model: z.looseObject({ provider: str, model: str, effort: optStr }).nullable().optional(),
  /** How many times the run would call the agent: once for each lesson. An older engine does not say. */
  requests: optNum,
});

/** `{exitCode, data}` of the command a job ran (`job.finished.result`, `Job.result`). */
export const jobResultSchema = z.looseObject({ exitCode: z.number().int().nullable().optional(), data: z.unknown().optional() });

/**
 * Job record as the server sends it (`job.get`, `job.list`, `job.wait`, `job.cancel`,
 * serve_jobs.Job.public). Times are epoch seconds; `lastProgress` is the last `job.progress`.
 */
export const jobRecordSchema = z.looseObject({
  id: str,
  method: str,
  params: z.record(str, z.unknown()).nullable().optional(),
  /** RUNNING · COMPLETED · FAILED · CANCELLED · INTERRUPTED */
  state: str,
  pid: optNum,
  startedAt: z.number(),
  finishedAt: optNum,
  exitCode: optNum,
  result: jobResultSchema.nullable().optional(),
  error: z.unknown().optional(),
  lastProgress: z.looseObject({ stage: str }).nullable().optional(),
  cancelRequested: optBool,
  resumeHint: z.looseObject({ method: str, params: z.record(str, z.unknown()).optional() }).nullable().optional(),
  stop: z.unknown().optional(),
});

/** What a job method answers at once: `{jobId, job}`. */
export const jobRefSchema = z.looseObject({ jobId: str, job: jobRecordSchema.optional() });

export const jobListSchema = z.looseObject({ jobs: z.array(jobRecordSchema) });

/**
 * Why a notes run stopped and what going on takes, in the engine's words (notes_outcome.py): `next` is
 * resume · regenerate · wait, `cost` is free · one_request. A code nobody knows keeps its `message`.
 */
export const notesStopSchema = z.looseObject({ code: str, next: optStr, cost: optStr, message: optStr, batch_id: optStr, lectures: z.array(str).nullable().optional(), can_restore: optBool, retry_at: optStr,
  /** Of a request for several lessons: where it stopped, what it had already written, and what `next` costs for all of `lectures`. */
  lecture_id: optStr, written: z.array(str).nullable().optional(), requests: optNum });

/**
 * The app's view of a job, built from a record or the notifications by `toJob` (rpc/jobs.ts):
 * features read `kind`, lower-case `state`, ISO times, the course and lessons it covers, and
 * the command's outcome (`result.status`: COMPLETED, AWAITING_APPROVAL, PAUSED_QUOTA, …).
 */
export const jobSchema = z.looseObject({
  jobId: str,
  /** notes · transcription · lesson · setup · login · … (from the method) */
  kind: str,
  /** running · succeeded · failed · cancelled · interrupted */
  state: str,
  stage: optStr,
  detail: optStr,
  startedAt: str,
  finishedAt: optStr,
  stageStartedAt: optStr,
  /** The lesson being written now, of the ones asked for together. */
  chain: z.object({ lectureId: str, position: z.number(), total: z.number() }).nullable().optional(),
  /** Of a download: bytes, or files while it unpacks them. */
  progress: z.object({ done: z.number(), total: z.number() }).nullable().optional(),
  courseCode: optStr,
  lectureIds: z.array(str).optional(),
  batchId: optStr,
  exitCode: optNum,
  /** The course Word a notes run left for approval; for a `publish` job, the one it was given. */
  candidate: optStr,
  /** The course Word the run put its notes in; none while they wait for approval. */
  word: optStr,
  result: z.looseObject({ status: str }).nullable().optional(),
  /** Set by the engine for every notes run that did not finish. */
  stop: notesStopSchema.nullable().optional(),
  /** The command refused, before or instead of an answer: the engine's code and its sentence, in Italian. */
  refusal: z.object({ code: str, message: str }).nullable().optional(),
  /** What the method was asked, to ask it again. */
  request: z.record(str, z.unknown()).optional(),
  /** The Words changed on request since it ended (an undo, a restore): only the library tells what they have. */
  settled: z.boolean().optional(),
});

// ---------------------------------------------------------------------------------------------
// onboarding, courses, style, preferences
// ---------------------------------------------------------------------------------------------

export const providerIdSchema = z.enum(["claude", "codex", "agy"]);

/** `setup.status` plus the fields the onboarding header and checklist read (installer.rs). */
export const setupDetailSchema = setupStatusSchema.extend({
  overallDone: optNum,
  overallTotal: optNum,
  components: z
    .array(z.looseObject({ id: str, title: str, state: str, bytesDone: optNum, bytesTotal: optNum }))
    .optional(),
});

export const modelSelectionSchema = z.looseObject({ provider: str, model: str, effort: str });

/** `preferences --show` (preferences._model_preferences_snapshot). */
export const modelPreferencesSchema = z.looseObject({
  /** `provider` is null until one is chosen (a fresh workspace). */
  default: modelSelectionSchema.extend({ provider: str.nullable() }),
  overrides: z.looseObject({ chat: modelSelectionSchema.nullable().optional(), notes: modelSelectionSchema.nullable().optional() }),
  effective: z.looseObject({}).optional(),
  language: str,
  revision: str,
});

export const modelChoiceSchema = z.looseObject({
  id: str,
  model: str,
  provider: str,
  label: str,
  default_effort: optStr,
  supported_efforts: z.array(str),
  /** listed · cached · provider_default · assumed · saved_unavailable */
  availability: str,
  selectable: z.boolean(),
});

/** `models --provider X --json [--refresh]` (models.catalog). */
export const modelCatalogSchema = z.looseObject({
  provider: str,
  choices: z.array(modelChoiceSchema),
  /** What MyNotes proposes for this agent, until the student chooses: `default_preset` is the id of one of `presets`. */
  presets: z.array(z.looseObject({ id: str, model: str, default_effort: optStr })).nullable().optional(),
  default_preset: optStr,
  /** ready · stale · no_catalog · error · … */
  status: str,
  message: optStr,
  fetched_at: optStr,
});

/** `doctor --json` checks carry an `action` (onboarding.doctor); transcription also says which program and model it has. */
export const doctorCheckSchema = z.looseObject({ status: str, action: optStr, message: optStr, last_success_at: optStr, executable: optStr, model_present: optBool });
export const doctorReportSchema = z.looseObject({ ready: optBool, status: optStr, checks: z.record(str, doctorCheckSchema) });

/** `EXISTS`: a course has this name already, and nothing was written; `code` and `name` are its own. */
export const courseAddSchema = z.looseObject({ status: str.optional(), code: optStr, name: optStr, course: z.looseObject({ code: str, name: optStr }).nullable().optional() });

/** `course edit` prints a sentence, not JSON: the server answers `{exitCode: 0, data: null, text}`. */
/** `data` is null, with the CLI's `text`, only for a save sent without `expectedRevision`. */
export const courseEditResultSchema = z.object({
  exitCode: z.number().int(),
  data: z.looseObject({ status: str, code: str, revision: str }).nullable(),
  text: str.optional(),
});

/** `course link CODE PATH [--dry-run] --json` (course_links.link_course_folder): READY · LINKED · NEEDS_SELECTION. */
/** Which Word the course uses once this folder is linked: RELINKED · IN_USE · NEEDS_SELECTION · MISSING · NOT_YET. `open`: Word or LibreOffice has it open now. `message` is ready to show, in Italian. */
export const linkedWordSchema = z.looseObject({ status: str, path: optStr, previous: optStr, edited_since: optBool, also_here: z.array(str).nullable().optional(), open: optBool, message: optStr });

export const courseLinkSchema = z.looseObject({
  status: str,
  course: optStr,
  saved: optBool,
  connections: z.record(str, str).nullable().optional(),
  proposed_connections: z.record(str, str).nullable().optional(),
  note_files: notePair.nullable().optional(),
  proposed_files: notePair.nullable().optional(),
  course_word: linkedWordSchema.nullable().optional(),
  /** Whose the recordings of the linked folder are, by their names: one folder may hold those of several courses. */
  recordings_found: z
    .looseObject({
      folder: str,
      total: z.number(),
      by_course: z.record(str, z.number()),
      unknown: z.number(),
      /** The student said that the folder is all of this course: those that name none are of it. */
      whole: optBool,
      /** Another course takes its recordings from this folder too: then only the names decide. */
      shared: optBool,
      /** Audio files MyNotes does not read, by type (`.dss`): absent when there are none. */
      unsupported: z.record(str, z.number()).optional(),
    })
    .nullable()
    .optional(),
  ambiguities: z.record(str, z.array(str)).nullable().optional(),
  inventory: z
    .looseObject({ resolved_folder: optStr, file_counts: z.record(str, z.number()).optional(), files: z.record(str, z.array(str)).optional() })
    .nullable()
    .optional(),
  publication_mode: optStr,
});

/** `capture connect` (capture.connect): CONNECTED with a summary, or FAILED with a capture_links code. */
export const captureConnectSchema = z.looseObject({
  status: str,
  sourceID: optStr,
  summary: z.looseObject({ imported: z.number(), pending: z.number().optional() }).nullable().optional(),
  code: optStr,
  message: optStr,
  retryable: optBool,
  suggestedAction: optStr,
});

/** Editable style fields (configuration.EDITABLE_STYLE_FIELDS plus counts). */
export const styleProfileSchema = z.looseObject({
  writing_style: str,
  list_density: str,
  image_policy: str,
  image_limit: z.number().int().nullable().optional(),
  question_count: z.number().int(),
  recap: z.boolean(),
  recap_language: str,
  slide_scope: optStr,
});

/** `style show` and `style edit` (cli._style). */
export const styleShowSchema = z.looseObject({ scope: str, effective: styleProfileSchema });
/** `style preview`: `preview` is the path of the generated sample document. */
export const stylePreviewSchema = z.looseObject({ scope: str, preview: str });

// ---------------------------------------------------------------------------------------------
// calendar and recording (capture_dashboard.py)
// ---------------------------------------------------------------------------------------------

export const lessonInputSchema = z.object({
  courseCode: str.nullable().optional(),
  lessonNumber: z.number().int().nullable().optional(),
  title: str.optional(),
  startsAt: str,
  endsAt: str,
  timezone: str,
  unassigned: z.boolean().optional(),
  transcriptionLanguage: str.optional(),
});

/** `capture edit-lesson` accepts only these fields (capture_dashboard.FIELDS). */
export const lessonPatchSchema = z.object({
  title: str.optional(),
  startsAt: str.optional(),
  endsAt: str.optional(),
  timezone: str.optional(),
  recordingEnabled: z.boolean().optional(),
});

export const lessonChangeSchema = z.looseObject({ status: str, eventID: optStr, localChanges: optBool });

export const captureSettingsPatchSchema = z.object({
  refreshHours: z.number().optional(),
  recordBeforeSeconds: z.number().int().min(0).max(1800).optional(),
  recordAfterSeconds: z.number().int().min(0).max(1800).optional(),
  outputDirectory: str.optional(),
});

export const calendarSourceInputSchema = z.object({
  url: str,
  timezone: str,
  periodStart: str,
  periodEnd: str,
  label: str.optional(),
  /** `courses`: only the lessons of the courses are recorded. `all_timed`: every event with a time. `mapped`, the older way, refuses a calendar without rules. */
  importMode: z.enum(["mapped", "courses", "all_timed"]),
  mappings: z.array(z.object({ match: str, courseCode: str, firstLesson: z.number().int().optional() })).optional(),
});

// ---------------------------------------------------------------------------------------------
// queue and library (transcription_queue.py)
// ---------------------------------------------------------------------------------------------

/** `transcription-queue pause|resume|configure|clear|retry|…` answers. */
export const queueChangeSchema = z.looseObject({
  status: str,
  message: optStr,
  parallel: optNum,
  paused: optBool,
  removed: optNum,
  running: optNum,
});

export const queueJobActionSchema = z.enum(["retry", "restart", "recover", "remove", "cancel"]);

/** One file of `transcription-queue inspect-audio` (lesson_registry.inspect_imports). */
export const audioInspectionSchema = z.looseObject({
  path: str,
  name: str,
  duration: optNum,
  recorded_at: optStr,
  size: z.number(),
  duplicate: optBool,
  name_collision: optBool,
});

export const audioImportItemSchema = z.object({
  path: str,
  /** Library lesson id to join (lesson_registry.import_items). */
  target: str.optional(),
  event_id: str.optional(),
  course: str.optional(),
  lesson: z.number().int().optional(),
  recorded_at: str.optional(),
});

export const audioImportSchema = z.looseObject({
  status: str.optional(),
  imported: z.array(z.looseObject({ recording_id: str, duplicate: z.boolean(), name: optStr })).optional(),
  message: optStr,
});

/** The fields `update` changes (lesson_registry.update_lesson); dates carry their offset. */
export const lessonEditPatchSchema = z.strictObject({ title: str.optional(), date: str.optional(), end: str.optional(), course: str.optional(), number: z.number().int().optional() });

/**
 * `transcription-queue lesson-edit` request; every `id` and `target` is a registry id.
 * `update` is asked twice with the same `patch`: `preview: true` answers with the consequences and
 * a `token`, then the token saves. `rename_paths` picks files from the preview's `renames`; a number
 * another lesson has is a CONFLICT, unless `conflict: "swap"` gives that lesson the old one.
 */
export const lessonEditSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("update"), id: str, patch: lessonEditPatchSchema, preview: z.literal(true).optional(), token: str.optional(), conflict: z.literal("swap").optional(), rename_paths: z.array(str).optional() }),
  /** `cancelled`: it does not take place. `not-recorded`: a past one without audio. `uncancelled` and `recorded` take the mark back. */
  z.strictObject({ action: z.enum(["hide", "restore", "inventory", "cancelled", "uncancelled", "not-recorded", "recorded"]), id: str }),
  /** `files`: exactly what `inventory` lists. The app only deletes a lesson that has none. */
  z.strictObject({ action: z.literal("delete"), id: str, files: z.array(str) }),
  /** `target: null` takes it out of its lesson. The preview says which transcripts follow it. */
  z.strictObject({ action: z.literal("move-audio"), recording: str, target: str.nullable(), preview: z.literal(true).optional(), token: str.optional() }),
  z.strictObject({ action: z.literal("prefer-transcript"), id: str, transcript: str }),
  /** Only a text without an audio of its own: the others follow theirs. */
  z.strictObject({ action: z.literal("move-transcript"), id: str, transcript: str, target: str }),
  /** One text from several, in this order; they stay in the collection. */
  z.strictObject({ action: z.literal("join-transcripts"), id: str, transcripts: z.array(str).min(2) }),
  /** Confirms the lesson's files after a new number (`revision_required`), by one of its own. */
  z
    .strictObject({ action: z.literal("review-sources"), id: str, transcript: str.optional(), recording: str.optional() })
    .refine((edit) => (edit.transcript === undefined) !== (edit.recording === undefined), { message: "Confirm one transcript or one recording" }),
]);

/** A file the engine can rename after the lesson, only when asked to. */
export const lessonRenameSchema = z.looseObject({ kind: optStr, path: str, target: str });

/** `status` CONFLICT (nothing saved) lists the lessons that hold the number already. */
export const lessonEditResultSchema = z.looseObject({
  status: str,
  message: optStr,
  token: str.optional(),
  /** The lessons the edit touches, as they are now: only the edited one, unless it swaps or merges. */
  affected: z.array(libraryLessonSchema).optional(),
  renames: z.array(lessonRenameSchema).optional(),
  files: z.array(str).optional(),
  conflicts: z.array(libraryLessonSchema).optional(),
  /** `move-audio`, preview: the titles of the texts that follow the audio. */
  transcripts: z.array(str).optional(),
  /** `join-transcripts`: the titles, in the order of the joined text. */
  parts: z.array(str).optional(),
});

/**
 * `library.transcript` (serve_transcript.py, docs/SERVE.md "Transcript text"): the text of a
 * lesson's transcript, read from the path MyNotes recorded for it. At most `maxBytes` bytes
 * (2 MiB unless asked); `truncated` when the file is longer, `size` its length in bytes.
 * `encoding`: utf-8 · utf-8-sig · latin-1. The timestamped lines are parsed in the lesson feature.
 */
export const transcriptTextSchema = z.looseObject({
  path: str,
  text: str,
  truncated: z.boolean(),
  encoding: str,
  size: optNum,
  /** Heard in another language than the one of the course, and transcribed in that. `message` is also a line of `text`. */
  other_language: z.looseObject({ language: str, message: str }).optional(),
});

// ---------------------------------------------------------------------------------------------
// notes history (publication.py: `history`, `undo`, `restore`, `publish`)
// ---------------------------------------------------------------------------------------------

/** `course.restoreWord` (course_restore.py). `message` says it all, in Italian; `not_restored`: lessons that nothing was kept of. */
/** `config restore`: `RESTORED` from the last copy, `RESET` to new settings, `ALREADY_FINE`. */
export const settingsRestoreSchema = z.looseObject({ status: str, message: optStr, saved_at: optStr, damaged_file: optStr });

export const wordRestoreSchema = z.looseObject({ status: str, message: optStr, output: optStr, copy_date: optStr, lectures: lectureIds, added: lectureIds, not_restored: lectureIds });

/** One cumulative-Word backup (`mynotes history CODE`). `reason`: "before STAT-L06 publication". */
export const notesBackupSchema = z.looseObject({
  backup_id: str,
  course: str,
  path: optStr,
  source: optStr,
  reason: optStr,
  /** Compact UTC stamp, e.g. 20261124T105812123456Z (utils.now_compact_utc). */
  created_at: str,
  publication_state: z.looseObject({ lessons: z.array(z.looseObject({ lecture_id: str })).optional() }).nullable().optional(),
});

export const notesUndoSchema = z.looseObject({
  status: str,
  course: optStr,
  lecture_id: optStr,
  output: optStr,
  /** False when the Word was made by the update that was undone: the file is gone with it. */
  output_exists: optBool,
  message: optStr,
  pre_restore_backup: z.unknown().optional(),
});

export const notesRestoreSchema = z.looseObject({ status: str, backup_id: optStr, output: optStr, pre_restore_backup: z.unknown().optional() });

/** `publish --decline`: `DECLINED`. */
export const notesDeclineSchema = z.looseObject({ status: str, lecture_id: optStr });
export const notesPublishSchema = z.looseObject({ status: str, lecture_id: optStr, output: optStr });

// ---------------------------------------------------------------------------------------------
// assistant: the chat agent streamed through `mynotes serve` (serve_assistant.py, docs/SERVE.md
// "Assistant"). `start` and `send` run in the job lane but answer `{sessionId, turnId}`; the
// turn then streams `assistant.delta|tool`, then exactly one `assistant.done|error`.
// ---------------------------------------------------------------------------------------------

/** The page the user is on, sent with each message as data (the server checks it again). */
export const assistantContextSchema = z.object({
  course: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/).optional(),
  lesson: z.number().int().min(1).max(999).optional(),
  lectureId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}-L\d{1,3}$/).optional(),
  page: z.string().min(1).max(80).optional(),
});

/** One tool call; `status`: running · completed · failed · denied. */
export const assistantToolSchema = z.looseObject({
  toolId: str,
  name: str,
  summary: str,
  status: str,
  command: optStr,
  durationMs: optNum,
});

/** `state`: RUNNING · COMPLETED · FAILED · CANCELLED · INTERRUPTED. */
export const assistantTurnSchema = z.looseObject({
  id: str,
  message: str,
  state: str,
  text: str,
  tools: z.array(assistantToolSchema),
  error: z.looseObject({ code: str, message: str }).nullable().optional(),
  startedAt: optNum,
  finishedAt: optNum,
});

export const assistantSessionSchema = z.looseObject({
  id: str,
  provider: str,
  model: optStr,
  providerSession: optStr,
  /** native · replay (the agent reported no resumable session) */
  resume: optStr,
  title: optStr,
  updatedAt: optNum,
  restrictedToMyNotes: optBool,
  /** True: it cannot run even `mynotes`, it reads and answers. */
  answersOnly: optBool,
  turns: z.array(assistantTurnSchema),
});

export const assistantSummarySchema = z.looseObject({
  id: str,
  title: optStr,
  provider: str,
  updatedAt: optNum,
  turns: z.number().int(),
  state: optStr,
  running: z.boolean(),
  /** False: nothing keeps this agent to `mynotes` commands and reading files (docs/SERVE.md). */
  restrictedToMyNotes: optBool,
  /** True: it cannot run even `mynotes`, it reads and answers. */
  answersOnly: optBool,
});

const assistantMessage = z.string().trim().min(1).max(20_000);
const assistantTurnRef = z.looseObject({ sessionId: str, turnId: str });

const assistantMethods = {
  "assistant.start": {
    params: z.object({
      message: assistantMessage,
      provider: providerIdSchema.optional(),
      model: str.optional(),
      effort: str.optional(),
      context: assistantContextSchema.optional(),
    }),
    result: assistantTurnRef.extend({ session: assistantSummarySchema.optional() }),
  },
  "assistant.send": { params: z.object({ sessionId: str, message: assistantMessage, context: assistantContextSchema.optional() }), result: assistantTurnRef },
  "assistant.cancel": {
    params: z.object({ sessionId: str, force: z.boolean().optional() }),
    result: z.looseObject({ sessionId: str, cancelRequested: z.boolean() }),
  },
  "assistant.list": {
    params: z.object({ limit: z.number().int().min(1).max(200).optional() }).optional(),
    result: z.looseObject({ sessions: z.array(assistantSummarySchema) }),
  },
  "assistant.get": { params: z.object({ sessionId: str }), result: assistantSessionSchema },
} as const;

const assistantNotifications = {
  "assistant.delta": z.looseObject({ sessionId: str, turnId: str, text: str }),
  "assistant.tool": assistantToolSchema.extend({ sessionId: str, turnId: str }),
  "assistant.done": z.looseObject({ sessionId: str, turnId: str, text: str, providerSession: optStr, usage: z.unknown().optional() }),
  /** `code`: QUOTA · AUTH · NETWORK · TIMEOUT · UNAVAILABLE · CANCELLED · PROVIDER */
  "assistant.error": z.looseObject({ sessionId: str, turnId: str, code: str, message: str }),
} as const;

export type AssistantContext = z.input<typeof assistantContextSchema>;
export type AssistantSession = z.output<typeof assistantSessionSchema>;
export type AssistantToolRow = z.output<typeof assistantToolSchema>;
export type AssistantNotification = {
  [N in keyof typeof assistantNotifications]: { readonly type: N } & z.output<(typeof assistantNotifications)[N]>;
}[keyof typeof assistantNotifications];

// ---------------------------------------------------------------------------------------------
// Method table: one entry per method. Names, params and lanes follow docs/SERVE.md in the serve
// repository (params are the command's flags in camelCase; a `json` param is written to a private
// request file by the server). `setup.*` is answered by the desktop shell's installer, not by
// `mynotes serve`. Methods marked "Not in SERVE.md yet" are requested additions: the app handles
// their "unknown method" error.
// ---------------------------------------------------------------------------------------------

const none = z.object({}).optional();

/** A report that could not leave; `report` is all of it, as it was shown. */
export const pendingReportSchema = z.looseObject({ id: str, createdAt: str, kind: z.enum(["problem", "idea"]), text: str, report: str });
export type PendingReport = z.infer<typeof pendingReportSchema>;

const qualitySchema = z.enum(["standard", "approfondito", "revisione"]);
const notesParams = z.object({
  course: str,
  lessons: str.optional(),
  resume: str.optional(),
  regenerate: z.boolean().optional(),
  provider: providerIdSchema.optional(),
  quality: qualitySchema.optional(),
  instructions: str.optional(),
  imageLimit: z.number().int().optional(),
  speakerFocus: z.enum(["lecture", "professor"]).optional(),
  contextLessons: str.optional(),
  contiguousTranscripts: z.boolean().optional(),
});
const libraryQuery = z.object({ query: str.optional(), date: str.optional(), course: str.optional(), sync: z.boolean().optional() }).optional();
const okSchema = z.looseObject({ status: str.optional(), message: optStr });
/** `skipped`: recordings the queue would not take, each with the engine's reasons. */
const enqueueSchema = okSchema.extend({
  added: z.number().int().optional(),
  completed_reused: z.number().int().optional(),
  skipped: z.array(z.looseObject({ recording_id: str, reason: optStr, blocking_reasons: z.array(z.looseObject({ message: optStr })).optional() })).optional(),
});
const anyObject = z.looseObject({});

const nameReadSchema = z.looseObject({ name: str, course: str.nullable(), lesson: z.number().nullable(), sure: z.boolean() });
export type NameRead = z.infer<typeof nameReadSchema>;

/** `capture.pending`: what has no course or no lesson yet, with the courses it looks like it is of, best first. */
const pendingAssignmentsSchema = z.looseObject({
  status: str.optional(),
  items: z.array(
    z.looseObject({
      recordingID: optStr,
      transcriptID: optStr,
      title: optStr,
      courseCode: optStr,
      candidateCourses: z.array(z.looseObject({ courseCode: str, score: z.number() })),
    }),
  ),
});
export type PendingAssignments = z.infer<typeof pendingAssignmentsSchema>;

/**
 * One row of `capture.assign`. `lessonNumber: null` leaves it without a number; left out, the engine
 * reads one from the title. `rule`: every event of that calendar with `match` in its title is of this
 * course from now on; with `exact`, every event of that name. Not for a `mapped` calendar.
 */
const assignmentSchema = z.strictObject({
  recordingID: str.optional(),
  transcriptID: str.optional(),
  courseCode: str,
  lessonNumber: z.number().int().nullable().optional(),
  rule: z.strictObject({ match: str, exact: z.boolean().optional() }).optional(),
});

export const methods = {
  // system, session, watch
  "system.hello": { params: z.object({ protocol: z.literal(1) }), result: helloSchema },
  "system.ping": { params: none, result: z.unknown() },
  "session.open": { params: z.object({ visible: z.boolean() }), result: sessionSchema },
  "session.setVisible": { params: z.object({ visible: z.boolean() }), result: z.unknown() },
  "watch.subscribe": {
    params: z.object({ topics: z.array(z.enum(["capture", "queue", "library", "config"])) }),
    result: z.looseObject({
      topics: z.array(str),
      snapshots: z.looseObject({
        capture: snapshot(captureDashboardSchema).optional(),
        queue: snapshot(queueStatusSchema).optional(),
        library: snapshot(librarySchema).optional(),
        config: snapshot(configSchema).optional(),
      }),
    }),
  },

  // setup (desktop installer), doctor, providers, configuration
  "setup.status": { params: none, result: setupStatusSchema },
  /** The shell's `setup_run` (src/rpc/setup.ts): answers the first status, then `setup://progress`. */
  "setup.run": { params: z.object({ provider: providerIdSchema.optional(), workspace: str.min(1).optional() }), result: setupStatusSchema },
  "doctor.get": { params: z.object({ provider: providerIdSchema.optional(), refresh: z.boolean().optional() }).optional(), result: cli(doctorSchema) },
  "provider.status": { params: z.object({ provider: str }), result: cli(providerStatusSchema) },

  // reports to the maintainer (features/feedback)
  "feedback.technical": {
    params: z.object({ app: str, language: z.enum(["it", "en"]), screen: str, errors: z.array(z.looseObject({})).optional() }),
    result: cli(z.looseObject({ status: z.enum(["READY", "REFUSED"]), technical: z.record(str, z.unknown()).nullable() })),
  },
  /** The exact words the student read; `SAVED`: they wait on this computer. */
  "feedback.send": { params: z.object({ report: str }), result: cli(z.looseObject({ status: str, id: str.optional(), reason: str.optional() })) },
  "feedback.pending": { params: none, result: cli(z.looseObject({ items: z.array(pendingReportSchema) })) },
  "feedback.retry": { params: none, result: cli(z.looseObject({ status: str, sent: z.array(str).optional(), reason: str.optional() })) },
  "feedback.discard": { params: z.object({ id: str }), result: cli(z.looseObject({ status: str })) },
  "provider.login": { params: z.object({ provider: providerIdSchema }), result: jobRefSchema },
  "config.get": { params: none, result: cli(configSchema) },
  "config.restore": { params: none, result: cli(settingsRestoreSchema) },
  /** Only in place of a work folder that is gone: one that is there is not changed. */
  "workspace.create": { params: none, result: cli(z.looseObject({}).nullable()) },
  "profile.save": { params: z.union([z.object({ background: str }), z.object({ skip: z.literal(true) })]), result: cli(anyObject) },
  "preferences.get": { params: none, result: cli(modelPreferencesSchema) },
  "preferences.saveModels": {
    params: z.object({
      models: z.object({
        default: modelSelectionSchema.nullable(),
        overrides: z.object({ chat: modelSelectionSchema.nullable(), notes: modelSelectionSchema.nullable() }),
        language: z.enum(["en", "it"]),
      }),
      expectedRevision: str,
    }),
    result: cli(modelPreferencesSchema),
  },
  "models.catalog": { params: z.object({ provider: str, saved: str.optional(), savedEffort: str.optional() }), result: cli(modelCatalogSchema) },
  /** `models --refresh`: a job that answers with the list just read; a later `models.catalog` calls it saved. */
  "models.refresh": { params: z.object({ provider: str, saved: str.optional(), savedEffort: str.optional() }), result: jobRefSchema },

  // courses and style
  "course.add": {
    params: z.object({
      name: str,
      notesLanguage: z.enum(["en", "it"]).optional(),
      materials: str.optional(),
      recordings: str.optional(),
      contextAnswer: str.optional(),
      settings: anyObject.optional(),
      deferContext: z.boolean().optional(),
    }),
    result: cli(courseAddSchema),
  },
  /** `course edit CODE --file`: the course record to save (merged into the saved one). */
  "course.edit": { params: z.object({ code: str, course: z.record(str, z.unknown()), expectedRevision: str.optional() }), result: courseEditResultSchema },
  /** Puts back a course Word that is gone, from the copies and notes MyNotes kept: never over a file, never a request to the agent. */
  "course.restoreWord": { params: z.object({ code: str }), result: jobRefSchema },
  "course.link": {
    params: z.object({
      code: str,
      path: str,
      notes: str.optional(),
      notesFile: str.optional(),
      handoutFile: str.optional(),
      publicationMode: z.enum(["automatic", "review"]).optional(),
      recordings: str.optional(),
      recordingsOf: z.enum(["course", "names"]).optional(),
      dryRun: z.boolean().optional(),
    }),
    result: cli(courseLinkSchema),
  },
  "style.show": { params: z.object({ course: str.optional() }), result: cli(styleShowSchema) },
  "style.edit": {
    params: z.union([z.object({ course: str.optional(), style: z.record(str, z.unknown()) }), z.object({ course: str.optional(), reset: z.literal(true) })]),
    result: cli(styleShowSchema),
  },
  "style.preview": { params: z.object({ course: str.optional(), output: str.optional() }), result: cli(stylePreviewSchema) },

  // calendar and recording
  "capture.dashboard": { params: none, result: cli(captureDashboardSchema) },
  "capture.start": {
    params: z.object({
      course: str.optional(),
      lesson: z.number().int().optional(),
      unassigned: z.boolean().optional(),
      title: str.optional(),
      language: str.optional(),
      durationMinutes: z.number().int(),
    }),
    result: cli(captureActionSchema),
  },
  "capture.stop": { params: none, result: cli(captureActionSchema) },
  "capture.test": { params: none, result: cli(captureActionSchema) },
  "capture.confirmTest": { params: z.object({ audio: str, audibleConfirmed: z.boolean() }), result: cli(anyObject) },
  "capture.recover": { params: z.object({ session: str.optional() }).optional(), result: cli(captureActionSchema) },
  "capture.configure": { params: z.object({ config: captureSettingsPatchSchema.optional() }).optional(), result: cli(okSchema) },
  /** Job lane (it downloads the calendar): read the answer with `runJob` (rpc/jobs.ts). */
  "capture.connect": { params: z.object({ source: calendarSourceInputSchema }), result: jobRefSchema },
  "capture.unsubscribe": { params: z.object({ source: str }), result: cli(okSchema) },
  /** At once, without a download. `refresh`: the calendar has to be read again (`capture.sync`). */
  "capture.setImportMode": { params: z.object({ source: str, mode: z.enum(["mapped", "courses", "all_timed"]) }), result: cli(z.looseObject({ status: str, refresh: optBool })) },
  /** What has this name in this calendar is not a lesson, now and at every refresh. */
  "capture.excludeTitle": { params: z.object({ source: str, title: str }), result: cli(okSchema) },
  /** What has these words in its title is of this course, now and at every refresh. `records`: how many still to come are recorded for them. */
  "capture.addSearch": { params: z.object({ source: str, course: str, text: str }), result: cli(z.looseObject({ status: str, records: optNum })) },
  "capture.removeSearch": { params: z.object({ source: str, text: str }), result: cli(okSchema) },
  /** Job lane, like `capture.connect`, `.enable` and `.disable` (network, OS services). */
  "capture.sync": { params: z.object({ ifDue: z.boolean().optional(), source: str.optional() }).optional(), result: jobRefSchema },
  "capture.enable": { params: none, result: jobRefSchema },
  "capture.disable": { params: none, result: jobRefSchema },
  "capture.pause": { params: none, result: cli(okSchema) },
  "capture.resume": { params: none, result: cli(okSchema) },
  "capture.addLesson": { params: z.object({ lesson: lessonInputSchema }), result: cli(lessonChangeSchema) },
  "capture.editLesson": { params: z.object({ event: str, patch: lessonPatchSchema }), result: cli(lessonChangeSchema) },
  "capture.pending": { params: none, result: cli(pendingAssignmentsSchema) },
  /** `capture assign --file`: the document of the file, so the name is there twice. All rows or none; recordings and calendar events in one call, transcripts in another. */
  "capture.assign": { params: z.object({ assignments: z.strictObject({ assignments: z.array(assignmentSchema).min(1) }) }), result: cli(okSchema) },
  "capture.resetLesson": { params: z.object({ event: str }), result: cli(lessonChangeSchema) },

  // transcription queue
  "queue.status": { params: none, result: cli(queueStatusSchema) },
  "queue.pause": { params: none, result: cli(queueChangeSchema) },
  "queue.resume": { params: none, result: cli(queueChangeSchema) },
  "queue.clear": { params: none, result: cli(queueChangeSchema) },
  "queue.configure": { params: z.object({ parallel: z.number().int().min(1).max(4) }), result: cli(queueChangeSchema) },
  "queue.enqueue": {
    params: z.union([
      z.object({ allUntranscribed: z.literal(true), parallel: z.number().int().optional() }),
      z.object({ recordingId: str, parallel: z.number().int().optional() }),
      z.object({ readyRecordings: z.array(str).min(1), parallel: z.number().int().optional() }),
    ]),
    result: cli(enqueueSchema),
  },
  "queue.job": { params: z.object({ action: queueJobActionSchema, jobId: str }), result: cli(queueChangeSchema) },

  // library
  "library.list": { params: libraryQuery, result: cli(librarySchema) },
  /** What the engine reads in file names, by the rule the library follows. Not `sure`: only a proposal, as the number always is. */
  "library.readNames": { params: z.object({ names: z.array(str) }), result: cli(z.looseObject({ names: z.array(nameReadSchema) })) },
  "library.inspectAudio": { params: z.object({ paths: z.array(str).min(1).max(100) }), result: cli(z.looseObject({ status: str, files: z.array(audioInspectionSchema) })) },
  "library.importAudio": { params: z.object({ items: z.array(audioImportItemSchema).min(1).max(100) }), result: cli(audioImportSchema) },
  /** Without a course the text waits in the library; `replace`: the student wants this one instead of what is there; `join`: it is the next part of the same lesson. */
  "library.importTranscript": {
    params: z
      .object({ path: str, course: str.optional(), lesson: z.number().int().min(1).max(999).optional(), replace: z.boolean().optional(), join: z.boolean().optional() })
      .refine((value) => value.lesson === undefined || value.course !== undefined, { message: "A lesson number needs its course" })
      .refine((value) => !(value.join && value.replace), { message: "Join the texts or replace the old one" }),
    result: cli(transcriptImportSchema),
  },
  /** `not_read`: files the student put in the collection folder by hand that are texts, but not TXT: only an import reads them. */
  "library.verify": { params: none, result: cli(okSchema.extend({ not_read: z.array(str).optional() })) },
  "library.finish": { params: z.object({ recordingId: str }), result: cli(okSchema) },
  /** Job lane: brings a recording that is only in the cloud onto this computer. */
  "library.download": { params: z.object({ recordingId: str }), result: jobRefSchema },
  /** A WAV of a recording, that every player opens (`playableUrl` in native.ts). */
  "library.playable": { params: z.object({ path: str }), result: cli(okSchema.extend({ path: str })) },
  /** The file of this recording is at `path` now. The engine takes only the same audio, in the folder of the recordings. */
  "library.relink": { params: z.object({ recordingId: str, path: str }), result: cli(okSchema) },
  /** `prefer-audio`: use this recording for the lesson's transcription. */
  "library.preferAudio": { params: z.object({ recordingId: str }), result: cli(okSchema) },
  /** Left out of its lesson, or back in it: the file stays where it is. */
  "library.excludeAudio": { params: z.object({ recordingId: str }), result: cli(okSchema) },
  "library.restoreAudio": { params: z.object({ recordingId: str }), result: cli(okSchema) },
  "library.editLesson": { params: z.object({ edit: lessonEditSchema }), result: cli(lessonEditResultSchema) },
  /** The transcript text of one lesson or recording; the server picks the file, never the app. */
  "library.transcript": {
    params: z.union([
      z.object({ lectureId: str, maxBytes: z.number().int().min(1).max(8 * 1024 * 1024).optional() }),
      z.object({ recordingId: str, maxBytes: z.number().int().min(1).max(8 * 1024 * 1024).optional() }),
    ]),
    result: cli(transcriptTextSchema),
  },

  // transcription, notes, lessons, jobs
  "transcription.run": {
    params: z.union([z.object({ lectureId: str, audio: str.optional(), again: z.boolean().optional() }), z.object({ recordingId: str, audio: str.optional(), again: z.boolean().optional() })]),
    result: jobRefSchema,
  },
  /** One lesson from an audio file, or from a transcript (`transcript` skips speech recognition). */
  "lesson.process": {
    params: z
      .object({
        lectureId: str,
        audio: str.optional(),
        transcript: str.optional(),
        /** `notes --resume BATCH` for this lesson; `regenerate`: a new generation after a failed attempt. */
        resume: str.optional(),
        regenerate: z.boolean().optional(),
        provider: providerIdSchema.optional(),
        quality: str.optional(),
        instructions: str.optional(),
        imageLimit: z.number().int().optional(),
        speakerFocus: z.enum(["lecture", "professor"]).optional(),
        contextLessons: str.optional(),
      })
      .refine((value) => !(value.audio && value.transcript), { message: "Give an audio file or a transcript, not both" })
      .refine((value) => !(value.resume && (value.regenerate || value.audio || value.transcript)), { message: "Resume continues a saved notes job alone" }),
    result: jobRefSchema,
  },
  "notes.plan": { params: notesParams, result: cli(notesPlanSchema) },
  "notes.run": { params: notesParams, result: jobRefSchema },
  "notes.batchStatus": { params: z.object({ batchId: str }), result: cli(batchStatusSchema) },
  "notes.history": { params: z.object({ course: str.optional() }), result: cli(z.array(notesBackupSchema)) },
  /** `undo CODE`: restores the course notes before the last update; a safety copy is kept. */
  "notes.undo": { params: z.object({ course: str }), result: cli(notesUndoSchema) },
  "notes.restore": { params: z.object({ backupId: str, copy: z.boolean().optional() }), result: cli(notesRestoreSchema) },
  /** The no to one lesson of a Word that waits for approval: nothing is deleted. */
  "notes.decline": { params: z.object({ lecture: str, candidate: str.optional() }), result: cli(notesDeclineSchema) },
  /** `publish CODE-LNN [--candidate PATH]` (Approve & update Word): a job, it renders with LibreOffice. */
  "notes.publish": { params: z.object({ lecture: str, candidate: str.optional() }), result: jobRefSchema },
  "job.list": { params: z.object({ limit: z.number().int().optional() }).optional(), result: jobListSchema },
  "job.get": { params: z.object({ jobId: str }), result: jobRecordSchema },
  "job.wait": { params: z.object({ jobId: str, timeoutSeconds: z.number().optional() }), result: jobRecordSchema },
  "job.cancel": { params: z.object({ jobId: str, force: z.boolean().optional() }), result: jobRecordSchema },

  // a newer MyNotes: the window names no address and no file, the engine finds both
  "update.check": { params: none, result: cli(updateCheckSchema) },
  "update.download": { params: none, result: jobRefSchema },
  /** Opens the file `update.download` brought, after checking it again: the installer, or the disk image on a Mac. */
  "update.open": { params: none, result: cli(z.looseObject({ status: str })) },

  // checks
  "word.verifyRenderer": { params: none, result: jobRefSchema },
  "word.installRenderer": { params: none, result: jobRefSchema },
  "speech.installModel": { params: none, result: jobRefSchema },
  "speech.verify": { params: z.object({ audio: str.optional(), language: z.enum(["en", "it"]).optional() }).optional(), result: jobRefSchema },

  // assistant (block above)
  ...assistantMethods,
} as const;

export type MethodName = keyof typeof methods;

/**
 * What `job.finished.result` carries for the job methods the app waits on (`runJob`,
 * rpc/jobs.ts): the command's `{exitCode, data}`, checked like a direct result.
 */
export const jobResults = {
  "capture.connect": cli(captureConnectSchema),
  "capture.sync": cli(okSchema),
  "capture.enable": cli(okSchema),
  "capture.disable": cli(okSchema),
  "course.restoreWord": cli(wordRestoreSchema),
  "library.download": cli(okSchema),
  "models.refresh": cli(modelCatalogSchema),
  "notes.publish": cli(notesPublishSchema),
  "update.download": cli(z.looseObject({ status: str, version: optStr })),
} as const;

export type JobMethod = keyof typeof jobResults;
export type JobResult<M extends JobMethod> = z.output<(typeof jobResults)[M]>;
export type MethodParams<M extends MethodName> = z.input<(typeof methods)[M]["params"]>;
export type MethodResult<M extends MethodName> = z.output<(typeof methods)[M]["result"]>;

// ---------------------------------------------------------------------------------------------
// Notifications (server → app)
// ---------------------------------------------------------------------------------------------

export const notifications = {
  "capture.changed": snapshot(captureDashboardSchema),
  "queue.changed": snapshot(queueStatusSchema),
  "library.changed": snapshot(librarySchema),
  "config.changed": snapshot(configSchema),
  /** The recorder's answer to `capture.start|stop|test|recover`; null, with `expired`, when it gave none. */
  "capture.requestCompleted": z.looseObject({ requestId: str, response: z.looseObject({ requestID: optStr, status: optStr, message: optStr }).nullable(), expired: z.boolean(), recovery: saidOfRecording.optional() }),
  /** serve._watch_login: `status` is the whole provider check (`provider.status` data). */
  "provider.authChanged": z.looseObject({ provider: str, jobId: optStr, status: providerStatusSchema }),
  "job.started": z.looseObject({ jobId: str, method: str, params: z.record(str, z.unknown()).nullable().optional(), pid: optNum }),
  /** One stderr JSON line with a `stage` (notes, lesson process), or the ASR status for transcription. */
  "job.progress": z.looseObject({ jobId: str, stage: str, detail: optStr, phase: optStr, elapsedSeconds: optNum, at: optStr, batch_id: optStr, lecture_id: optStr, position: optNum, done: optNum, total: optNum }),
  "job.output": z.looseObject({ jobId: str, stream: str, text: str }),
  "job.finished": z.looseObject({
    jobId: str,
    /** COMPLETED · FAILED · CANCELLED · INTERRUPTED */
    state: str,
    exitCode: optNum,
    result: jobResultSchema.nullable().optional(),
    error: z.unknown().optional(),
    resumeHint: z.looseObject({ method: str, params: z.record(str, z.unknown()).optional() }).nullable().optional(),
    stop: z.unknown().optional(),
  }),
  ...assistantNotifications,
} as const;

export type NotificationName = keyof typeof notifications;
export type NotificationParams<N extends NotificationName> = z.output<(typeof notifications)[N]>;

// Convenience types for slices and features.
export type ProviderStatus = z.output<typeof providerStatusSchema>;
export type UpdateCheck = z.output<typeof updateCheckSchema>;
export type CaptureDashboard = z.output<typeof captureDashboardSchema>;
export type CaptureEvent = z.output<typeof captureEventSchema>;
export type CaptureSession = z.output<typeof captureSessionSchema>;
export type CaptureSource = z.output<typeof captureSourceSchema>;
export type QueueStatus = z.output<typeof queueStatusSchema>;
export type QueueJob = z.output<typeof queueJobSchema>;
export type QueueJobAction = z.output<typeof queueJobActionSchema>;
export type Library = z.output<typeof librarySchema>;
export type LibraryLesson = z.output<typeof libraryLessonSchema>;
export type LibraryRecording = z.output<typeof libraryRecordingSchema>;
export type SettingsRestore = z.output<typeof settingsRestoreSchema>;
export type WordRestore = z.output<typeof wordRestoreSchema>;
export type TranscriptImport = z.output<typeof transcriptImportSchema>;
export type LibraryTranscript = z.output<typeof libraryTranscriptSchema>;
export type Config = z.output<typeof configSchema>;
export type Job = z.output<typeof jobSchema>;
export type JobRecord = z.output<typeof jobRecordSchema>;
export type NotesStop = z.output<typeof notesStopSchema>;
export type SetupStatus = z.output<typeof setupStatusSchema>;
export type NotesQuality = z.output<typeof qualitySchema>;
export type LessonPatch = z.input<typeof lessonPatchSchema>;
export type LessonInput = z.input<typeof lessonInputSchema>;
export type CaptureSettingsPatch = z.input<typeof captureSettingsPatchSchema>;
export type AudioInspection = z.output<typeof audioInspectionSchema>;
export type AudioImportItem = z.input<typeof audioImportItemSchema>;
export type LessonEditPatch = z.input<typeof lessonEditPatchSchema>;
export type LessonRename = z.output<typeof lessonRenameSchema>;
export type ModelPreferences = z.output<typeof modelPreferencesSchema>;
export type ModelSelection = z.output<typeof modelSelectionSchema>;
export type ModelCatalog = z.output<typeof modelCatalogSchema>;
export type ModelChoice = z.output<typeof modelChoiceSchema>;
export type DoctorReport = z.output<typeof doctorReportSchema>;
export type NotesBackup = z.output<typeof notesBackupSchema>;
export type StyleProfile = z.output<typeof styleProfileSchema>;
export type CourseLink = z.output<typeof courseLinkSchema>;
export type TranscriptText = z.output<typeof transcriptTextSchema>;
