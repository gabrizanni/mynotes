/** Every command that changes something must say what "done" is, and nothing else passes for it. */
import { describe, expect, it } from "vitest";

import { createRpcClient } from "./client";
import { RpcCode, RpcError } from "./errors";
import { jobAnswer } from "./jobs";
import { outcomes, refusalOf, requireDone, type Changes, type CommandMethod } from "./outcome";
import { jobRefSchema, jobResults, methods, type JobMethod, type MethodName } from "./schema";
import type { Transport } from "./transport";

const modules = import.meta.glob<{ exitCode: number; data: Record<string, unknown> | null }>("../../tests/fixtures/rpc/*.json", { eager: true, import: "default" });
const fixture = (name: string) => modules[`../../tests/fixtures/rpc/${name}.json`];

/** The methods whose result is a command's `{exitCode, data}`, read from the schemas themselves. */
const commands = [
  ...Object.entries(methods)
    .filter(([, spec]) => "shape" in spec.result && "exitCode" in spec.result.shape && "data" in spec.result.shape)
    .map(([method]) => method),
  ...Object.keys(jobResults),
];
const changing = (Object.entries(outcomes) as [CommandMethod, Changes | "reads"][]).filter((entry): entry is [CommandMethod, Changes] => entry[1] !== "reads");

const answering = (answer: unknown): Transport => ({ kind: "mock", request: () => Promise.resolve(answer), subscribe: () => () => undefined, close: () => undefined });

/** The answer as a screen gets it: through the client for a direct call, through its job otherwise. */
async function through(method: CommandMethod, answer: unknown): Promise<unknown> {
  if (Object.hasOwn(jobResults, method)) return jobAnswer(method as JobMethod, { jobId: "j1", state: "COMPLETED", result: answer as { exitCode: number } });
  const rpc = createRpcClient(answering(answer));
  // The client's rest-parameter overloads do not resolve for a method name picked at run time.
  const call = rpc.call.bind(rpc) as (method: MethodName, params: unknown) => Promise<unknown>;
  return call(method, PARAMS[method]);
}

/** A valid request for each changing method that takes one. */
const PARAMS: Partial<Record<CommandMethod, unknown>> = {
  "profile.save": { background: "Statistics student" },
  "preferences.saveModels": { models: { default: null, overrides: { chat: null, notes: null }, language: "en" }, expectedRevision: "r1" },
  "style.edit": { course: "STAT", style: {} },
  "style.preview": { course: "STAT" },
  "course.add": { name: "Statistics" },
  "course.edit": { code: "STAT", course: {} },
  "course.link": { code: "STAT", path: "/srv/course" },
  "capture.start": { durationMinutes: 60 },
  "capture.confirmTest": { audio: "/srv/test.m4a", audibleConfirmed: true },
  "capture.unsubscribe": { source: "timetable" },
  "capture.setImportMode": { source: "timetable", mode: "courses" },
  "capture.excludeTitle": { source: "timetable", title: "Gym" },
  "capture.addSearch": { source: "timetable", course: "STAT", text: "stat" },
  "capture.removeSearch": { source: "timetable", text: "stat" },
  "capture.addLesson": { lesson: { startsAt: "2026-11-26T08:00:00Z", endsAt: "2026-11-26T09:30:00Z", timezone: "Europe/Rome" } },
  "capture.editLesson": { event: "timetable:1", patch: {} },
  "capture.resetLesson": { event: "timetable:1" },
  "queue.configure": { parallel: 1 },
  "queue.job": { action: "retry", jobId: "q1" },
  "queue.enqueue": { allUntranscribed: true },
  "library.importAudio": { items: [{ path: "/srv/a.m4a" }] },
  "library.importTranscript": { path: "/srv/a.txt", course: "STAT", lesson: 4 },
  "library.finish": { recordingId: "r1" },
  "library.preferAudio": { recordingId: "r1" },
  "library.playable": { path: "/srv/a.m4a" },
  "library.relink": { recordingId: "r1", path: "/srv/a.m4a" },
  "library.excludeAudio": { recordingId: "r1" },
  "library.restoreAudio": { recordingId: "r1" },
  "capture.assign": { assignments: { assignments: [{ recordingID: "r1", courseCode: "STAT" }] } },
  "library.editLesson": { edit: { action: "hide", id: "lesson-1" } },
  "notes.undo": { course: "STAT" },
  "notes.decline": { lecture: "STAT-L06" },
  "notes.restore": { backupId: "b1" },
  "feedback.send": { report: "{}" },
  "feedback.discard": { id: "0123456789abcdef" },
};

describe("the table", () => {
  it("covers every command the app can call, and no other", () => {
    expect(commands.length).toBeGreaterThan(40);
    expect(Object.keys(outcomes).sort()).toEqual([...new Set(commands)].sort());
  });

  // A method that writes must not be filed under "reads" to get past the check.
  it("calls reads only the methods that change nothing", () => {
    const reads = Object.entries(outcomes).filter(([, outcome]) => outcome === "reads").map(([method]) => method);
    expect(reads.sort()).toEqual(
      ["capture.dashboard", "capture.pending", "config.get", "doctor.get", "feedback.pending", "feedback.technical", "library.inspectAudio", "library.list", "library.readNames", "library.transcript", "models.catalog", "notes.batchStatus", "notes.history", "notes.plan", "preferences.get", "provider.status", "queue.status", "style.show", "update.check"].sort(),
    );
  });
});

describe("jobs", () => {
  const started = Object.entries(methods).filter(([, spec]) => spec.result === jobRefSchema).map(([method]) => method);

  // These answer that the work began; how it ended is read from the job (Activity, the sheet).
  it("are awaited for their answer, or only announced as started", () => {
    const announced = ["lesson.process", "notes.run", "provider.login", "speech.installModel", "speech.verify", "transcription.run", "word.installRenderer", "word.verifyRenderer"];
    expect(started.sort()).toEqual([...announced, ...Object.keys(jobResults)].sort());
  });

  it("with an answer are called through runJob, which waits for it", () => {
    const sources = import.meta.glob<string>("../**/*.{ts,tsx}", { eager: true, query: "?raw", import: "default" });
    const direct = new RegExp(`\\.call\\(\\s*"(${Object.keys(jobResults).map((method) => method.replace(".", "\\.")).join("|")})"`);
    const files = Object.entries(sources).filter(([path, source]) => !path.includes(".test.") && direct.test(source));
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(files.map(([path]) => path)).toEqual([]);
  });
});

describe.each(changing)("%s", (method, outcome) => {
  const status = outcome.done[0] ?? null;
  const saved = fixture(method) ?? fixture(`${method}.result`) ?? (method === "models.refresh" ? fixture("models.catalog") : undefined);
  const done = { exitCode: 0, data: { ...(saved?.data ?? {}), ...(status ? { status } : {}) } };

  it("passes when it did what it was asked", async () => {
    await expect(through(method, done)).resolves.toMatchObject({ exitCode: 0 });
  });

  it.each([
    ["put off", { exitCode: 0, data: { ...done.data, status: "DEFERRED" } }],
    ["waiting for a choice", { exitCode: 1, data: { ...done.data, status: "NEEDS_SELECTION" } }],
    ["with a status nobody declared", { exitCode: 0, data: { ...done.data, status: "SOMETHING_NEW" } }],
    ["with its usual status but a failed command", { exitCode: 1, data: done.data }],
  ])("is not done when the answer is %s", async (_name, answer) => {
    const error = await through(method, answer).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RpcError);
    expect(error).toMatchObject({ method, code: RpcCode.NotDone });
    expect(refusalOf(error)?.status).toBe(answer.data.status ?? null);
  });
});

describe("questions", () => {
  it("reads what a preview says, whatever it is", () => {
    const selection = { exitCode: 1, data: { status: "NEEDS_SELECTION" } };
    expect(() => requireDone("course.link", { code: "STAT", path: "/srv", dryRun: true }, selection)).not.toThrow();
    expect(() => requireDone("course.link", { code: "STAT", path: "/srv" }, selection)).toThrow(RpcError);
    const conflict = { exitCode: 0, data: { status: "CONFLICT" } };
    expect(() => requireDone("library.editLesson", { edit: { action: "update", preview: true } }, conflict)).not.toThrow();
    expect(() => requireDone("library.editLesson", { edit: { action: "update", token: "t" } }, conflict)).toThrow(RpcError);
  });

  it("does not take a preview's answer for the real one", () => {
    expect(() => requireDone("course.link", { code: "STAT", path: "/srv" }, { exitCode: 0, data: { status: "READY", saved: false } })).toThrow(RpcError);
  });
});

describe("the transcription queue", () => {
  const skipped = [{ recording_id: "r1", reason: "WAITING", blocking_reasons: [{ message: "The audio is still being written." }] }];

  it("is not done when it left out everything it was given, and says why", () => {
    const nothing = { exitCode: 0, data: { status: "QUEUED", added: 0, completed_reused: 0, skipped } };
    expect(() => requireDone("queue.enqueue", {}, nothing)).toThrow("The audio is still being written.");
  });

  it("is done when it took some, or found nothing to do", () => {
    expect(() => requireDone("queue.enqueue", {}, { exitCode: 0, data: { status: "QUEUED", added: 1, completed_reused: 0, skipped } })).not.toThrow();
    expect(() => requireDone("queue.enqueue", {}, { exitCode: 0, data: { status: "QUEUED", added: 0, completed_reused: 0, skipped: [] } })).not.toThrow();
  });
});

describe("refusalOf", () => {
  it("answers only for a command that did not do it", () => {
    expect(refusalOf(new RpcError("course.link", RpcCode.CliError, "mynotes: no folder"))).toBeNull();
    expect(refusalOf(new Error("offline"))).toBeNull();
    expect(refusalOf(new RpcError("capture.connect", RpcCode.NotDone, "x", { exitCode: 2, data: { status: "FAILED", code: "HTML_LINK" } }))).toEqual({ status: "FAILED", code: "HTML_LINK" });
  });
});
