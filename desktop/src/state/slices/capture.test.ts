import { describe, expect, it, vi } from "vitest";

import { loadAll, mockApp } from "../../../tests/unit/helpers";
import { refusalOf } from "../../rpc";
import { createRpcClient } from "../../rpc/client";
import { createAppStore, initialAppState } from "../app";

const SOURCE = { url: "https://timetable.example.edu/statistics.ics", timezone: "Europe/Rome", periodStart: "2026-09-01", periodEnd: "2027-01-31", importMode: "courses" } as const;

describe("capture actions on the job lane", () => {
  it("connects a calendar once its job ends CONNECTED", async () => {
    const { app } = mockApp();
    await loadAll(app);
    const result = await app.actions.capture.connectCalendar(SOURCE);
    expect(result).toMatchObject({ ok: true, value: { status: "CONNECTED" } });
    app.rpc.close();
  });

  it("reports a calendar the server could not read as a failure, not as connected", async () => {
    const { app } = mockApp("schedule-error");
    await loadAll(app);
    const result = await app.actions.capture.connectCalendar(SOURCE);
    expect(result).toMatchObject({ ok: false, error: "Il calendario Google non è accessibile tramite il feed pubblico." });
    app.rpc.close();
  });

  it("cannot connect a calendar of the older kind without its rules, and changes what any other records at once", async () => {
    const { app } = mockApp("workspace");
    await loadAll(app);
    const refused = await app.actions.capture.connectCalendar({ ...SOURCE, importMode: "mapped" });
    expect(refused).toMatchObject({ ok: false });
    expect(!refused.ok && refusalOf(refused.cause)).toMatchObject({ status: "FAILED", code: "INVALID_SOURCE" });
    const recorded = () => app.store.getState().capture.dashboard?.events.filter((event) => event.sourceID === "google-seminars" && event.eligibility === "SCHEDULED").length;
    const before = recorded();
    expect(before).toBeGreaterThan(0);
    expect(await app.actions.capture.setImportMode("google-seminars", "courses")).toMatchObject({ ok: true, value: { refresh: false } });
    expect(recorded()).toBe(0);
    expect(await app.actions.capture.setImportMode("google-seminars", "all_timed")).toMatchObject({ ok: true });
    expect(recorded()).toBe(before);
    expect((await app.rpc.call("job.list")).jobs.map((job) => job.method)).not.toContain("capture.sync");
    // One that read only the titles of its rules has to be read again.
    expect(await app.actions.capture.setImportMode("uni-timetable", "courses")).toMatchObject({ ok: true, value: { refresh: true } });
    await vi.waitFor(async () => expect((await app.rpc.call("job.list")).jobs.map((job) => job.method)).toContain("capture.sync"));
    app.rpc.close();
  });

  it("turns the recorder on and off and syncs through jobs", async () => {
    const { app } = mockApp();
    await loadAll(app);
    expect(await app.actions.capture.setEnabled(false)).toMatchObject({ ok: true, value: { status: "DISABLED" } });
    expect(app.store.getState().capture.dashboard?.enabled).toBe(false);
    expect(await app.actions.capture.setEnabled(true)).toMatchObject({ ok: true, value: { status: "ENABLED" } });
    expect(await app.actions.capture.syncCalendars("timetable")).toMatchObject({ ok: true, value: { status: "SYNCED" } });
    const methods = (await app.rpc.call("job.list")).jobs.map((job) => job.method);
    expect(methods).toEqual(expect.arrayContaining(["capture.disable", "capture.enable", "capture.sync"]));
    app.rpc.close();
  });
});

describe("what the recorder answers", () => {
  const request = { unassigned: true, title: "Lecture", durationMinutes: 180 };
  const completed = (status: string | null) => ({
    requestId: "r1",
    response: status && { requestID: "r1", status, message: "The recorder's own words" },
    expired: status === null,
  });
  const appThatAnswers = (answer: unknown, early: boolean) => {
    let push: (name: string, params: unknown) => void = () => undefined;
    const say = () => push("capture.requestCompleted", answer);
    const rpc = createRpcClient({
      kind: "mock",
      request: () => {
        if (early) say();
        else setTimeout(say, 1);
        return Promise.resolve({ exitCode: 0, data: { status: "PENDING", requestID: "r1", message: null } });
      },
      subscribe: (listener) => {
        push = listener;
        return () => undefined;
      },
      close: () => undefined,
    });
    return createAppStore(rpc, initialAppState());
  };

  it.each([
    ["RECORDING", true],
    ["REJECTED", false],
    ["FAILED", false],
    [null, false],
  ])("a recording has started only when the recorder says so: %s", async (status, ok) => {
    for (const early of [true, false]) {
      const app = appThatAnswers(completed(status), early);
      const answer = app.actions.capture.start(request);
      expect(app.store.getState().capture.pendingAction).toBe("start");
      expect((await answer).ok).toBe(ok);
      expect(app.store.getState().capture.pendingAction).toBeNull();
    }
  });

  it("says how a recovery ended, and promises nothing when nobody said it", async () => {
    const recovery = { code: "AUDIO_NOTHING_THERE", message: "Non c’è altro audio da recuperare." };
    for (const early of [true, false]) {
      expect(await appThatAnswers({ ...completed("REJECTED"), recovery }, early).actions.capture.recoverAudio()).toEqual({ ok: true, value: recovery });
      expect(await appThatAnswers(completed("PARTIAL"), early).actions.capture.recoverAudio()).toEqual({ ok: true, value: null });
    }
  });
});
