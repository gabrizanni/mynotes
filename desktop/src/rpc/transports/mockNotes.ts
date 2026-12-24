/**
 * Mock behaviour for the Generate notes flow and lesson detail.
 * Plugged into the mock transport (mock.ts); every handler mirrors what `mynotes serve` does:
 *
 * - `notes.run` starts a job and walks it through CHECKING → GENERATING → BUILDING_WORD →
 *   UPDATING_WORD with `job.progress`, then `job.finished`. How it ends comes from the fixture
 *   `notes.run.json` › `simulation` (`outcome`, `stopAt`, `warnings`), patched per scenario.
 *   `resume` continues a paused batch and `regenerate` starts a new one; both always complete.
 * - `job.cancel` stops a running job (`cancelled`, progress kept); `stop` says what going on costs.
 * - `transcription.run` transcribes for a while, then adds the transcript to the library.
 * - `lesson.process` of a lesson that has its audio does the two things one after the other, in one job.
 * - `notes.plan` and `library.transcript` answer for the lessons actually asked: the plan leaves out
 *   those that the library says are in the Word, and names the agent of the saved preferences.
 * - `course.restoreWord` is a job that puts back the Word of the lessons the library says it lost.
 * - `notes.publish` is a job, as on the server: `job.finished` carries `notes.publish.result.json`.
 *   It takes the candidate of a run that waits for approval, whole and once (course_update.py).
 */
import { isTranscribed, lectureIdOf, recordingsOf } from "../lessons";
import type { Library, LibraryLesson } from "../schema";
import type { Json } from "./fixtures";
import type { JsonObject, MockJobs, QuickOutcome } from "./mockJobs";

export interface NotesMockContext {
  state: Map<string, Json>;
  emit: (method: string, params: Json) => void;
  jobs: MockJobs;
  simulate: boolean;
  stageMs: number;
  latencyMs: number;
  now: () => Date;
}

const STAGES = ["CHECKING", "GENERATING", "BUILDING_WORD", "UPDATING_WORD"] as const;

/** Why a run stopped, by its status (notes_outcome.CAUSES). */
const CAUSES: Readonly<Record<string, readonly [code: string, message: string]>> = {
  PAUSED_QUOTA: ["quota_exhausted", "La quota dell’assistente AI è finita."],
  PAUSED_AUTH: ["sign_in_needed", "L’assistente AI non è collegato al tuo account: accedi dalle Impostazioni."],
  PAUSED_NETWORK: ["offline", "L’assistente AI non era raggiungibile: controlla la connessione."],
  CANCELLED: ["interrupted", "Il lavoro è stato interrotto."],
};

/** As notes_outcome.stop: what going on costs depends on whether the agent had begun, and whether it answered. */
function stopOf(status: string, job: JsonObject): JsonObject | undefined {
  if (["NEEDS_TRANSCRIPT", "PERSONAL_CONTENT_CONFLICT", "PARTIALLY_PUBLISHED"].includes(status)) return undefined;
  const params = isObject(job.params) ? job.params : {};
  const progress = isObject(job.lastProgress) ? job.lastProgress : {};
  const [code, message] = CAUSES[status] ?? ["stopped", "Il lavoro si è fermato per un errore imprevisto."];
  const saved = progress.stage === "BUILDING_WORD" || progress.stage === "UPDATING_WORD";
  const again = progress.stage === "GENERATING" && code === "interrupted";
  const price = saved
    ? "Riprendere non costa nulla: la risposta è già salvata."
    : again
      ? "Per avere gli appunti serve «Genera da capo», che costa una richiesta all’assistente AI."
      : "Riprendere costa una richiesta all’assistente AI: la risposta non era arrivata.";
  const single = str(params.lectureId);
  const lectures = single ? [single] : (str(params.lessons) ?? "").split(",").filter(Boolean).map((number) => lectureIdOf(str(params.course) ?? "", Number(number)));
  return { code, message: `${message} ${price}`, batch_id: str(progress.batch_id), lectures, answer_saved: saved, next: again ? "regenerate" : "resume", cost: saved ? "free" : "one_request" };
}

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function iso(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function asParams(params: unknown): Record<string, unknown> {
  return typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {};
}

/** Library rows carry course and number; their `id` is the registry's, not the lecture id. */
const isLecture = (row: JsonObject, lectureId: string): boolean =>
  !row.hidden && typeof row.course === "string" && typeof row.number === "number" && lectureIdOf(row.course, row.number) === lectureId;

const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

const lecturesOf = (request: { lectureId?: unknown; course?: unknown; lessons?: unknown }): string[] => {
  const one = str(request.lectureId);
  return one ? [one] : (str(request.lessons) ?? "").split(",").filter(Boolean).map((n) => `${str(request.course) ?? ""}-L${n.padStart(2, "0")}`);
};

export function createNotesMock(ctx: NotesMockContext) {
  const timersByJob = new Map<string, Set<ReturnType<typeof setTimeout>>>();
  let counter = 0;

  const later = (jobId: string, ms: number, run: () => void) => {
    if (!ctx.simulate) return;
    const set = timersByJob.get(jobId) ?? new Set();
    const timer = setTimeout(() => {
      set.delete(timer);
      run();
    }, ms);
    set.add(timer);
    timersByJob.set(jobId, set);
  };
  const stop = (jobId: string) => {
    for (const timer of timersByJob.get(jobId) ?? []) clearTimeout(timer);
    timersByJob.delete(jobId);
  };
  const simulation = (): { outcome: string; stopAt: string | null; warnings: Json[]; weights: number[] } => {
    const fixture = ctx.state.get("notes.run");
    const value = isObject(fixture) && isObject(fixture.simulation) ? fixture.simulation : {};
    return {
      outcome: str(value.outcome) ?? "COMPLETED",
      stopAt: str(value.stopAt),
      warnings: Array.isArray(value.warnings) ? value.warnings : [],
      weights: Array.isArray(value.weights) ? value.weights.map((weight) => (typeof weight === "number" && weight > 0 ? weight : 1)) : [],
    };
  };
  const runNotes = (params: unknown): Json => {
    const request = asParams(params) as JsonObject;
    counter += 1;
    const jobId = `mock-notes-${counter}`;
    const batch = str(request.resume) ?? `b-mock-${counter}`;
    const ref = ctx.jobs.start(jobId, "notes.run", structuredClone(request), (run) => later(jobId, ctx.latencyMs, run));
    const job = ctx.jobs.find(jobId);
    if (!job) return ref;
    // The first progress line is already in the record; the notification follows `job.started`.
    job.lastProgress = { jobId, stage: STAGES[0], at: iso(ctx.now()), batch_id: batch };
    later(jobId, ctx.latencyMs + 1, () => ctx.jobs.progress(job, STAGES[0], { batch_id: batch }));
    write(job, jobId, batch, request);
    return ref;
  };

  /** The stages of the writing, from now on. `nested`: they are the last part of `lesson.process`. */
  const write = (job: JsonObject, jobId: string, batch: string, request: JsonObject, nested = false) => {
    const fixture = simulation();
    // A resume, or an explicit new generation (`regenerate`, "Try again"), runs to the end.
    const plan = str(request.resume) || request.regenerate === true ? { ...fixture, outcome: "COMPLETED", stopAt: null, warnings: [] } : fixture;
    const stopIndex = plan.stopAt ? STAGES.findIndex((stage) => stage === plan.stopAt) : -1;
    const lastStage = stopIndex >= 0 ? stopIndex : STAGES.length - 1;
    // `weights` stretch stages relative to each other (writing takes longest), times stageMs.
    const startOf = (index: number) => STAGES.slice(0, index).reduce((sum, _stage, i) => sum + ctx.stageMs * (plan.weights[i] ?? 1), 0);
    for (let index = 1; index <= lastStage; index += 1) {
      const stage = STAGES[index] ?? "UPDATING_WORD";
      later(jobId, startOf(index), () => ctx.jobs.progress(job, stage, { batch_id: batch }));
    }
    later(jobId, startOf(lastStage + 1), () => {
      timersByJob.delete(jobId);
      const outcome = plan.outcome;
      const succeeded = ["COMPLETED", "COMPLETED_WITH_WARNINGS", "AWAITING_APPROVAL"].includes(outcome);
      const data: JsonObject = { status: outcome, batch_id: batch, ...(plan.warnings.length ? { warnings: plan.warnings } : {}) };
      if (outcome === "AWAITING_APPROVAL") data.publication = { status: outcome, candidate: `~/Documents/MyNotes/workspace/runs/_course_updates/${batch}/course.candidate.docx` };
      if (succeeded) declined(lecturesOf(request), false);
      // serve_jobs: exit 0 is COMPLETED; a paused or failed run exits non-zero and is FAILED.
      ctx.jobs.finish(job, succeeded ? "COMPLETED" : "FAILED", succeeded ? 0 : 2, nested ? { status: outcome, notes: data } : data, succeeded ? undefined : stopOf(outcome, job));
    });
  };

  /** As lesson_pipeline.py: the audio first, then the notes. */
  const process = (params: unknown): Json => {
    const request = asParams(params) as JsonObject;
    const lectureId = str(request.lectureId) ?? "";
    counter += 1;
    const jobId = `mock-process-${counter}`;
    const ref = ctx.jobs.start(jobId, "lesson.process", structuredClone(request), (run) => later(jobId, ctx.latencyMs, run));
    const job = ctx.jobs.find(jobId);
    if (!job) return ref;
    job.lastProgress = { jobId, stage: "CHECKING", at: iso(ctx.now()) };
    later(jobId, ctx.latencyMs + 1, () => ctx.jobs.progress(job, "TRANSCRIBING", { phase: "primary_pass" }));
    later(jobId, ctx.stageMs * 2, () => {
      transcribed(lectureId);
      const batch = `b-mock-${counter}`;
      ctx.jobs.progress(job, "PREPARING");
      ctx.jobs.progress(job, "GENERATING", { batch_id: batch });
      write(job, jobId, batch, request, true);
    });
    return ref;
  };

  const cancel = (params: unknown): Json => {
    const jobId = str(asParams(params).jobId) ?? "";
    const job = ctx.jobs.find(jobId);
    if (!job) return null;
    if (job.state === "RUNNING") {
      stop(jobId);
      job.cancelRequested = true;
      const batch = isObject(job.lastProgress) && str(job.lastProgress.batch_id);
      const reason = job.method === "notes.run" || (job.method === "lesson.process" && batch) ? stopOf("CANCELLED", job) : undefined;
      if (ctx.simulate) setTimeout(() => ctx.jobs.finish(job, "CANCELLED", 130, null, reason), ctx.latencyMs);
      else ctx.jobs.finish(job, "CANCELLED", 130, null, reason);
    }
    return structuredClone(job);
  };

  /** The library has the transcript of this lesson from now on. */
  const transcribed = (lectureId: string) => {
    const library = ctx.state.get("library.list");
    const data = isObject(library) && isObject(library.data) ? library.data : null;
    const lessons = data && Array.isArray(data.lessons) ? data.lessons : [];
    const lesson = lessons.find((item): item is JsonObject => isObject(item) && isLecture(item, lectureId));
    if (!data || !lesson) return;
    const transcriptId = `t-${lectureId.toLowerCase()}`;
    lesson.transcript_ids = [transcriptId];
    const transcripts = Array.isArray(data.transcripts) ? data.transcripts : [];
    transcripts.push({ id: transcriptId, path: `~/Documents/MyNotes/workspace/transcripts/${lectureId}.txt`, title: `${lectureId}.txt`, status: "COMPLETED", course_code: lesson.course ?? null, recording_id: null, lecture_id: lectureId, created_at: iso(ctx.now()) });
    data.transcripts = transcripts;
    ctx.emit("library.changed", data);
  };

  const transcribe = (params: unknown): Json => {
    const lectureId = str(asParams(params).lectureId) ?? "";
    counter += 1;
    const jobId = `mock-transcription-${counter}`;
    const ref = ctx.jobs.start(jobId, "transcription.run", { lectureId }, (run) => later(jobId, ctx.latencyMs, run));
    const job = ctx.jobs.find(jobId);
    if (!job) return ref;
    job.lastProgress = { jobId, stage: "TRANSCRIBING", at: iso(ctx.now()) };
    later(jobId, ctx.stageMs * 2, () => {
      timersByJob.delete(jobId);
      transcribed(lectureId);
      ctx.jobs.finish(job, "COMPLETED", 0, { status: "COMPLETED" });
    });
    return ref;
  };

  /** cli._plan_preparation: what a run would stop at, or that the lesson's files are still to be read. */
  const blockOf = (lectureId: string, lesson: LibraryLesson | undefined, library: Library | null): JsonObject => {
    const number = lesson?.number ?? Number(lectureId.split("-L").pop());
    if (lesson?.revision_required) return { lecture_id: lectureId, code: "AMBIGUOUS_TRANSCRIPT", reason: `La lezione ${number} ha più trascrizioni. Apri la lezione e scegli quale usare per gli appunti.` };
    if (!lesson || !isTranscribed(lesson, recordingsOf(lesson, library))) return { lecture_id: lectureId, code: "MISSING_TRANSCRIPT", reason: `La lezione ${number} non ha ancora una trascrizione. Trascrivi il suo audio, oppure aggiungi il testo che hai già.` };
    return { lecture_id: lectureId, code: "NOT_READ_YET", reason: `Le fonti della lezione ${number} saranno lette quando scrivi gli appunti.` };
  };

  /** The files a run would find are named before the lesson has a transcript too. */
  const materialsOf = (pack: Json | undefined): JsonObject =>
    isObject(pack) && isObject(pack.sources) ? { materials: Object.keys(pack.sources).filter((path) => !path.endsWith("transcript.json")) } : {};

  const plan = (params: unknown): Json => {
    const request = asParams(params);
    const course = str(request.course) ?? "";
    const fixture = ctx.state.get("notes.plan");
    const data = isObject(fixture) && isObject(fixture.data) ? fixture.data : {};
    const gathered = isObject(data.sources) ? data.sources : {};
    const lectures = lecturesOf(request);
    const listed = ctx.state.get("library.list");
    const library = isObject(listed) && isObject(listed.data) ? (listed.data as unknown as Library) : null;
    const rowOf = (lectureId: string): LibraryLesson | undefined => library?.lessons?.find((row) => !row.hidden && lectureIdOf(row.course ?? null, row.number ?? null) === lectureId);
    const done = request.regenerate === true || request.resume ? [] : lectures.filter((lectureId) => rowOf(lectureId)?.in_course_word);
    const saved = ctx.state.get("preferences.get");
    const effective = isObject(saved) && isObject(saved.data) && isObject(saved.data.effective) ? saved.data.effective : {};
    const left = lectures.filter((lectureId) => !done.includes(lectureId));
    const common: JsonObject = {
      ...data,
      course_code: course,
      requested_lectures: lectures,
      lectures: left.length > 0 ? left : lectures,
      already_in_word: done,
      rewritten: [],
      requested_model: effective.notes ?? null,
    };
    // One lesson whose files are not gathered yet holds back what the engine says of the others.
    const untranscribed = (lectureId: string): boolean => {
      const lesson = rowOf(lectureId);
      return lesson !== undefined && !isTranscribed(lesson, recordingsOf(lesson, library));
    };
    const pending = left.filter((lectureId) => !gathered[lectureId] || untranscribed(lectureId));
    if (pending.length === 0) return { exitCode: 0, data: { ...common, sources: Object.fromEntries(left.flatMap((lectureId) => (gathered[lectureId] ? [[lectureId, gathered[lectureId]]] : []))) } };
    delete common.sources;
    return { exitCode: 0, data: { ...common, status: "NEEDS_PREPARATION", lessons_needing_preparation: pending.map((lectureId) => ({ ...blockOf(lectureId, rowOf(lectureId), library), ...materialsOf(gathered[lectureId]) })) } };
  };

  // The server reads the file it has on record for the lesson; the fixture's file stands in for it.
  const transcript = (params: unknown): Json => {
    const request = asParams(params);
    const name = str(request.lectureId)?.toUpperCase() ?? str(request.recordingId) ?? "";
    const fixture = structuredClone(ctx.state.get("library.transcript") ?? null);
    if (isObject(fixture) && isObject(fixture.data) && typeof fixture.data.path === "string") {
      fixture.data.path = fixture.data.path.replace(/[^/\\]+\.txt$/, `${name}.txt`);
    }
    return fixture;
  };

  const candidateOf = (job: JsonObject): string | null => {
    const data = isObject(job.result) && isObject(job.result.data) ? job.result.data : {};
    return isObject(data.publication) ? str(data.publication.candidate) : null;
  };
  const refused = (message: string) => ({ exitCode: 2, error: { code: -32001, message, data: { exitCode: 2, stdout: `mynotes: ${message}\n`, stderr: "" } } });

  const publish = (params: unknown): Json => {
    const request = asParams(params);
    const lecture = str(request.lecture)?.toUpperCase() ?? "";
    const candidate = str(request.candidate);
    return ctx.jobs.quick("notes.publish", candidate ? { lecture, candidate } : { lecture }, () => {
      const jobs = ctx.jobs.all();
      if (candidate && !jobs.some((job) => candidateOf(job) === candidate)) return refused("Standalone or cumulative candidates require their own explicit publication workflow");
      if (jobs.some((job) => job.method === "notes.publish" && job.state === "COMPLETED" && isObject(job.params) && str(job.params.candidate) === candidate)) return refused("Cumulative Word changed after validation; rebuild from the current file");
      const answer = ctx.jobs.result("notes.publish", { status: "PUBLISHED", lecture_id: lecture, output: null });
      if (isObject(answer.data)) answer.data.lecture_id = lecture;
      declined([lecture], false);
      return answer;
    });
  };

  /** The library after a no to the notes of these lessons, or after a yes or another writing. */
  const declined = (lectures: readonly string[], value: boolean) => {
    const listed = ctx.state.get("library.list");
    const data = isObject(listed) && isObject(listed.data) ? listed.data : null;
    const rows = (Array.isArray(data?.lessons) ? data.lessons : []).filter((row): row is JsonObject => isObject(row) && lectures.some((id) => isLecture(row, id)) && (row.notes_declined === true) !== value);
    for (const row of rows) {
      row.notes_declined = value;
      // An engine that knows of a no also says what is in the Word; the fixtures leave the rest to the jobs.
      if (value) row.in_course_word ??= false;
      else if (row.in_course_word === false) delete row.in_course_word;
    }
    if (data && rows.length > 0) ctx.emit("library.changed", data);
  };
  const decline = (params: unknown): Json => {
    const lecture = str(asParams(params).lecture)?.toUpperCase() ?? "";
    declined([lecture], true);
    return { exitCode: 0, data: { status: "DECLINED", lecture_id: lecture, published_to_word: false } };
  };

  const restoreWord = (params: unknown): Json => {
    const code = str(asParams(params).code) ?? "";
    return ctx.jobs.quick("course.restoreWord", { code }, (): QuickOutcome => {
      const listed = ctx.state.get("library.list");
      const data = isObject(listed) && isObject(listed.data) ? listed.data : {};
      const lost = (Array.isArray(data.lessons) ? data.lessons : []).filter((row): row is JsonObject => isObject(row) && row.course === code && row.can_restore_word === true);
      if (lost.length === 0) return { exitCode: 2, data: { status: "NOTHING_TO_RESTORE", message: "MyNotes non ha una copia di questo Word.", output: null } };
      const output = `~/Documents/MyNotes/${code}/${code}.docx`;
      for (const row of lost) Object.assign(row, { course_word: output, can_restore_word: false });
      ctx.emit("library.changed", data);
      return { exitCode: 0, data: { status: "RESTORED", message: "Il Word è di nuovo al suo posto, dalla copia del 25 novembre.", output, copy_date: "2026-11-25T18:04:00Z", lectures: lost.map((row) => lectureIdOf(code, Number(row.number))), added: [], not_restored: [] } };
    });
  };

  return {
    /** `lesson.process` without a file of its own: the setup's, with one, is in onboardingMock.ts. */
    process,
    handlers: {
      "notes.run": runNotes,
      "course.restoreWord": restoreWord,
      "notes.plan": plan,
      "job.cancel": cancel,
      "transcription.run": transcribe,
      "library.transcript": transcript,
      "notes.publish": publish,
      "notes.decline": decline,
    } satisfies Record<string, (params: unknown) => Json>,
    dispose: () => {
      for (const jobId of [...timersByJob.keys()]) stop(jobId);
    },
  };
}
