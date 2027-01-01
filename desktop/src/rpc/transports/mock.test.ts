import { afterEach, describe, expect, it, vi } from "vitest";

import { createRpcClient } from "../client";
import { RpcCode } from "../errors";
import { createMockTransport } from "./mock";

afterEach(() => {
  vi.useRealTimers();
});

describe("mock transport", () => {
  it("serves scenario patches over the base fixture", async () => {
    const now = () => new Date("2026-11-26T08:47:00Z");
    const live = createRpcClient(createMockTransport({ scenario: "recording", simulate: false, latencyMs: 0, now }));
    const { data } = await live.call("capture.dashboard");
    expect(data.runtime.recording).toBe(true);
    expect(data.runtime.currentSession?.event.courseCode).toBe("STAT");
    expect(data.events.length).toBeGreaterThan(5);
  });

  it("fails like the server for a method without fixture", async () => {
    const transport = createMockTransport({ simulate: false, latencyMs: 0 });
    // `memory.show` is a real server method the app does not use yet: no fixture.
    await expect(transport.request("memory.show", {})).rejects.toMatchObject({ code: RpcCode.MethodNotFound });
  });

  it("asks to confirm the files of a lesson whose number changed, like the engine", async () => {
    const client = createRpcClient(createMockTransport({ scenario: "generate", simulate: false, latencyMs: 0 }));
    const row = async (number: number) => (await client.call("library.list")).data.lessons?.find((lesson) => lesson.course === "STAT" && lesson.number === number);
    const renumber = async (id: string, number: number) => {
      const { data } = await client.call("library.editLesson", { edit: { action: "update", id, patch: { number }, preview: true } });
      await client.call("library.editLesson", { edit: { action: "update", id, patch: { number }, token: data.token } });
    };
    const id = (await row(7))?.id ?? "";

    await renumber(id, 9);
    expect(await row(9)).toMatchObject({ id, revision_required: true, review_original: 7, aliases: expect.arrayContaining(["lesson:STAT-L07"]) as string[] });
    await renumber(id, 7); // Back to the number its files were made for: nothing to confirm.
    expect(await row(7)).toMatchObject({ id, revision_required: false });

    await renumber(id, 9);
    await expect(client.call("library.editLesson", { edit: { action: "review-sources", id, transcript: "of-another-lesson" } })).rejects.toMatchObject({ code: RpcCode.CliError });
    await client.call("library.editLesson", { edit: { action: "review-sources", id, transcript: "tstat07" } });
    expect(await row(9)).toMatchObject({ revision_required: false, preferred_transcript: "tstat07" });
  });

  it("sends the bytes of all downloads for the whole setup, like the shell", async () => {
    let at = Date.parse("2026-11-26T09:00:00Z");
    const client = createRpcClient(createMockTransport({ scenario: "first-run", simulate: true, latencyMs: 0, now: () => new Date(at) }));
    const after = async (seconds: number) => {
      at += seconds * 1000;
      return (await client.call("setup.status")) as Record<string, unknown>;
    };
    await client.call("setup.run", { provider: "claude" });
    const downloading = await after(10);
    expect(downloading).toMatchObject({ stage: "components", phase: "download", overallDone: 120_000_000, overallTotal: 1_006_000_000 });
    // 84 s of downloads, then installation (4 s), workspace (2 s) and the test.
    const testing = await after(72 + 8);
    expect(testing).toMatchObject({ stage: "verification", overallDone: 1_006_000_000, overallTotal: 1_006_000_000, bytesDone: null });
    expect(testing.phase ?? null).toBeNull();
  });

  it("simulates a notes job through every stage with notifications", async () => {
    vi.useFakeTimers();
    const client = createRpcClient(createMockTransport({ simulate: true, latencyMs: 1, stageMs: 100, now: () => new Date() }));
    const stages: string[] = [];
    const finished = vi.fn();
    const started = vi.fn();
    client.on("job.started", started);
    client.on("job.progress", (event) => stages.push(event.stage));
    client.on("job.finished", finished);
    const call = client.call("notes.run", { course: "STAT", lessons: "7" });
    await vi.advanceTimersByTimeAsync(5);
    const { jobId } = await call;
    await vi.advanceTimersByTimeAsync(1000);
    expect(stages).toEqual(["CHECKING", "GENERATING", "BUILDING_WORD", "UPDATING_WORD"]);
    // The server's shapes: started carries method and params; the outcome is in result.data.
    expect(started).toHaveBeenCalledWith(expect.objectContaining({ jobId, method: "notes.run", params: { course: "STAT", lessons: "7" } }));
    expect(finished).toHaveBeenCalledWith(expect.objectContaining({ jobId, state: "COMPLETED", exitCode: 0 }));
    expect(finished.mock.lastCall?.[0]).toMatchObject({ result: { exitCode: 0, data: { status: "COMPLETED" } } });
  });
});
