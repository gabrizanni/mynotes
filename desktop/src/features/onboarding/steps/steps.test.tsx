/** Onboarding steps on a computer where something is already there: nothing asked or promised twice. */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import config from "../../../../tests/fixtures/rpc/config.get.json";
import setupStatus from "../../../../tests/fixtures/rpc/setup.status.json";
import { loadAll, mockApp } from "../../../../tests/unit/helpers";
import { I18nProvider } from "../../../i18n";
import { StoreProvider } from "../../../state";
import { OnboardingProvider } from "../controller";
import { EMPTY_RECORD, markStep, type OnboardingRecord, type StepId } from "../model";
import { browserStorage, loadRecord, saveRecord } from "../storage";
import { ReadyStep } from "./RecordingSteps";
import { AssistantStep } from "./SetupSteps";

const NOW = new Date("2026-11-26T09:42:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

async function open(step: StepId, options: { record?: OnboardingRecord; provider?: string; setup?: string; jobs?: unknown[] }) {
  if (options.record) saveRecord(browserStorage(), options.record);
  const saved = structuredClone(config) as { data: { providers: Record<string, unknown> } };
  saved.data.providers = { default: options.provider ?? "claude" };
  const { app } = mockApp("default", {
    now: NOW,
    fixtures: { "config.get": saved, "setup.status": { ...setupStatus, state: options.setup ?? "complete" }, "job.list": { jobs: options.jobs ?? [] } },
  });
  await loadAll(app);
  const call = vi.spyOn(app.rpc, "call");
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <OnboardingProvider step={step}>{step === "assistant" ? <AssistantStep /> : <ReadyStep />}</OnboardingProvider>
      </I18nProvider>
    </StoreProvider>,
  );
  return { user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }), methods: () => call.mock.calls.map(([method]) => method as string) };
}

describe("the assistant step", () => {
  it("shows the saved assistant as chosen, and announces no download when all is installed", async () => {
    const { user, methods } = await open("assistant", { provider: "agy" });
    expect(await screen.findByText(/already installed/)).toBeTruthy();
    expect(screen.queryByText(/starts the download/)).toBeNull();
    expect(screen.getByRole("radio", { name: /Antigravity/ }).getAttribute("aria-checked")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(loadRecord(browserStorage()).marks.assistant).toBe("done"));
    expect(loadRecord(browserStorage()).provider).toBe("agy");
    expect(methods()).not.toContain("setup.run");
    expect(methods()).not.toContain("preferences.saveModels");
  });

  it("announces the download when MyNotes is not installed yet", async () => {
    await open("assistant", { setup: "idle" });
    expect(await screen.findByText(/starts the download, about 1 GB/)).toBeTruthy();
    expect(screen.queryByText(/already installed/)).toBeNull();
  });
});

describe("the last step", () => {
  const written = (["language", "assistant", "sign-in", "privacy", "first-notes"] as StepId[]).reduce<OnboardingRecord>((record, step) => markStep(record, step, "done"), { ...EMPTY_RECORD, courseCode: "STAT", firstLecture: "STAT-L04" });
  const job = (change: object) => ({ id: "job-1", method: "lesson.process", params: { lectureId: "STAT-L04" }, state: "RUNNING", startedAt: NOW.getTime() / 1000, ...change });

  it("says the first notes are in progress while they are written, and where to find them", async () => {
    await open("ready", { record: written, jobs: [job({ lastProgress: { stage: "GENERATING" } })] });
    const row = () => screen.getByText("First notes").closest("li")?.textContent;
    expect(row()).toContain("In progress");
    expect(row()).not.toContain("Done");
    const message = screen.getByText("Your first notes are being written. When they are ready, open them in Word from Today.");
    // Before the long list: under it, it would be out of the window.
    expect(message.compareDocumentPosition(screen.getByRole("list")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says they are ready once the Word has them", async () => {
    await open("ready", { record: written, jobs: [job({ state: "COMPLETED", exitCode: 0, finishedAt: NOW.getTime() / 1000, result: { exitCode: 0, data: { status: "COMPLETED" } } })] });
    expect(screen.getByText("First notes").closest("li")?.textContent).toContain("Done");
    expect(screen.getByText(/first notes are ready/)).toBeTruthy();
  });

  it("lists under Today only what Today really asks for", async () => {
    await open("ready", { record: written });
    const today = screen.getByText(/^On Today, under Finish setup:/).textContent ?? "";
    expect(today).toContain("Class schedule");
    expect(today).not.toContain("Note style");
    expect(today).not.toContain("What you study");
    expect(screen.getByText(/^In Courses and Settings:/).textContent).toContain("What you study");
  });
});
