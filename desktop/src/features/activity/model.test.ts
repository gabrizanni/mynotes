import { describe, expect, it } from "vitest";

import { loadAll, mockApp } from "../../../tests/unit/helpers";
import type { Job, Library } from "../../rpc";
import { toJob } from "../../rpc/jobs";
import { deriveActivity, type ActivityModel } from "./model";

async function modelFor(scenario: string): Promise<ActivityModel> {
  const { app } = mockApp(scenario);
  await loadAll(app);
  const state = app.store.getState();
  const jobs = state.jobs.order.map((id) => state.jobs.byId[id]).filter((job): job is Job => job !== undefined);
  return deriveActivity({ queue: state.queue.status, library: state.library.library, jobs, courses: state.capture.dashboard?.courses ?? [] });
}

const modelOf = (job: Record<string, unknown>, folder = true) =>
  deriveActivity({
    queue: { parallel: 1, paused: false, ui_open: true, jobs: [{ id: "a", recording_id: "r1", title: "STAT-L01", status: "COMPLETED", actions: ["finish"], ...job }] },
    library: { recordings: [], lessons: [], folder_configured: folder },
    jobs: [],
    courses: [],
  });

describe("Activity view-model", () => {
  it("splits the default queue into in progress and to check", async () => {
    const model = await modelFor("default");
    expect(model.inProgress.map((row) => row.lesson.lectureId)).toEqual(["STAT-L07"]);
    expect(model.inProgress[0]).toMatchObject({ elapsedSeconds: 412, primary: "cancel", more: [], lesson: { courseName: "Statistics", lessonNumber: 7 } });
    expect(model.toCheck.map((row) => [row.lesson.lectureId, row.reason])).toEqual([["DIRCOM-L02", "review"]]);
    expect(model.readyToTranscribe).toEqual([]);
    expect(model.notes.map((row) => row.chip.status)).toEqual(["PAUSED_QUOTA", "COMPLETED", "COMPLETED"]);
    expect(model.notesNeedingYou).toBe(1);
    expect(model).toMatchObject({ paused: false, parallel: 1, waiting: 0, finishing: 1 });
  });

  it("offers ready recordings oldest first and never a hidden one", async () => {
    const model = await modelFor("workspace");
    expect(model.readyToTranscribe.map((row) => row.recordingId)).toEqual(["rmicro03c41d", "rimp1119b8e2"]);
    expect(model.readyToTranscribe[1]?.lesson).toMatchObject({ courseCode: null, title: "Recording 19 Nov 14:02" });
    expect(model.readyToTranscribe.some((row) => row.recordingId === "rmictest0a")).toBe(false);
    expect(model.history.map((row) => row.lesson.lectureId)).toEqual(["CORPFIN-L03", "MICRO-L04"]);
    expect(model.parallel).toBe(2);
  });

  it("counts waiting and finishing work while paused, running first", async () => {
    const model = await modelFor("paused");
    expect(model.paused).toBe(true);
    expect(model.inProgress.map((row) => row.chip.status)).toEqual(["RUNNING", "QUEUED", "QUEUED", "QUEUED"]);
    expect(model.inProgress.map((row) => row.queuePosition)).toEqual([null, 1, 2, 3]);
    expect(model).toMatchObject({ waiting: 3, finishing: 1 });
    expect(model.toCheck[0]).toMatchObject({ reason: "failed", primary: "retry", more: ["restart", "remove"] });
    // A queued recording is not offered again as ready.
    expect(model.readyToTranscribe.map((row) => row.recordingId)).toEqual([]);
  });

  it("says what holds the queue while a recording waits", () => {
    const held = (status: string) =>
      deriveActivity({
        queue: { parallel: 1, paused: false, ui_open: true, wait_code: "DISK_FULL", jobs: [{ id: "a", recording_id: "r1", title: "STAT-L01", status }] },
        library: null,
        jobs: [],
        courses: [],
      }).hold;
    expect([held("QUEUED"), held("COMPLETED")]).toEqual(["DISK_FULL", null]);
  });

  it("asks to finish saving only what is not saved yet, and hides a TXT copy it cannot write", () => {
    // The engine offers `finish` for every completed transcript: saved, it only writes the copy again.
    const saved = modelOf({ archive_status: "COMPLETED" });
    expect(saved.toCheck).toEqual([]);
    expect(saved.history[0]).toMatchObject({ primary: null, more: ["finish"], archivePending: false });
    expect(modelOf({}, false).history[0]).toMatchObject({ primary: null, more: [] });
    for (const status of ["COMPLETED", "FAILED"]) {
      const pending = modelOf({ status, archive_status: "PENDING" });
      expect(pending.history).toEqual([]);
      expect(pending.toCheck[0]).toMatchObject({ reason: "archive", primary: "finish", more: [], archivePending: true });
    }
  });

  it("carries why a transcription failed, only in words written for the student", () => {
    const job = { status: "FAILED", error: "La registrazione è vuota.", error_code: "AUDIO_DAMAGED" };
    expect(modelOf(job).toCheck[0]?.trouble).toEqual({ code: "AUDIO_DAMAGED", words: "La registrazione è vuota." });
    expect(modelOf({ ...job, error_code: null }).toCheck[0]?.trouble).toEqual({ code: null, words: "La registrazione è vuota." });
    // An older engine: technical words, and no code beside them.
    expect(modelOf({ status: "FAILED", error: "ENGINE_ERROR: Traceback" }).toCheck[0]?.trouble).toBeNull();
  });

  it("drops unknown row actions and gives queued jobs a Remove", () => {
    const model = deriveActivity({
      queue: {
        parallel: 9,
        paused: false,
        ui_open: true,
        jobs: [
          { id: "a", recording_id: "r1", title: "STAT-L01", status: "QUEUED", actions: [] },
          { id: "b", recording_id: "r2", title: "Notes", status: "FAILED", actions: ["explode", "retry"] },
          { id: "c", recording_id: "r3", title: "Odd", status: "SOMETHING_NEW" },
        ],
      },
      library: null,
      jobs: [],
      courses: [{ code: "STAT", name: "Statistics" }],
    });
    expect(model.inProgress[0]).toMatchObject({ primary: "remove", more: [] });
    expect(model.toCheck[0]).toMatchObject({ primary: "retry", more: [] });
    expect(model.parallel).toBe(4);
    // Unknown statuses do not crash and do not land in a section.
    expect([...model.inProgress, ...model.toCheck, ...model.history].some((row) => row.jobId === "c")).toBe(false);
  });

  it.each([
    ["TRANSCRIBING", "transcription", "RUNNING", 2, 0, 0],
    ["GENERATING", "notes", "GENERATING", 1, 1, 0],
    ["PREPARING", "notes", "CHECKING", 1, 0, 1],
  ])("keeps the %s stage and counts it alongside a running queue job", (stage, kind, status, transcribing, writing, otherActive) => {
    const model = deriveActivity({
      queue: { parallel: 1, paused: false, ui_open: true, jobs: [{ id: "q", recording_id: "r", title: "STAT-L01", status: "RUNNING" }] },
      library: null,
      courses: [],
      jobs: [toJob({ id: "j", method: "lesson.process", state: "RUNNING", startedAt: 1, lastProgress: { stage } })],
    });
    expect(model.notes[0]).toMatchObject({ stage, chip: { kind, status }, isLessonProcess: true });
    expect(model).toMatchObject({ transcribing, writing, otherActive });
  });

  it("lists a run of several lessons that stopped by what it still has to write", () => {
    const stop = { code: "offline", next: "resume", cost: "several_requests", requests: 2, batch_id: "b7", lecture_id: "STAT-L07", lectures: ["STAT-L07", "STAT-L08"], written: ["STAT-L06"] };
    const notes = (record: Record<string, unknown>) =>
      deriveActivity({ queue: null, library: null, courses: [], jobs: [toJob({ id: "j1", method: "notes.run", params: { course: "STAT", lessons: "6,7,8" }, state: "RUNNING", startedAt: 1, ...record })] }).notes.map((row) => [row.lessons.map((lesson) => lesson.lessonNumber), row.stoppedAt, row.chain?.position ?? null]);
    expect(notes({ state: "FAILED", finishedAt: 2, stop, result: null })).toEqual([[[7, 8], "STAT-L07", null]]);
    expect(notes({ state: "RUNNING", lastProgress: { stage: "GENERATING", lecture_id: "STAT-L07", position: 2, total: 3 } })).toEqual([[[6, 7, 8], null, 2]]);
  });

  it("lists the last run of each lesson, and an earlier one only while it still speaks for a lesson", () => {
    const run = (id: string, lessons: string, record: { state: string } & Record<string, unknown>) =>
      toJob({ id, method: "notes.run", params: { course: "STAT", lessons }, startedAt: Number(id), ...(record.state === "RUNNING" ? {} : { finishedAt: Number(id) + 1 }), ...record });
    const failed = { state: "FAILED", result: null, stop: { code: "offline", next: "resume", cost: "one_request", batch_id: "b7" } };
    const done = { state: "COMPLETED", result: { status: "COMPLETED", published_to_word: true } };
    const listed = (...jobs: Job[]) => {
      const { notes, notesNeedingYou } = deriveActivity({ queue: null, library: null, courses: [], jobs });
      return [notes.map((row) => row.jobId), notesNeedingYou];
    };
    expect(listed(run("1", "6", failed))).toEqual([["1"], 1]);
    // Written since: the old failure no longer asks for anything.
    expect(listed(run("2", "6", done), run("1", "6", failed))).toEqual([["2"], 0]);
    expect(listed(run("3", "6", { state: "RUNNING" }), run("2", "6", done), run("1", "6", failed))).toEqual([["3"], 0]);
    expect(listed(run("2", "6", done), run("1", "6,7", failed))).toEqual([["2", "1"], 1]);
  });

  it("does not call ready the notes an undo took out of the Word, and forgets a removed lesson", () => {
    const done = toJob({ id: "1", method: "notes.run", params: { course: "STAT", lessons: "6" }, state: "COMPLETED", startedAt: 1, finishedAt: 2, result: { status: "COMPLETED", published_to_word: true } });
    const rows = (...lessons: Array<Record<string, unknown>>) => {
      const library = { recordings: [], lessons: lessons.map((lesson, index) => ({ id: `l${index}`, course: "STAT", number: 6, title: "", recording_ids: [], transcript_ids: [], event_ids: [], hidden: false, ...lesson })) } as unknown as Library;
      return deriveActivity({ queue: null, library, courses: [], jobs: [done] }).notes.map((row) => row.chip.status);
    };
    expect(rows({ in_course_word: true, notes_updated_at: "2026-11-25T09:30:12Z" })).toEqual(["COMPLETED"]);
    expect(rows({ in_course_word: false })).toEqual(["DECLINED"]);
    expect(rows({ in_course_word: false, hidden: true })).toEqual([]);
    // A new lesson has taken the number of the removed one.
    expect(rows({ in_course_word: true, notes_updated_at: "2026-11-25T09:30:12Z" }, { in_course_word: false, hidden: true })).toEqual(["COMPLETED"]);
  });
});
