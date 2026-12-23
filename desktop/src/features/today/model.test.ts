import { describe, expect, it } from "vitest";

import { addedLater, libraryWith, loadAll, mockApp, type MockAppOptions } from "../../../tests/unit/helpers";
import type { Job } from "../../rpc";
import { deriveToday, type TodayModel } from "./model";

async function modelFor(scenario: string, iso: string, options: MockAppOptions = {}): Promise<TodayModel> {
  const now = new Date(iso);
  const { app } = mockApp(scenario, { now, ...options });
  await loadAll(app);
  const state = app.store.getState();
  const jobs = state.jobs.order.map((id) => state.jobs.byId[id]).filter((job): job is Job => job !== undefined);
  return deriveToday({
    dashboard: state.capture.dashboard,
    queue: state.queue.status,
    library: state.library.library,
    config: state.config.config,
    jobs,
    now,
  });
}

describe("a lesson the recorder missed", () => {
  const AFTER = "2026-11-26T09:42:00Z";
  const seen = async (session: string | null, audio: Record<string, unknown> | null) => {
    const model = await modelFor("generate", AFTER, { fixtures: addedLater(session, audio) });
    const chip = model.lessons.find((lesson) => lesson.lessonNumber === 7)?.chip;
    return { chip, needs: model.needsYou.filter((need) => need.id === "session:s-stat-07").map((need) => need.reason) };
  };

  it("is no longer missed once its audio is added, and asks for nothing", async () => {
    for (const session of ["MISSED", "FAILED", null]) expect(await seen(session, {})).toEqual({ chip: { kind: "recording", status: "COMPLETED" }, needs: [] });
  });

  it("still asks while it has none, or only what a failed recording saved", async () => {
    expect(await seen("MISSED", null)).toEqual({ chip: { kind: "recording", status: "MISSED" }, needs: ["recordingMissed"] });
    expect(await seen("FAILED", { origin: "MyNotes" })).toEqual({ chip: { kind: "recording", status: "FAILED" }, needs: ["recordingFailed"] });
  });

  it("offers notes for a lesson transcribed without a library folder, not for one to confirm", async () => {
    const generateFor = async (edit: Parameters<typeof libraryWith>[1]) => (await modelFor("generate", AFTER, { fixtures: libraryWith("generate", edit) })).hero.action;
    const stat7 = { kind: "generate", lesson: { lessonNumber: 7 } };
    expect(await generateFor((library) => library.lessons.forEach((lesson) => (lesson.transcript_ids = [])))).toMatchObject(stat7);
    expect(await generateFor(({ lesson }) => Object.assign(lesson("STAT", 7), { revision_required: true }))).not.toMatchObject(stat7);
  });
});

describe("Today view-model", () => {
  it("defaults to Record now with the next lesson in the hero", async () => {
    const model = await modelFor("default", "2026-11-26T09:42:00Z");
    expect(model.hero.action).toEqual({ kind: "record" });
    expect(model.hero.mode).toBe("next");
    expect(model.hero.lesson?.courseName).toBe("Microeconomics");
    expect(model.hero.recorderChip.status).toBe("SCHEDULED");
    expect(model.lessons.map((lesson) => lesson.phase)).toEqual(["past", "next", "later"]);
    expect(model.lessons[0]?.chip).toEqual({ kind: "transcription", status: "RUNNING" });
  });

  it("puts Stop first while a recording is live", async () => {
    const model = await modelFor("recording", "2026-11-26T08:47:00Z");
    expect(model.hero.action).toEqual({ kind: "stop" });
    expect(model.hero.mode).toBe("live");
    expect(model.hero.lesson?.courseCode).toBe("STAT");
    expect(model.hero.startedAt?.toISOString()).toBe("2026-11-26T07:58:40.000Z");
    expect(model.lessons.find((lesson) => lesson.phase === "live")?.lessonNumber).toBe(7);
  });

  it("turns a blocked microphone into the Fix action", async () => {
    const model = await modelFor("error", "2026-11-26T07:51:00Z");
    expect(model.hero.action).toEqual({ kind: "fix", problem: "microphone" });
    expect(model.hero.recorderChip.status).toBe("MIC_BLOCKED");
    expect(model.setup.find((item) => item.id === "microphone")?.done).toBe(false);
  });

  it("offers Review for notes awaiting approval and does not repeat them below", async () => {
    const model = await modelFor("approval", "2026-11-26T09:42:00Z");
    expect(model.hero.action).toMatchObject({ kind: "review", lesson: { courseCode: "STAT", lessonNumber: 6 } });
    expect(model.needsYou.some((item) => item.reason === "notesApproval")).toBe(false);
  });

  it("offers Generate notes for a fresh transcript without notes", async () => {
    const model = await modelFor("generate", "2026-11-26T09:42:00Z");
    expect(model.hero.action).toMatchObject({ kind: "generate", lesson: { lectureId: "STAT-L07" } });
  });

  it("shows tomorrow's lesson and no timeline on an empty day", async () => {
    const model = await modelFor("empty", "2026-11-26T09:42:00Z");
    expect(model.lessons).toEqual([]);
    expect(model.hero.isToday).toBe(false);
    expect(model.hero.lesson?.courseCode).toBe("DIRCOM");
  });

  it("lists what needs the student, most severe first, capped at five", async () => {
    const model = await modelFor("default", "2026-11-26T09:42:00Z");
    expect(model.needsYou.map((item) => item.reason)).toEqual(["notesPausedQuota", "transcriptionToCheck"]);
    expect(model.needsYouTotal).toBe(2);
    expect(model.setup.filter((item) => !item.done).map((item) => item.id)).toEqual(["profile"]);
  });
});
