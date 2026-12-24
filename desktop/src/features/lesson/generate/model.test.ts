import { describe, expect, it } from "vitest";

import { mockApp } from "../../../../tests/unit/helpers";
import type { Job } from "../../../rpc";
import { startSync } from "../../../state";
import {
  flowView,
  jobDetails,
  missingTranscripts,
  normalizeLessonList,
  OUTCOME_STATUSES,
  outcomeOf,
  runParams,
  lessonWords,
  sourceChecklist,
  stageTimeline,
  warningsOf,
  DEFAULT_OPTIONS,
} from "./model";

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

describe("outcome mapping", () => {
  it.each([
    ["COMPLETED", "completed", "openWord", "success"],
    ["COMPLETED_WITH_WARNINGS", "warnings", "viewWarnings", "warning"],
    ["NEEDS_TRANSCRIPT", "needsTranscript", "transcribe", "warning"],
    ["PAUSED_QUOTA", "pausedQuota", "resume", "warning"],
    ["PAUSED_AUTH", "pausedAuth", "signIn", "warning"],
    ["PAUSED_NETWORK", "pausedNetwork", "resume", "warning"],
    ["PAUSED_SLEEP", "pausedSleep", "resume", "warning"],
    ["AWAITING_APPROVAL", "awaitingApproval", "openPreview", "warning"],
    ["PARTIALLY_PUBLISHED", "partial", "askAssistant", "warning"],
    ["PERSONAL_CONTENT_CONFLICT", "conflict", "askAssistant", "warning"],
    ["COURSE_WORD_MISSING", "wordMissing", "resume", "warning"],
    ["NEEDS_REVIEW", "needsReview", "askAssistant", "danger"],
    ["STOPPED", "needsReview", "askAssistant", "danger"],
  ])("%s → %s with one fix", (status, kind, fix, tone) => {
    const outcome = outcomeOf(finished("failed", status));
    expect(outcome).toMatchObject({ kind, fix, tone, status });
  });

  it("offers Try again (a new generation) where a rerun or resume can be refused", () => {
    for (const status of ["NEEDS_REVIEW", "STOPPED", "PAUSED_NETWORK", "PAUSED_SLEEP", "SOMETHING_NEW"]) {
      expect(outcomeOf(finished("failed", status))?.retry, status).toBe(true);
    }
    expect(outcomeOf(finished("failed", null))?.retry).toBe(true);
    for (const status of ["COMPLETED", "AWAITING_APPROVAL", "PAUSED_QUOTA", "PAUSED_AUTH", "NEEDS_TRANSCRIPT", "PERSONAL_CONTENT_CONFLICT"]) {
      expect(outcomeOf(finished("failed", status))?.retry, status).toBe(false);
    }
  });

  it("covers every status of the outcome table", () => {
    expect(OUTCOME_STATUSES.sort()).toEqual(
      [
        "AWAITING_APPROVAL",
        "COMPLETED",
        "COMPLETED_WITH_WARNINGS",
        "COURSE_WORD_MISSING",
        "NEEDS_REVIEW",
        "NEEDS_TRANSCRIPT",
        "PARTIALLY_PUBLISHED",
        "PAUSED_AUTH",
        "PAUSED_NETWORK",
        "PAUSED_QUOTA",
        "PAUSED_SLEEP",
        "PERSONAL_CONTENT_CONFLICT",
        "STOPPED",
      ].sort(),
    );
  });

  it("is null while the job runs and the sheet shows the stepper", () => {
    expect(outcomeOf(base)).toBeNull();
    expect(flowView(base)).toEqual({ view: "running", job: base });
    expect(flowView(null)).toEqual({ view: "setup" });
  });

  it("offers Resume only when a batch exists to resume", () => {
    expect(outcomeOf(finished("interrupted", "PAUSED_QUOTA"))?.resumable).toBe(true);
    expect(outcomeOf(finished("interrupted", "PAUSED_QUOTA", { batchId: null }))?.resumable).toBe(false);
    expect(outcomeOf(finished("succeeded", "COMPLETED"))?.resumable).toBe(false);
  });

  it("treats a job the student stopped as paused, not as an error", () => {
    expect(outcomeOf(finished("cancelled", null))).toMatchObject({ kind: "cancelled", status: "CANCELLED", fix: "resume", resumable: true });
  });

  it("never leaks an unknown status: it needs a closer look", () => {
    expect(outcomeOf(finished("failed", "SOMETHING_NEW"))).toMatchObject({ kind: "needsReview", status: "NEEDS_REVIEW" });
    expect(outcomeOf(finished("failed", null))).toMatchObject({ kind: "needsReview" });
    expect(outcomeOf(finished("succeeded", null))).toMatchObject({ kind: "completed" });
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
    const point = (text: string | null, lessonNumber: number | null = null) => ({ text, lessonNumber });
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
    ).toEqual([point("Slide 14 skipped."), point("Check two formulas."), point(reason, 6), point(reason, 7), point(null, 8)]);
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
