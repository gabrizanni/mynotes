import { describe, expect, it } from "vitest";

import { createRpcClient, type RpcClient } from "./client";
import { RpcCode, RpcError } from "./errors";
import { finishedFields, jobAnswer, jobKind, runJob, toJob } from "./jobs";
import { refusalOf } from "./outcome";
import type { Transport } from "./transport";
import { createMockTransport } from "./transports/mock";

const fixtureFree = (): RpcClient => createRpcClient(createMockTransport({ simulate: false, latencyMs: 0 }));

/** A transport that answers `{jobId}` and then sends the given `job.finished` (or nothing). */
function scripted(finished: Record<string, unknown> | null): Transport {
  const listeners = new Set<(method: string, params: unknown) => void>();
  return {
    kind: "mock",
    request: () => {
      if (finished) setTimeout(() => listeners.forEach((listener) => listener("job.finished", { jobId: "job-1", ...finished })), 1);
      return Promise.resolve({ jobId: "job-1" });
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close: () => listeners.clear(),
  };
}

describe("runJob: job-lane methods awaited like direct calls", () => {
  it("resolves with the command's answer from job.finished, after job.started", async () => {
    const rpc = fixtureFree();
    const seen: string[] = [];
    rpc.on("job.started", (event) => seen.push(`started:${event.method}`));
    rpc.on("job.finished", (event) => seen.push(`finished:${event.state}`));
    const answer = await runJob(rpc, "capture.sync", { ifDue: true });
    expect(answer).toEqual({ exitCode: 0, data: { status: "SYNCED", message: null } });
    expect(seen).toEqual(["started:capture.sync", "finished:COMPLETED"]);
    rpc.close();
  });

  it("throws an answer that is not done, and keeps it (a calendar that could not be read)", async () => {
    const rpc = createRpcClient(createMockTransport({ scenario: "schedule-error", simulate: false, latencyMs: 0 }));
    const refused = await runJob(rpc, "capture.connect", { source: { url: "https://calendar.example/x.ics", timezone: "UTC", periodStart: "2026-09-01", periodEnd: "2027-01-31", importMode: "all_timed" } }).catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: RpcCode.NotDone, data: { exitCode: 1 } });
    expect(refusalOf(refused)).toMatchObject({ status: "FAILED", code: "GOOGLE_FEED_UNAVAILABLE" });
    rpc.close();
  });

  it("throws the command's error when the job printed no JSON", async () => {
    const rpc = createRpcClient(scripted({ state: "FAILED", exitCode: 2, error: { code: RpcCode.CliError, message: "The recording app requires macOS or Windows 11" } }));
    const failure = runJob(rpc, "capture.enable", undefined);
    await expect(failure).rejects.toBeInstanceOf(RpcError);
    await expect(failure).rejects.toMatchObject({ code: RpcCode.CliError, method: "capture.enable", message: "The recording app requires macOS or Windows 11" });
  });

  it("times out without cancelling the job, and rejects answers in an unexpected shape", async () => {
    await expect(runJob(createRpcClient(scripted(null)), "capture.disable", undefined, 20)).rejects.toMatchObject({ code: RpcCode.Timeout });
    const odd = { jobId: "job-1", state: "COMPLETED", exitCode: 0, result: { exitCode: 0, data: { status: 3 } } };
    expect(() => jobAnswer("notes.publish", odd)).toThrow(expect.objectContaining({ code: RpcCode.InvalidResult }));
    expect(() => jobAnswer("notes.publish", { jobId: "job-1", state: "CANCELLED" })).toThrow(expect.objectContaining({ code: RpcCode.InternalError }));
  });

  it("publishing is its own kind of job, never a notes run", () => {
    expect(jobKind("notes.publish")).toBe("publish");
    expect(jobKind("capture.connect")).toBe("capture");
    expect(jobKind("notes.run")).toBe("notes");
  });
});

describe("a command that refused", () => {
  const record = (method: string, answer: object) => toJob({ id: "job-1", method, params: { lectureId: "STAT-L01" }, state: "FAILED", startedAt: 1, exitCode: 2, ...answer }).refusal;

  it("keeps its code and its sentence, from the error or from an answer that says it failed", () => {
    const said = { code: "ENGINE_MISSING", message: "Manca il programma che trascrive." };
    expect(record("notes.run", { error: { code: -32001, message: said.message, data: { code: said.code } } })).toEqual(said);
    expect(record("transcription.run", { result: { exitCode: 2, data: { status: "FAILED", ...said } } })).toEqual(said);
    expect(record("lesson.process", { result: { exitCode: 2, data: { status: "FAILED", stage: "TRANSCRIBING", transcription: { status: "FAILED", ...said } } } })).toEqual(said);
    expect(finishedFields({ jobId: "job-1", state: "FAILED", exitCode: 2, error: { code: -32001, message: said.message, data: { code: said.code } } }, "2026-11-26T09:42:00Z").refusal).toEqual(said);
  });

  it("has none when the engine gives no code, or when the run says itself why it stopped", () => {
    expect(record("notes.run", { error: { code: -32603, message: "Traceback" } })).toBeNull();
    expect(record("notes.run", { result: { exitCode: 2, data: { status: "NEEDS_TRANSCRIPT" } } })).toBeNull();
  });
});

describe("the course Word of a finished run", () => {
  const word = "/srv/Words/STAT_COURSE_NOTES.docx";
  const run = (method: string, data: object) => toJob({ id: "job-1", method, params: { lectureId: "STAT-L01" }, state: "COMPLETED", startedAt: 1, result: { exitCode: 0, data } }).word;

  it("is known once the notes are in it, whichever command wrote them", () => {
    const publication = { status: "PUBLISHED", output: word };
    expect(run("lesson.process", { status: "COMPLETED", notes: { status: "COMPLETED", publication } })).toBe(word);
    expect(run("notes.run", { status: "COMPLETED", publication })).toBe(word);
    expect(finishedFields({ jobId: "job-1", state: "COMPLETED", exitCode: 0, result: { exitCode: 0, data: { status: "COMPLETED", publication } } }, "2026-11-26T09:42:00Z").word).toBe(word);
  });

  it("is not while they wait for approval, or when nothing was written", () => {
    expect(run("notes.run", { status: "AWAITING_APPROVAL", publication: { status: "AWAITING_APPROVAL", output: word } })).toBeNull();
    expect(run("notes.run", { status: "NEEDS_REVIEW" })).toBeNull();
  });
});

describe("mock job methods behave like the server's job lane", () => {
  it("turns the recorder on and off through jobs, then updates the dashboard", async () => {
    const rpc = fixtureFree();
    const boards: boolean[] = [];
    rpc.on("capture.changed", (snapshot) => boards.push(snapshot.data?.enabled === true));
    const started = await rpc.call("capture.enable");
    expect(started.jobId).toMatch(/^mock-capture-enable-/);
    expect(started.job).toMatchObject({ method: "capture.enable", state: "RUNNING" });
    expect(await runJob(rpc, "capture.disable", undefined)).toEqual({ exitCode: 0, data: { status: "DISABLED", message: null } });
    expect(boards.at(-1)).toBe(false);
    const jobs = await rpc.call("job.list");
    expect(jobs.jobs.map((job) => [job.method, job.state])).toEqual(expect.arrayContaining([["capture.disable", "COMPLETED"]]));
    rpc.close();
  });

  it("publishes a lesson through a job that answers the publish fixture", async () => {
    const rpc = createRpcClient(createMockTransport({ scenario: "approval", simulate: false, latencyMs: 0 }));
    const run = (await rpc.call("job.list")).jobs.map(toJob).find((job) => job.result?.status === "AWAITING_APPROVAL");
    const candidate = run?.candidate ?? "";
    expect(candidate).toMatch(/course\.candidate\.docx$/);
    const answer = await runJob(rpc, "notes.publish", { lecture: "stat-l06", candidate });
    expect(answer).toMatchObject({ exitCode: 0, data: { status: "PUBLISHED", lecture_id: "STAT-L06" } });
    // Publishing changed the Word it was checked against: the engine takes each candidate once.
    await expect(runJob(rpc, "notes.publish", { lecture: "stat-l07", candidate })).rejects.toThrow("Cumulative Word changed after validation");
    // The lesson's own Word (`word_candidate`) is not one the course's can become.
    const { data } = await rpc.call("notes.batchStatus", { batchId: "b-stat-06" });
    await expect(runJob(rpc, "notes.publish", { lecture: "stat-l06", candidate: data.lessons[0]?.word_candidate ?? "" })).rejects.toThrow("their own explicit publication workflow");
    rpc.close();
  });

  it("processes a lesson from a transcript without transcribing it", async () => {
    const rpc = createRpcClient(createMockTransport({ simulate: true, latencyMs: 0, stageMs: 5 }));
    const stages: string[] = [];
    rpc.on("job.progress", (event) => stages.push(event.stage));
    const finished = new Promise((resolve) => rpc.on("job.finished", resolve));
    const { jobId, job } = await rpc.call("lesson.process", { lectureId: "STAT-L01", transcript: "/tmp/lesson.txt" });
    expect(job?.params).toEqual({ lectureId: "STAT-L01", transcript: "/tmp/lesson.txt" });
    expect((await rpc.call("job.get", { jobId })).lastProgress?.stage).toBe("PREPARING");
    await expect(finished).resolves.toMatchObject({ jobId, state: "COMPLETED" });
    expect(stages).not.toContain("TRANSCRIBING");
    rpc.close();
  });

  it("refuses an audio file and a transcript together, like the server", async () => {
    const rpc = fixtureFree();
    await expect(rpc.call("lesson.process", { lectureId: "STAT-L01", audio: "a.m4a", transcript: "a.txt" })).rejects.toMatchObject({ code: RpcCode.InvalidParams });
    rpc.close();
  });

  it("answers the transcript text of the lesson asked", async () => {
    const rpc = fixtureFree();
    const { data } = await rpc.call("library.transcript", { lectureId: "STAT-L03" });
    expect(data.path.endsWith("STAT-L03.txt")).toBe(true);
    expect(data.text.startsWith("[00:00:00–00:00:20] professor: Good morning.")).toBe(true);
    expect(data).toMatchObject({ truncated: false, encoding: "utf-8" });
    rpc.close();
  });
});
