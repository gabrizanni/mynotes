/** No screen says "done" when the engine answered something else (rpc/outcome.ts). */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadAll, mockApp, type MockAppOptions } from "../../tests/unit/helpers";
import { I18nProvider } from "../i18n";
import { StoreProvider } from "../state";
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
    await user.click(await button("Transcribe all"));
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

  it("says when a recording did not start", async () => {
    const { user, toasts } = await open(<TodayPage />, "default", { answers: { "capture.start": offline } });
    await user.click(await button("Record now"));
    await waitFor(() => expect(toasts()).toEqual(["Recording didn't start. Check the recorder in Settings, then try again."]));
  });

  it("does the same from the palette", async () => {
    const { user, toasts } = await open(<CommandPalette />, "recording", { answers: { "capture.stop": refusal("REJECTED", 2) } }, "2026-11-26T08:47:00Z");
    await user.keyboard("{Control>}k{/Control}");
    await user.type(screen.getByRole("combobox"), "stop");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(toasts()).toEqual(["The recording didn't stop: it may still be running. Try again."]));
  });
});

describe("Verify files and the course notes", () => {
  it("reports a check that did not end well", async () => {
    const { user, toasts } = await open(<LibraryPage route={{ name: "library", course: null, q: "", unassigned: false }} />, "workspace", { answers: { "library.verify": refusal("NEEDS_REVIEW") } });
    await user.click(await button("Verify files"));
    await waitFor(() => expect(toasts()).toEqual(["Couldn't check the files. Try again."]));
  });

  it("does not say an update is undone when it is not", async () => {
    const { user, toasts } = await open(<CoursePage route={{ name: "course", code: "STAT", tab: "notes" }} />, "course", { answers: { "notes.undo": refusal("NEEDS_REVIEW", 1) } });
    await user.click(await button("Undo last update"));
    await user.click(await button("Undo update"));
    await waitFor(() => expect(toasts()).toEqual(["The update couldn't be undone. Close the file in Word and try again."]));
  });
});

describe("Approve & update Word", () => {
  const approve = async (status: string, exitCode = 0) => {
    const job = { "notes.publish": { exitCode, data: { status, lecture_id: "STAT-L06" } } };
    const opened = await open(<GenerateSheet open onClose={vi.fn()} courseCode="STAT" lectureIds={["STAT-L06"]} initialJobId="j-stat-06" />, "approval", { jobResults: job });
    await opened.user.click(await button("Open preview"));
    await opened.user.click(await button(/^Approve/));
    // The preview opening is announced too.
    return { ...opened, toasts: () => opened.toasts().filter((message) => !message.startsWith("Opening ")) };
  };

  it("adds the pages when they are published", async () => {
    const { toasts } = await approve("PUBLISHED");
    await waitFor(() => expect(toasts()).toEqual([expect.stringMatching(/is in your course notes/)]));
  });

  it("says the student's edits are in the way, and never that the pages were added", async () => {
    const { toasts } = await approve("PERSONAL_CONTENT_CONFLICT");
    expect(await screen.findByText(/^Your edits overlap the new Lesson 6\. Nothing was changed\./)).toBeTruthy();
    expect(toasts()).toEqual([]);
  });

  it("asks for a closer look when only some pages went in", async () => {
    const { toasts } = await approve("PARTIALLY_PUBLISHED");
    expect(await screen.findByText("This needs a closer look. Your work is saved.")).toBeTruthy();
    expect(toasts()).toEqual([]);
  });

  it("keeps the approval open when publishing failed", async () => {
    const { toasts } = await approve("AWAITING_APPROVAL", 1);
    await waitFor(() => expect(toasts()).toEqual(["Word couldn't be updated. Close it in Word and try again."]));
    await act(() => Promise.resolve());
    expect(await button(/^Approve/)).toBeTruthy();
  });
});
