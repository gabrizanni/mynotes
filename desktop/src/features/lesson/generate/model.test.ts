import { describe, expect, it } from "vitest";

import { mockApp } from "../../../../tests/unit/helpers";
import { knownStatuses } from "../../../components/StatusChip/statusMap";
import { catalogs } from "../../../i18n";
import type { Job, Library } from "../../../rpc";
import { toJob } from "../../../rpc/jobs";
import { startSync } from "../../../state";
import {
  ANSWER_STATUSES,
  flowView,
  halfWritten,
  jobDetails,
  latestNotesJob,
  missingTranscripts,
  normalizeLessonList,
  mayCost,
  outcomeOf,
  resumeParams,
  rewriteParams,
  STOP_CODES,
  runParams,
  runScope,
  lessonWords,
  sourceChecklist,
  stageTimeline,
  warningsOf,
  writtenBy,
  DEFAULT_OPTIONS,
  type Outcome,
} from "./model";
import { outcomeWords } from "./texts";

const base: Job = {
  jobId: "j1",
  kind: "notes",
  state: "running",
  stage: "CHECKING",
  startedAt: "2026-11-26T10:00:00Z",
  courseCode: "STAT",
  lectureIds: ["STAT-L07"],
  batchId: "b1",
  result: null,
};

const finished = (state: string, status: string | null, extra: Partial<Job> = {}): Job => ({
  ...base,
  state,
  stage: null,
  finishedAt: "2026-11-26T10:08:00Z",
  result: status ? { status } : null,
  ...extra,
});

/** As the engine records a run that ended. */
const ended = (state: string, data: Record<string, unknown> | null, extra: Record<string, unknown> = {}): Job =>
  toJob({ id: "j1", method: "notes.run", params: { course: "STAT", lessons: "7" }, state, startedAt: 1, finishedAt: 2, result: data ? { exitCode: 0, data } : null, ...extra });
const stoppedBy = (code: string, next: string, cost: string, message = "…"): Job =>
  ended("FAILED", { status: "FAILED", batch_id: "b1" }, { stop: { code, next, cost, message, batch_id: "b1", lectures: ["STAT-L07"], answer_saved: cost === "free" } });

describe("outcome mapping", () => {
  it.each([
    ["COMPLETED", "completed", "openWord", "success"],
    ["COMPLETED_WITH_WARNINGS", "warnings", "openWord", "warning"],
    ["NEEDS_TRANSCRIPT", "needsTranscript", "transcribe", "warning"],
    ["AWAITING_APPROVAL", "awaitingApproval", "openPreview", "warning"],
    ["PARTIALLY_PUBLISHED", "partial", "askAssistant", "warning"],
    ["PERSONAL_CONTENT_CONFLICT", "conflict", "askAssistant", "warning"],
  ])("%s → %s with one fix", (status, kind, fix, tone) => {
    expect(outcomeOf(ended("COMPLETED", { status }))).toMatchObject({ kind, fix, tone, status, cost: null });
    expect(ANSWER_STATUSES).toContain(status);
  });

  // Every cause has its own words, and the button is the one the engine names (docs/SERVE.md "Why a notes job stopped").
  it.each([
    ["quota_exhausted", "resume", "one_request", { kind: "quota", fix: "resume", cost: "request", status: "PAUSED_QUOTA" }],
    ["sign_in_needed", "resume", "one_request", { kind: "signIn", fix: "signIn", others: ["resume"], cost: "request", status: "PAUSED_AUTH" }],
    ["offline", "resume", "one_request", { kind: "offline", fix: "resume", cost: "request", status: "PAUSED_NETWORK" }],
    ["offline", "regenerate", "one_request", { kind: "offline", fix: "rewrite", cost: "rewrite" }],
    ["computer_slept", "regenerate", "one_request", { kind: "slept", fix: "rewrite", cost: "rewrite", status: "PAUSED_SLEEP" }],
    ["agent_unavailable", "resume", "one_request", { kind: "unavailable", fix: "settings", others: ["resume"] }],
    ["agent_timeout", "regenerate", "one_request", { kind: "timeout", fix: "rewrite" }],
    ["answer_endless", "regenerate", "one_request", { kind: "endless", fix: "rewrite", others: ["settings"] }],
    ["agent_error", "regenerate", "one_request", { kind: "agentError", fix: "rewrite" }],
    ["interrupted", "resume", "free", { kind: "interrupted", fix: "resume", cost: "free" }],
    ["no_answer", "regenerate", "one_request", { kind: "noAnswer", fix: "rewrite", cost: "rewrite" }],
    ["no_lesson_in_answer", "regenerate", "one_request", { kind: "noLesson", fix: "rewrite" }],
    ["files_changed", "regenerate", "one_request", { kind: "filesChanged", fix: "rewrite" }],
    ["older_version", "regenerate", "one_request", { kind: "olderVersion", fix: "rewrite" }],
    ["word_failed", "resume", "free", { kind: "wordFailed", fix: "resume", cost: "free" }],
    ["course_word_missing", "resume", "free", { kind: "wordMissing", fix: "resume", cost: "free", status: "COURSE_WORD_MISSING" }],
    ["disk_full", "resume", "free", { kind: "diskFull", fix: "resume", cost: "free" }],
    ["already_running", "wait", "free", { kind: "running", fix: null, others: [], cost: null }],
    ["course_word_unreadable", "resume", "free", { kind: "wordUnreadable", fix: "resume", cost: "free" }],
    ["course_word_not_writable", "resume", "free", { kind: "wordLocked", fix: "resume", cost: "free" }],
    ["changed_meanwhile", "resume", "free", { kind: "changedMeanwhile", fix: "resume", cost: "free" }],
    ["text_elsewhere", "regenerate", "one_request", { kind: "textElsewhere", fix: "rewrite", cost: "rewrite" }],
    ["lesson_incomplete", "regenerate", "one_request", { kind: "partOnly", fix: "rewrite", cost: "rewrite" }],
  ])("%s, then %s (%s)", (code, next, cost, outcome) => {
    expect(outcomeOf(stoppedBy(code, next, cost))).toMatchObject({ ...outcome, message: "…" });
    expect(STOP_CODES).toContain(code);
  });

  it.each([
    ["PAUSED_QUOTA", { kind: "quota", fix: "resume", status: "PAUSED_QUOTA" }],
    ["PAUSED_AUTH", { kind: "signIn", fix: "signIn", others: ["resume"] }],
    ["PAUSED_NETWORK", { kind: "offline", fix: "resume" }],
    ["PAUSED_SLEEP", { kind: "slept", fix: "resume" }],
    ["TIMED_OUT", { kind: "timeout", fix: "resume" }],
    ["INTERRUPTED", { kind: "interrupted", fix: "resume" }],
    ["FAILED", { kind: "needsReview", fix: "resume" }],
  ])("keeps the reason of a run stopped before an update (%s)", (status, outcome) => {
    expect(outcomeOf(ended("FAILED", { status, batch_id: "b1", message: "Batch paused: provider limit" }))).toMatchObject({ ...outcome, cost: "unsaid" });
  });

  it("never calls ready the notes that stop before the end, and writes only those again", () => {
    const row = (lecture: string, change = {}) => ({ lecture_id: lecture, code: "lesson_incomplete", reason: "Si fermano al minuto 9 di 80.", next: "regenerate", cost: "one_request", ...change });
    const run = (data: Record<string, unknown>) => ended("COMPLETED", { requested_lectures: ["STAT-L06", "STAT-L07"], lectures: ["STAT-L06", "STAT-L07"], batch_id: "b1", ...data });
    const half = run({ status: "COMPLETED_WITH_WARNINGS", incomplete: [row("STAT-L07")] });
    expect(outcomeOf(half)).toMatchObject({ kind: "partWritten", status: "INCOMPLETE", fix: "rewrite", halves: [{ lectureId: "STAT-L07", kept: false }] });
    expect(rewriteParams(half, [])).toMatchObject({ lessons: "7", regenerate: true });
    // The Word kept the fuller notes of before for that lesson alone: no edit of the student is in the way.
    const kept = { status: "PARTIALLY_PUBLISHED", incomplete: [row("STAT-L07", { kept: true })] };
    expect(outcomeOf(run({ ...kept, publication: { conflicts: { "STAT-L07": [{ code: "lesson_incomplete" }] } } }))?.kind).toBe("partWritten");
    expect(outcomeOf(run({ ...kept, publication: { conflicts: { "STAT-L07": [{ code: "lesson_incomplete" }], "STAT-L06": [{ code: "edited" }] } } }))?.kind).toBe("partial");
    expect(outcomeOf(run({ status: "AWAITING_APPROVAL", incomplete: [row("STAT-L07")] }))).toMatchObject({ kind: "awaitingApproval", fix: "openPreview", halves: [{ lectureId: "STAT-L07" }] });
  });

  it("always leaves a way out of a cause it does not know", () => {
    expect(outcomeOf(stoppedBy("meteor", "resume", "free", "È caduto un meteorite."))).toMatchObject({ kind: "needsReview", fix: "resume", others: ["askAssistant", "copyDetails", "rewrite"], message: "È caduto un meteorite." });
    expect(outcomeOf(stoppedBy("stopped", "regenerate", "one_request"))).toMatchObject({ fix: "rewrite", others: ["askAssistant", "copyDetails"] });
  });

  it("works nothing out when the engine gives no reason, and going on asks first", () => {
    for (const status of ["FAILED", "SOMETHING_NEW"]) {
      const outcome = outcomeOf(ended("FAILED", { batch_id: "b1", status, problem: { kind: "ProviderQuotaError" } }));
      expect(outcome).toMatchObject({ kind: "needsReview", fix: "resume", cost: "unsaid", message: null });
      expect(outcome && mayCost(outcome)).toBe(true);
    }
  });

  it("asks before every request the agent may charge for, and only then", () => {
    const asks = (next: string, cost: string) => mayCost(outcomeOf(stoppedBy("offline", next, cost)) as Outcome);
    expect([asks("resume", "free"), asks("resume", "one_request"), asks("regenerate", "one_request")]).toEqual([false, true, true]);
  });

  it("knows a run that never began from one that began and broke", () => {
    expect(outcomeOf(ended("FAILED", null, { error: { message: "boom" } }))).toMatchObject({ kind: "notStarted", fix: "resume", cost: null });
    expect(outcomeOf(ended("FAILED", null, { lastProgress: { stage: "GENERATING", batch_id: "b1" } }))).toMatchObject({ kind: "needsReview", fix: "resume" });
    expect(outcomeOf(ended("COMPLETED", null))).toMatchObject({ kind: "completed" });
  });

  it("is null while the job runs and the sheet shows the stepper", () => {
    expect(outcomeOf(base)).toBeNull();
    expect(flowView(base)).toEqual({ view: "running", job: base });
    expect(flowView(null)).toEqual({ view: "setup" });
  });

  it("treats a job the student stopped as stopped, not as an error, with the price of going on", () => {
    expect(outcomeOf(ended("CANCELLED", null))).toMatchObject({ kind: "cancelled", status: "CANCELLED", tone: "warning", fix: "resume" });
    const writing = { code: "interrupted", next: "regenerate", cost: "one_request", batch_id: "b1" };
    expect(outcomeOf(ended("CANCELLED", null, { stop: writing }))).toMatchObject({ kind: "cancelled", fix: "rewrite", cost: "rewrite" });
  });

  it("asks for the audio when lesson.process stopped before the notes", () => {
    const heard = toJob({ id: "j1", method: "lesson.process", params: { lectureId: "STAT-L07" }, state: "FAILED", startedAt: 1, result: { exitCode: 1, data: { status: "FAILED", stage: "TRANSCRIBING" } } });
    expect(outcomeOf(heard)).toMatchObject({ kind: "needsTranscript", fix: "transcribe" });
  });

  it("has a chip for every end", () => {
    for (const code of [...STOP_CODES, "meteor"]) expect(knownStatuses("notes")).toContain(outcomeOf(stoppedBy(code, "resume", "free"))?.status);
  });
});

describe("the words of an end", () => {
  const who = { assistant: "Codex", lessons: "Lesson 7", count: 1 };
  const said = "La quota dell’assistente AI è finita. Riprendere non costa nulla: la risposta è già salvata.";
  const outcome = outcomeOf(stoppedBy("quota_exhausted", "resume", "free", said)) as Outcome;

  it("are the engine's in Italian, and the app's by cause in English, with the price", () => {
    expect(outcomeWords(catalogs.it, "it", outcome, who)).toEqual({ headline: said, detail: null });
    expect(outcomeWords(catalogs.en, "en", outcome, who)).toEqual({ headline: "Codex's usage limit is reached.", detail: "Resuming costs nothing: the notes are already written." });
  });

  it("for a cause nobody knows are the engine's in Italian only, and in English the ones of its code", () => {
    const unknown = outcomeOf(stoppedBy("meteor", "resume", "free", "È caduto un meteorite.")) as Outcome;
    expect(outcomeWords(catalogs.it, "it", unknown, who).headline).toBe("È caduto un meteorite.");
    expect(outcomeWords(catalogs.en, "en", unknown, who).headline).toBe("This needs a closer look. Your work is saved.");
    const refused = (change: Record<string, unknown> = {}) => outcomeWords(catalogs.en, "en", outcomeOf(ended("FAILED", null, { error: { code: -32001, message: "Il disco è pieno.", data: { code: "DISK_FULL" } }, ...change })) as Outcome, who).headline;
    expect(refused()).toMatch(/^The disk is full/);
    expect(refused({ lastProgress: { stage: "GENERATING", batch_id: "b1" } })).toMatch(/^The disk is full/);
  });

  it("say why the audio got no transcript, when the engine did", () => {
    const heard = (transcription?: object) => outcomeOf(ended("FAILED", { status: "FAILED", stage: "TRANSCRIBING", transcription }, { method: "lesson.process" })) as Outcome;
    const missing = heard({ status: "FAILED", code: "ENGINE_MISSING", message: "Il programma che trascrive non è completo." });
    expect(outcomeWords(catalogs.it, "it", missing, who).headline).toBe("Il programma che trascrive non è completo.");
    expect(outcomeWords(catalogs.en, "en", missing, who).headline).toMatch(/^The transcription engine isn't complete/);
    expect(outcomeWords(catalogs.en, "en", heard(), who).headline).toBe("Lesson 7 has no transcript yet.");
  });

  it("differ for every cause", () => {
    const headlines = STOP_CODES.map((code) => outcomeWords(catalogs.en, "en", outcomeOf(stoppedBy(code, "resume", "free")) as Outcome, who).headline);
    expect(new Set(headlines).size).toBe(STOP_CODES.length);
  });
});

describe("going on", () => {
  const asked = { course: "STAT", lessons: "6,7", quality: "approfondito", instructions: "Esempi svolti", imageLimit: 2 };
  const first = ended("FAILED", { status: "PAUSED_QUOTA", batch_id: "b1" }, { params: asked });

  it("resumes the batch with its own lessons and nothing else: another quality would be paid as a new writing", () => {
    expect(resumeParams(first)).toEqual({ course: "STAT", lessons: "6,7", resume: "b1" });
    // Resumed from the terminal, only the engine names the lessons.
    const bare = ended("FAILED", null, { params: { course: "STAT", resume: "b1" }, stop: { code: "offline", next: "resume", cost: "free", batch_id: "b1", lectures: ["STAT-L06", "STAT-L07"] } });
    expect(resumeParams(bare)).toEqual({ course: "STAT", lessons: "6,7", resume: "b1" });
  });

  it("asks the same again when nothing was saved, never for a new writing", () => {
    expect(resumeParams(ended("FAILED", null, { params: asked }))).toEqual(asked);
  });

  it("writes again with the choices of the run that first asked", () => {
    const resumed = ended("FAILED", { status: "FAILED", batch_id: "b1" }, { id: "j2", params: { course: "STAT", lessons: "6,7", resume: "b1" } });
    expect(rewriteParams(resumed, [resumed, first])).toEqual({ ...asked, regenerate: true });
  });
});

describe("a run that stopped in the saved work of one of its lessons", () => {
  const asked = { course: "STAT", lessons: "5,6,7", quality: "standard" };
  const scope = { requested_lectures: ["STAT-L05", "STAT-L06", "STAT-L07"], already_in_word: ["STAT-L05"] };
  const stop = { code: "word_failed", next: "resume", cost: "free", batch_id: "b3", lecture_id: "STAT-L06", lectures: ["STAT-L06"], written: ["STAT-L07"], requests: 0 };
  const job = ended("FAILED", { status: "FAILED", batch_id: "b3", stop, ...scope }, { params: asked, stop });

  it("speaks for that lesson only: resuming it would do nothing for the others", () => {
    const older = { ...ended("FAILED", { status: "FAILED", batch_id: "b1" }, { params: { ...asked, lessons: "7" } }), jobId: "older" };
    expect(latestNotesJob([job, older], "STAT-L06")?.jobId).toBe("j1");
    expect(latestNotesJob([job, older], "STAT-L07")?.jobId).toBe("older");
    expect(latestNotesJob([job], "STAT-L05")).toBeNull();
  });

  it("writes again what is left, never what the Word had already", () => {
    expect(rewriteParams(job, [job])).toEqual({ ...asked, lessons: "6", regenerate: true });
  });
});

describe("three lessons asked for together", () => {
  const all = ["STAT-L05", "STAT-L06", "STAT-L07"];
  const asked = { course: "STAT", lessons: "5,6,7", quality: "approfondito", instructions: "Esempi svolti" };
  /** The run that stopped at the lesson of this position, with those before it written. */
  const stoppedAt = (index: number, change: Record<string, unknown> = {}, data: Record<string, unknown> = {}, params: Record<string, unknown> = asked) => {
    const left = all.slice(index);
    const stop = { code: "offline", next: "resume", cost: left.length > 1 ? "several_requests" : "one_request", requests: left.length, message: "Il motore spiega.", batch_id: `b${index + 5}`, lecture_id: all[index], lectures: left, written: all.slice(0, index), ...change };
    return ended("FAILED", { status: "FAILED", batch_id: stop.batch_id, requested_lectures: all, lectures: all, already_in_word: [], stop, ...data }, { params, stop });
  };
  const positions = [
    [0, "5,6,7", "STAT-L05"],
    [1, "6,7", "STAT-L06"],
    [2, "7", "STAT-L07"],
  ] as const;

  it.each(positions)("stopped at position %i: only the lessons that are missing are paid again", (index, left) => {
    const job = stoppedAt(index);
    expect(rewriteParams(job, [job])).toEqual({ ...asked, lessons: left, regenerate: true });
    expect(resumeParams(job)).toEqual({ course: "STAT", lessons: left, resume: `b${index + 5}` });
    expect(all.filter((id) => latestNotesJob([job], id))).toEqual(all.slice(index));
  });

  it.each(positions)("stopped at position %i by a lesson that came out short: that one only is short", (index, left, at) => {
    const job = stoppedAt(index, { code: "lesson_incomplete", next: "regenerate" }, { status: "INCOMPLETE_ANSWER" });
    expect(halfWritten(job)).toEqual([at]);
    expect(rewriteParams(job, [job])?.lessons).toBe(left);
    const outcome = outcomeOf(job);
    expect(outcome).toMatchObject({ kind: "partOnly", fix: "rewrite", cost: "rewrite", place: { at: index + 5, requests: 3 - index } });
    // Going on without writing it again makes sense only when others wait.
    expect(outcome?.others.includes("resume")).toBe(index < 2);
  });

  it("always asks before going on, and says how many requests it takes", () => {
    const outcome = outcomeOf(stoppedAt(1));
    expect(outcome).toMatchObject({ kind: "offline", fix: "resume", cost: "request", place: { written: [5], at: 6, requests: 2, toApprove: false } });
    expect(mayCost(outcome as Outcome)).toBe(true);
    expect(outcomeOf(stoppedAt(1, { code: "already_running", next: "wait", cost: "free", requests: 0 }))?.place?.requests).toBeNull();
  });

  it("keeps the choices of the first run however many times it was resumed", () => {
    const first = { ...stoppedAt(0), jobId: "first" };
    const second = { ...stoppedAt(1, {}, {}, { course: "STAT", lessons: "5,6,7", resume: "b5" }), jobId: "second" };
    const third = { ...stoppedAt(2, {}, {}, { course: "STAT", lessons: "6,7", resume: "b6" }), jobId: "third" };
    expect(rewriteParams(third, [third, second, first])).toEqual({ ...asked, lessons: "7", regenerate: true });
    expect(rewriteParams(third, [third])).toEqual({ course: "STAT", lessons: "7", regenerate: true });
  });

  it("offers the ones already written for approval, although it stopped after them", () => {
    const job = stoppedAt(1, {}, { publication: { status: "AWAITING_APPROVAL", candidate: "/srv/c.docx" } });
    expect(outcomeOf(job)).toMatchObject({ others: ["openPreview", "decline"], place: { written: [5], toApprove: true } });
    expect(latestNotesJob([job], "STAT-L05")?.jobId).toBe("j1");
  });

  it("is about all of them also when it was resumed for the last one", () => {
    // The engine names the last job in `requested_lectures`, and every lesson in `lectures`.
    const done = ended("COMPLETED", { status: "COMPLETED", batch_id: "b7", requested_lectures: ["STAT-L07"], lectures: all }, { params: { course: "STAT", lessons: "7", resume: "b7" } });
    expect(writtenBy(done)).toEqual(all);
  });

  it("goes on without a lesson that has no text yet, and says so among the points", () => {
    const row = { lecture_id: "STAT-L06", code: "NO_TRANSCRIPT", reason: "Manca la trascrizione." };
    const data = { requested_lectures: all, lectures: ["STAT-L05", "STAT-L07"], batch_id: "b", lessons_needing_preparation: [row], warnings: [{ lecture_id: "STAT-L06", code: "not_ready", reason: "Manca la trascrizione." }] };
    const done = ended("COMPLETED", { status: "COMPLETED_WITH_WARNINGS", ...data }, { params: asked });
    expect(outcomeOf(done)).toMatchObject({ kind: "warnings", others: expect.arrayContaining(["openLesson"]) as unknown });
    expect(writtenBy(done)).toEqual(["STAT-L05", "STAT-L07"]);
    expect(latestNotesJob([done], "STAT-L06")).toBeNull();
    expect(outcomeOf(ended("FAILED", { ...data, status: "NEEDS_TRANSCRIPT", lectures: [] }, { params: asked }))?.kind).toBe("needsTranscript");
  });
});

describe("what a request would do", () => {
  const library = { lessons: [6, 7].map((number) => ({ id: `l${number}`, course: "STAT", number, title: "", recording_ids: [], transcript_ids: [], event_ids: [], not_recorded: false, hidden: false, revision_required: false, in_course_word: number === 6 })), recordings: [] } as unknown as Library;
  const ids = ["STAT-L06", "STAT-L07"];

  it("is the plan's to say; an older engine leaves it to the library", () => {
    expect(runScope({ status: "PLANNED", already_in_word: [] }, library, ids)).toMatchObject({ done: [], todo: ids, paid: ids });
    for (const plan of [null, { status: "PLANNED" }]) expect(runScope(plan, library, ids)).toMatchObject({ done: ["STAT-L06"], todo: ["STAT-L07"], paid: ["STAT-L07"] });
  });

  it("is free only for an answer that is saved, not for one still being written", () => {
    const work = (answer_saved: boolean) => ({ status: "PLANNED", already_in_word: ["STAT-L06"], saved_work: [{ batch_id: "b", lectures: ["STAT-L07"], answer_saved }] });
    expect(runScope(work(true), library, ids)).toMatchObject({ ready: ["STAT-L07"], paid: [] });
    expect(runScope(work(false), library, ids)).toMatchObject({ ready: [], paid: ["STAT-L07"] });
  });
});

describe("an update that was undone", () => {
  const library = (in_course_word: boolean) =>
    ({ lessons: [{ id: "x", course: "STAT", number: 7, title: "", recording_ids: [], transcript_ids: [], event_ids: [], not_recorded: false, hidden: false, revision_required: false, in_course_word }] }) as unknown as Library;
  const done = finished("succeeded", "COMPLETED");
  const later = new Date("2026-11-26T11:00:00Z");

  it("is said, with the way back, once the engine no longer has it in the Word", () => {
    expect(flowView(done, library(true), later)).toMatchObject({ outcome: { kind: "completed" } });
    expect(flowView(done, library(false), later)).toMatchObject({ outcome: { kind: "undone", fix: "resume" } });
  });

  it("waits for the library to be read again after the run, unless the student undid it", () => {
    const now = new Date("2026-11-26T10:08:03Z");
    expect(flowView(done, library(false), now)).toMatchObject({ outcome: { kind: "completed" } });
    expect(flowView({ ...done, settled: true }, library(false), now)).toMatchObject({ outcome: { kind: "undone" } });
  });
});

describe("stage timeline", () => {
  const now = new Date("2026-11-26T10:03:30Z");
  it("shows elapsed time per stage from progress notifications, never a percentage", () => {
    const timeline = stageTimeline({ ...base, stage: "GENERATING" }, [
      { stage: "CHECKING", startedAt: "2026-11-26T10:00:00Z", finishedAt: "2026-11-26T10:00:40Z" },
      { stage: "GENERATING", startedAt: "2026-11-26T10:00:40Z", finishedAt: null },
    ], now);
    expect(timeline.current).toBe("GENERATING");
    expect(timeline.timings.CHECKING).toEqual({ startedAt: "2026-11-26T10:00:00Z", finishedAt: "2026-11-26T10:00:40Z" });
    expect(timeline.totalSeconds).toBe(210);
    expect(Object.values(timeline).some((value) => typeof value === "number" && value > 0 && value <= 1)).toBe(false);
  });

  it("is done once the job succeeded, and stops the clock at the finish", () => {
    const timeline = stageTimeline(finished("succeeded", "COMPLETED"), [], now);
    expect(timeline.current).toBe("done");
    expect(timeline.totalSeconds).toBe(480);
  });

  it("times the current stage from the job record when the app opened mid-job", () => {
    const timeline = stageTimeline({ ...base, stage: "BUILDING_WORD", stageStartedAt: "2026-11-26T10:02:00Z" }, [], now);
    expect(timeline.current).toBe("BUILDING_WORD");
    expect(timeline.timings).toEqual({ BUILDING_WORD: { startedAt: "2026-11-26T10:02:00Z", finishedAt: null } });
  });
});

describe("sources and parameters", () => {
  it("takes the transcript from the library and the files from notes.plan, in the requested order", async () => {
    const { app, rpc } = mockApp("generate");
    await app.actions.library.refresh();
    const { library } = app.store.getState().library;
    const { data } = await rpc.call("notes.plan", { course: "STAT", lessons: "7" });
    // The transcript is among the gathered files, but it is not a slide.
    expect(sourceChecklist(data, library, ["STAT-L07"])).toEqual([
      { lectureId: "STAT-L07", lessonNumber: 7, transcript: true, files: ["Lecture 7 - Hypothesis testing.pdf", "Appunti personali.docx"] },
    ]);
    expect(sourceChecklist(null, library, ["STAT-L03", "STAT-L07"]).map((row) => row.lessonNumber)).toEqual([3, 7]);
  });

  // What the engine answers before the first notes of a lesson: nothing gathered, and no word on
  // the transcript. It used to read as "no transcript", so notes could never start.
  it("does not take files still to gather for a missing transcript", async () => {
    const { app, rpc } = mockApp("generate");
    await app.actions.library.refresh();
    const { library } = app.store.getState().library;
    const { data } = await rpc.call("notes.plan", { course: "STAT", lessons: "6" });
    expect(data.status).toBe("NEEDS_PREPARATION");
    const rows = sourceChecklist(data, library, ["STAT-L06"]);
    expect(rows).toEqual([{ lectureId: "STAT-L06", lessonNumber: 6, transcript: true, files: null }]);
    expect(missingTranscripts(rows)).toEqual([]);
    expect(missingTranscripts(sourceChecklist(data, library, ["STAT-L99"]))).toHaveLength(1);
  });

  it("reads what the engine wrote for the student, once, and never shows a code", () => {
    const point = (text: string | null, lessonNumber: number | null = null, code: string | null = null) => ({ text, lessonNumber, code });
    const reason = "Una figura scelta per questa lezione non è disponibile e non è stata inserita.";
    expect(
      warningsOf({
        warnings: [
          "Slide 14 skipped.",
          { message: "Check two formulas." },
          3,
          "Slide 14 skipped.",
          { code: "missing_figure", reason, lecture_id: "STAT-L06", word: true },
          { code: "missing_figure", reason, lecture_id: "STAT-L07" },
          { code: "MISSING_TRANSCRIPT", reason: "MISSING_TRANSCRIPT", lecture_id: "STAT-L08" },
          { code: "PARTIAL_TRANSCRIPT", lecture_id: "STAT-L08" },
        ],
      }),
    ).toEqual([point("Slide 14 skipped."), point("Check two formulas."), point(reason, 6, "missing_figure"), point(reason, 7, "missing_figure"), point(null, 8, "MISSING_TRANSCRIPT")]);
    expect(warningsOf(null)).toEqual([]);
  });

  it("finds the Word of the lessons the course notes did not take", () => {
    const files = [
      { kind: "standalone", lecture_id: "STAT-L06", path: "/w/six.docx" },
      { kind: "standalone", lecture_id: "STAT-L07", path: "/w/seven.docx" },
      { kind: "cumulative", path: "/w/all.docx" },
    ];
    const six = { lessonNumber: 6, path: "/w/six.docx" };
    const seven = { lessonNumber: 7, path: "/w/seven.docx" };
    expect(lessonWords({ delivery: { files }, publication: { conflicts: { "STAT-L07": [] } } })).toEqual([seven]);
    expect(lessonWords({ delivery: { files } })).toEqual([six, seven]);
    expect(lessonWords({ status: "PERSONAL_CONTENT_CONFLICT" })).toEqual([]);
  });

  it("maps the sheet options onto notes.run flags", () => {
    expect(runParams("STAT", [5, 6, 7], DEFAULT_OPTIONS)).toEqual({ course: "STAT", lessons: "5,6,7", quality: "standard" });
    expect(
      runParams("STAT", [7], { quality: "approfondito", instructions: " Show every step ", imageLimit: 2, focusLecturer: true, contextLessons: "4, 5" }),
    ).toEqual({ course: "STAT", lessons: "7", quality: "approfondito", instructions: "Show every step", imageLimit: 2, speakerFocus: "professor", contextLessons: "4,5" });
    expect(normalizeLessonList("2–4 6")).toBe("2-4,6");
    expect(normalizeLessonList("lesson four")).toBeNull();
  });

  it("keeps codes for Copy details only", () => {
    expect(jobDetails(finished("failed", "NEEDS_REVIEW", { exitCode: 4 }))).toContain("status: NEEDS_REVIEW\nbatch: b1\nexit code: 4");
  });
});

describe("mock notes job", () => {
  it("walks the four stages with real elapsed times, then completes", async () => {
    const { app } = mockApp("default", { simulate: true });
    startSync(app);
    const jobId = await app.actions.jobs.runNotes({ course: "STAT", lessons: "7" });
    await new Promise((resolve) => setTimeout(resolve, 80));
    const state = app.store.getState().jobs;
    expect(state.byId[jobId]?.result?.status).toBe("COMPLETED");
    expect(state.stages[jobId]?.map((timing) => timing.stage)).toEqual(["CHECKING", "GENERATING", "BUILDING_WORD", "UPDATING_WORD"]);
    app.rpc.close();
  });

  it("stops where the scenario pauses it, and Resume finishes the same batch", async () => {
    const { app } = mockApp("notes-quota", { simulate: true });
    startSync(app);
    const jobId = await app.actions.jobs.runNotes({ course: "STAT", lessons: "7" });
    await new Promise((resolve) => setTimeout(resolve, 60));
    const paused = app.store.getState().jobs.byId[jobId];
    expect(paused?.result?.status).toBe("PAUSED_QUOTA");
    expect(app.store.getState().jobs.stages[jobId]?.at(-1)?.stage).toBe("GENERATING");
    const resumed = await app.actions.jobs.runNotes({ course: "STAT", lessons: "7", resume: paused?.batchId ?? "" });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(app.store.getState().jobs.byId[resumed]?.result?.status).toBe("COMPLETED");
    app.rpc.close();
  });

  it("cancels a running job and keeps it resumable", async () => {
    const { app } = mockApp("default", { simulate: true });
    startSync(app);
    const jobId = await app.actions.jobs.runNotes({ course: "STAT", lessons: "7" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await app.actions.jobs.cancel(jobId);
    await new Promise((resolve) => setTimeout(resolve, 60));
    const job = app.store.getState().jobs.byId[jobId];
    expect(job?.state).toBe("cancelled");
    expect(job && outcomeOf(job)?.kind).toBe("cancelled");
    app.rpc.close();
  });
});
