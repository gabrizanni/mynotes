/** No screen says "done" when the engine answered something else (rpc/outcome.ts). */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { libraryWith, loadAll, mockApp, type MockAppOptions } from "../../tests/unit/helpers";
import { I18nProvider } from "../i18n";
import { RpcCode, RpcError } from "../rpc";
import { StoreProvider } from "../state";
import { startSync } from "../state/sync";
import { ActivityPage } from "./activity";
import { CoursePage } from "./courses";
import { GenerateSheet } from "./lesson";
import { LibraryPage } from "./library";
import { CommandPalette } from "./palette";
import { TodayPage } from "./today";

const NOW = "2026-11-26T09:42:00Z";
const refusal = (status: string, exitCode = 0) => () => ({ exitCode, data: { status, message: null } });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
});

async function open(ui: ReactNode, scenario: string, options: MockAppOptions, now = NOW) {
  vi.setSystemTime(new Date(now));
  const { app } = mockApp(scenario, { now: new Date(now), ...options });
  startSync(app);
  await loadAll(app);
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">{ui}</I18nProvider>
    </StoreProvider>,
  );
  const toasts = () => app.store.getState().ui.toasts.map((toast) => toast.message);
  return { app, toasts, user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }) };
}

const button = (name: string | RegExp) => screen.findByRole("button", { name });

describe("Transcribe all", () => {
  const skipped = [{ recording_id: "r1", reason: "WAITING", blocking_reasons: [{ message: "Attendi." }] }];
  const queued = (added: number, left: unknown[]) => () => ({ exitCode: 0, data: { status: "QUEUED", added, completed_reused: 0, skipped: left, notices: [] } });

  it.each([
    ["counts what the queue took", queued(1, skipped), "1 recording added to the queue. 1 was left out: it isn't ready."],
    ["says when there was nothing to add", queued(0, []), "Nothing new to transcribe: these recordings are queued or done already."],
    ["says it failed when the queue took none", queued(0, skipped), "That didn't work. Check that MyNotes is running, then try again."],
  ])("%s", async (_name, answer, message) => {
    const { user, toasts } = await open(<ActivityPage />, "workspace", { answers: { "queue.enqueue": answer } });
    await user.click(await button(/^Transcribe all/));
    await waitFor(() => expect(toasts()).toEqual([message]));
  });
});

describe("the recorder", () => {
  const offline = () => {
    throw new Error("the recorder does not answer");
  };

  it("does not say it is saving when it could not be stopped", async () => {
    const { user, toasts } = await open(<TodayPage />, "recording", { answers: { "capture.stop": offline } }, "2026-11-26T08:47:00Z");
    await user.click(await button("Stop recording"));
    await waitFor(() => expect(toasts()).toEqual(["The recording didn't stop: it may still be running. Try again."]));
  });

  const NOT_STARTED = "Recording didn't start. Check the recorder in Settings, then try again.";

  it("says next to the button that a recording did not start, until the next try", async () => {
    let works = false;
    const { user, toasts } = await open(<TodayPage />, "default", {
      answers: { "capture.start": () => (works ? { exitCode: 0, data: { status: "PENDING", requestID: "r1", message: null } } : offline()) },
    });
    await user.click(await button("Record now"));
    expect((await screen.findByRole("alert")).textContent).toBe(NOT_STARTED);
    expect(toasts()).toEqual([]);
    works = true;
    await user.click(await button("Record now"));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("asked for from another page, says it there and leads to where it stays", async () => {
    const { app, user, toasts } = await open(<CommandPalette />, "default", { answers: { "capture.start": offline } });
    act(() => app.actions.ui.navigate({ name: "courses" }));
    await user.keyboard("{Control>}k{/Control}");
    await user.type(screen.getByRole("combobox"), "record");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(toasts()).toEqual([NOT_STARTED]));
    const [toast] = app.store.getState().ui.toasts;
    act(() => toast?.action?.run());
    expect(app.store.getState().ui.route.name).toBe("today");
    expect(app.store.getState().capture.startFailure).not.toBeNull();
  });

  it("does the same from the palette", async () => {
    const { user, toasts } = await open(<CommandPalette />, "recording", { answers: { "capture.stop": refusal("REJECTED", 2) } }, "2026-11-26T08:47:00Z");
    await user.keyboard("{Control>}k{/Control}");
    await user.type(screen.getByRole("combobox"), "stop");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(toasts()).toEqual(["The recording didn't stop: it may still be running. Try again."]));
  });
});

describe("Check files again and the course notes", () => {
  it("reports a check that did not end well", async () => {
    const { user, toasts } = await open(<LibraryPage route={{ name: "library", course: null, q: "", unassigned: false }} />, "workspace", { answers: { "library.verify": refusal("NEEDS_REVIEW") } });
    await user.click(await button("More actions"));
    await user.click(screen.getByRole("menuitem", { name: /^Check files again/ }));
    await waitFor(() => expect(toasts()).toEqual(["Couldn't check the files. Try again."]));
  });

  it("does not say an update is undone when it is not", async () => {
    const { user, toasts } = await open(<CoursePage route={{ name: "course", code: "STAT", tab: "notes" }} />, "course", { answers: { "notes.undo": refusal("NEEDS_REVIEW", 1) } });
    await user.click(await button("Undo last update"));
    await user.click(await button("Undo update"));
    expect(await screen.findByText("The update couldn't be undone. If the Word is open, close it and try again.")).toBeTruthy();
    expect(toasts()).toEqual([]);
  });
});

describe("Approve & update Word", () => {
  const approve = async (status: string, exitCode = 0, answers: MockAppOptions["answers"] = {}) => {
    const answer = { "notes.publish.result": { exitCode, data: { status, lecture_id: "STAT-L06" } } };
    const opened = await open(<GenerateSheet open onClose={vi.fn()} courseCode="STAT" lectureIds={["STAT-L06"]} initialJobId="j-stat-06" />, "approval", { fixtures: answer, answers });
    await opened.user.click(await button("Open preview"));
    await opened.user.click(await button(/^Approve/));
    // The preview opening is announced too.
    return { ...opened, toasts: () => opened.toasts().filter((message) => !message.startsWith("Opening ")) };
  };

  it("adds the pages when they are published, and says it once", async () => {
    const { toasts } = await approve("PUBLISHED");
    expect(await screen.findByText("Lesson 6 is in the course Word.")).toBeTruthy();
    expect(toasts()).toEqual([]);
  });

  it("finds the student who left before the pages were in", async () => {
    let publish = () => {};
    const waiting = new Promise<undefined>((resolve) => (publish = () => resolve(undefined)));
    const { toasts } = await approve("PUBLISHED", 0, { "notes.publish": () => waiting });
    cleanup();
    publish();
    await waitFor(() => expect(toasts()).toEqual(["Lesson 6 is in the course Word."]));
  });

  it("says the student's edits are in the way, and never that the pages were added", async () => {
    const { toasts } = await approve("PERSONAL_CONTENT_CONFLICT");
    expect(await screen.findByText(/^Your edits overlap the new Lesson 6\. Nothing was changed\./)).toBeTruthy();
    expect(toasts()).toEqual([]);
  });

  it("says when only some pages went in", async () => {
    const { toasts } = await approve("PARTIALLY_PUBLISHED");
    expect(await screen.findByText(/^The course Word is partly updated/)).toBeTruthy();
    expect(toasts()).toEqual([]);
  });

  it("builds the preview again when the Word moved on, because trying again never works", async () => {
    const outdated = () => Promise.reject(new RpcError("notes.publish", RpcCode.CliError, "Premi «Riprendi».", { exitCode: 2, code: "PREVIEW_OUTDATED" }));
    const { app } = await approve("PUBLISHED", 0, { "notes.publish": outdated });
    const call = vi.spyOn(app.rpc, "call");
    const toast = await waitFor(() => app.store.getState().ui.toasts.find((one) => one.message.includes("changed in the meantime")) ?? Promise.reject(new Error("not said yet")));
    expect(toast.action?.label).toBe("Resume");
    act(() => toast.action?.run());
    await waitFor(() => expect(call).toHaveBeenCalledWith("notes.run", expect.objectContaining({ course: "STAT", resume: expect.any(String) as string })));
  });

  it("keeps the approval open when publishing failed", async () => {
    const { toasts } = await approve("AWAITING_APPROVAL", 1);
    await waitFor(() => expect(toasts()).toEqual(["Word couldn't be updated. Close it in Word and try again."]));
    await act(() => Promise.resolve());
    expect(await button(/^Approve/)).toBeTruthy();
  });
});

describe("approving a run of several lessons", () => {
  const CANDIDATE = "~/Documents/MyNotes/workspace/runs/_course_updates/STAT/b-stat-67/course.candidate.docx";
  const run = {
    id: "j-stat-67",
    method: "notes.run",
    params: { course: "STAT", lessons: "6,7" },
    state: "COMPLETED",
    startedAt: 1795684320,
    finishedAt: 1795684897,
    exitCode: 0,
    lastProgress: { stage: "publication", batch_id: "b-stat-67", lecture_id: "STAT-L07", position: 2, total: 2 },
    result: { exitCode: 0, data: { status: "AWAITING_APPROVAL", batch_id: "b-stat-67", publication: { status: "AWAITING_APPROVAL", candidate: CANDIDATE } } },
  };
  const sheet = <GenerateSheet open onClose={vi.fn()} courseCode="STAT" lectureIds={["STAT-L06", "STAT-L07"]} initialJobId="j-stat-67" />;

  it("publishes their one Word once", async () => {
    const { app, user } = await open(sheet, "approval", { fixtures: { "job.list@approval": { jobs: [run] } } });
    const call = vi.spyOn(app.rpc, "call");
    await user.click(await button("Open preview"));
    await user.click(await button(/^Approve/));
    expect(await screen.findByText("Lessons 6 and 7 are in the course Word.")).toBeTruthy();
    expect(call.mock.calls.filter(([method]) => method === "notes.publish")).toEqual([["notes.publish", { lecture: "STAT-L06", candidate: CANDIDATE }]]);
    expect(app.store.getState().jobs.byId["j-stat-67"]?.result?.status).toBe("COMPLETED");
  });

  it("keeps the new notes at hand when they meet the student's edits", async () => {
    const reason = "Una figura scelta per questa lezione non è disponibile e non è stata inserita.";
    const delivery = { files: [6, 7].map((n) => ({ kind: "standalone", lecture_id: `STAT-L0${n}`, path: `~/runs/lesson-${n}.docx` })) };
    const warned = { ...run, result: { exitCode: 0, data: { ...run.result.data, delivery, warnings: [{ code: "figure_missing", reason, lecture_id: "STAT-L06" }] } } };
    const answer = { "notes.publish.result": { exitCode: 0, data: { status: "PARTIALLY_PUBLISHED", lecture_id: "STAT-L06", conflicts: { "STAT-L07": [{ current: "mine" }] } } } };
    const { user, toasts } = await open(sheet, "approval", { fixtures: { "job.list@approval": { jobs: [warned] }, ...answer } });
    await user.click(await button("Open preview"));
    await user.click(await button(/^Approve/));
    expect(await screen.findByText("Lesson 6: A figure chosen for this lesson isn't available and was left out.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open the new notes: Lesson 6" })).toBeNull();
    await user.click(await button("Open the new notes: Lesson 7"));
    await waitFor(() => expect(toasts().at(-1)).toBe("Opening lesson-7.docx…"));
  });

  /** The app after the student said no to some lessons: the engine says it of each of them, whoever is asking. */
  const after = (...numbers: number[]) => ({ ...libraryWith("approval", ({ lesson }) => numbers.forEach((number) => Object.assign(lesson("STAT", number), { notes_declined: true }))), "job.list@approval": { jobs: [run] } });

  it("asks which ones stay out, and goes on with the others", async () => {
    const { app, user, toasts } = await open(sheet, "approval", { fixtures: { "job.list@approval": { jobs: [run] } } });
    const call = vi.spyOn(app.rpc, "call");
    await user.click(await button("Open preview"));
    await user.click(await button("Don't add them"));
    const asks = within(await screen.findByRole("dialog", { name: "Which notes don't you want in the Word?" }));
    await user.click(asks.getByRole("switch", { name: "Lesson 6" }));
    await user.click(asks.getByRole("button", { name: "Don't add them" }));
    expect(await screen.findByText("Lesson 7 stays out of the Word, even if the preview still shows it.")).toBeTruthy();
    expect(call.mock.calls.filter(([method]) => method === "notes.decline")).toEqual([["notes.decline", { lecture: "STAT-L07", candidate: CANDIDATE }]]);
    expect(toasts().at(-1)).toBe("Not added to the Word. You'll find them on the lesson's page.");
    await user.click(await button(/^Approve/));
    expect(await screen.findByText("Lesson 6 is in the course Word.")).toBeTruthy();
  });

  it("asks only for the others after a restart, and for none when all were refused", async () => {
    await open(<TodayPage />, "approval", { fixtures: after(6) });
    expect(screen.getByRole("button", { name: "Review notes" })).toBeTruthy();
    expect(screen.getAllByText(/Lesson 7/).length).toBeGreaterThan(0);
    cleanup();
    await open(<TodayPage />, "approval", { fixtures: after(6, 7) });
    expect(screen.queryByRole("button", { name: "Review notes" })).toBeNull();
  });

  it("builds again only the pages that still wait", async () => {
    const outdated = () => Promise.reject(new RpcError("notes.publish", RpcCode.CliError, "Premi «Riprendi».", { exitCode: 2, code: "PREVIEW_OUTDATED" }));
    const { app, user } = await open(sheet, "approval", { fixtures: after(6), answers: { "notes.publish": outdated } });
    const call = vi.spyOn(app.rpc, "call");
    await user.click(await button("Open preview"));
    await user.click(await button(/^Approve/));
    const toast = await waitFor(() => app.store.getState().ui.toasts.find((one) => one.action?.label === "Resume") ?? Promise.reject(new Error("not said yet")));
    act(() => toast.action?.run());
    await waitFor(() => expect(call.mock.calls.filter(([method]) => method === "notes.run" || method === "notes.plan").at(-1)?.[1]).toMatchObject({ course: "STAT", lessons: "7" }));
  });

  it("asks for no approval again after a restart", async () => {
    const publish = { id: "j-publish", method: "notes.publish", params: { lecture: "STAT-L06", candidate: CANDIDATE }, state: "COMPLETED", startedAt: 1795685000, finishedAt: 1795685020, exitCode: 0, result: { exitCode: 0, data: { status: "PUBLISHED", candidate: CANDIDATE } } };
    const { app } = await open(<TodayPage />, "approval", { fixtures: { "job.list@approval": { jobs: [publish, run] } } });
    expect(app.store.getState().jobs.byId["j-stat-67"]?.result?.status).toBe("COMPLETED");
    expect(screen.queryByRole("button", { name: "Review notes" })).toBeNull();
  });

  it("still asks when only another candidate was approved, or publishing failed", async () => {
    const other = { id: "j-other", method: "notes.publish", params: { lecture: "STAT-L05", candidate: "~/other.docx" }, state: "COMPLETED", startedAt: 1795685000, exitCode: 0, result: { exitCode: 0, data: { status: "PUBLISHED" } } };
    const failed = { id: "j-failed", method: "notes.publish", params: { lecture: "STAT-L06", candidate: CANDIDATE }, state: "FAILED", startedAt: 1795685000, exitCode: 2, result: null };
    const { app } = await open(<TodayPage />, "approval", { fixtures: { "job.list@approval": { jobs: [failed, other, run] } } });
    expect(app.store.getState().jobs.byId["j-stat-67"]?.result?.status).toBe("AWAITING_APPROVAL");
    expect(screen.getByRole("button", { name: "Review notes" })).toBeTruthy();
  });

  it("approves nothing it could not show", async () => {
    const bare = { ...run, result: { exitCode: 0, data: { status: "AWAITING_APPROVAL", batch_id: "b-stat-67" } } };
    const { user, toasts } = await open(sheet, "approval", { fixtures: { "job.list@approval": { jobs: [bare] }, "notes.batchStatus@approval": { data: { notes_request: null } } } });
    await user.click(await button("Open preview"));
    await waitFor(() => expect(toasts()).toEqual(["The preview isn't there any more. Resume to build it again: your notes are saved."]));
    expect(screen.queryByRole("button", { name: /^Approve/ })).toBeNull();
  });
});

describe("Generate notes", () => {
  it("tells the student who left the page with the sheet open", async () => {
    const { user, toasts } = await open(<GenerateSheet open onClose={vi.fn()} courseCode="STAT" lectureIds={["STAT-L07"]} initialJobId={null} />, "generate", { simulate: true, stageMs: 40 });
    await user.click(await button("Generate notes"));
    await button("Stop");
    cleanup();
    await waitFor(() => expect(toasts()).toEqual(["Lesson 7 is in the course Word."]));
  });

  it("starts for a transcribed lesson whose files are still to gather", async () => {
    const { app, user } = await open(<GenerateSheet open onClose={vi.fn()} courseCode="STAT" lectureIds={["STAT-L06"]} initialJobId={null} />, "generate", {});
    const run = vi.spyOn(app.actions.jobs, "runNotes");
    expect(await screen.findByText("MyNotes looks in the course folder when it starts")).toBeTruthy();
    await user.click(await button("Generate notes"));
    await waitFor(() => expect(run).toHaveBeenCalledWith({ course: "STAT", lessons: "6", quality: "standard" }));
  });
});
