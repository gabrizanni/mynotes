/** Onboarding steps on a computer where something is already there: nothing asked or promised twice. */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import config from "../../../../tests/fixtures/rpc/config.get.json";
import doctorFixture from "../../../../tests/fixtures/rpc/doctor.get.json";
import setupStatus from "../../../../tests/fixtures/rpc/setup.status.json";
import { loadAll, mockApp } from "../../../../tests/unit/helpers";
import { I18nProvider } from "../../../i18n";
import { StoreProvider } from "../../../state";
import { OnboardingProvider } from "../controller";
import { EMPTY_RECORD, markStep, type OnboardingRecord, type StepId } from "../model";
import { browserStorage, loadRecord, saveRecord } from "../storage";
import { ReadyStep } from "./RecordingSteps";
import { AssistantStep, SignInStep } from "./SetupSteps";

const NOW = new Date("2026-11-26T09:42:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

async function open(step: StepId, options: { record?: OnboardingRecord; provider?: string; setup?: string; jobs?: unknown[]; agent?: string; speech?: string }) {
  if (options.record) saveRecord(browserStorage(), options.record);
  const saved = structuredClone(config) as { data: { providers: Record<string, unknown> } };
  saved.data.providers = { default: options.provider ?? "claude" };
  const doctor = structuredClone(doctorFixture);
  doctor.data.checks.transcription.status = options.speech ?? "ready";
  const { app } = mockApp("default", {
    now: NOW,
    fixtures: { "doctor.get": doctor, "config.get": saved, "setup.status": { ...setupStatus, state: options.setup ?? "complete" }, "job.list": { jobs: options.jobs ?? [] }, "provider.status": { exitCode: 0, data: { provider: options.provider ?? "claude", status: options.agent ?? "ready", version: "2.3.1" } } },
  });
  await loadAll(app);
  const call = vi.spyOn(app.rpc, "call");
  const { unmount } = render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <OnboardingProvider step={step}>{step === "assistant" ? <AssistantStep /> : step === "sign-in" ? <SignInStep /> : <ReadyStep />}</OnboardingProvider>
      </I18nProvider>
    </StoreProvider>,
  );
  return { unmount, route: () => app.store.getState().ui.route, user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }), methods: () => call.mock.calls.map(([method]) => method as string) };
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

  it("says on Windows that the speech model is still to download", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    const { unmount } = await open("assistant", { speech: "missing" });
    expect(await screen.findByText(/the speech model \(1.6 GB\)/)).toBeTruthy();
    expect(screen.queryByText(/nothing to download/)).toBeNull();
    unmount();
    await open("assistant", { speech: "ready" });
    expect(await screen.findByText(/nothing to download/)).toBeTruthy();
    vi.restoreAllMocks();
  });

  it("announces the download when MyNotes is not installed yet", async () => {
    await open("assistant", { setup: "idle" });
    expect(await screen.findByText(/downloads what MyNotes needs, about \d GB/)).toBeTruthy();
    expect(screen.queryByText(/already installed/)).toBeNull();
  });
});

describe("the sign-in step", () => {
  it("does not ask an engine that is still being installed, and lets the student go on", async () => {
    const { user, methods } = await open("sign-in", { setup: "running" });
    expect(await screen.findByText(/still installing: you can go on/)).toBeTruthy();
    expect(screen.queryByText(/Try again/)).toBeNull();
    expect(methods()).not.toContain("provider.status");
    await user.click(screen.getByRole("button", { name: "Go on" }));
    expect(loadRecord(browserStorage()).marks["sign-in"]).toBe("skipped");
  });

  it("asks as soon as it can", async () => {
    await open("sign-in", {});
    expect(await screen.findByRole("button", { name: "Continue" })).toBeTruthy();
    expect(screen.queryByText(/still installing/)).toBeNull();
  });
});

describe("the last step", () => {
  it("counts a sign-in that was passed over but is there already, and otherwise offers it", async () => {
    const passed = markStep({ ...EMPTY_RECORD, provider: "claude" }, "sign-in", "skipped");
    await open("ready", { record: passed });
    await waitFor(() => expect(loadRecord(browserStorage()).marks["sign-in"]).toBe("done"));
    expect(screen.queryByText(/still have to sign in/)).toBeNull();
  });

  it("offers a sign-in that is missing", async () => {
    const passed = markStep(markStep({ ...EMPTY_RECORD, provider: "claude" }, "sign-in", "skipped"), "first-notes", "skipped");
    const { user, route } = await open("ready", { record: passed, agent: "login_required" });
    expect(await screen.findByText(/still have to sign in to Claude Code/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(route()).toEqual({ name: "welcome", step: "sign-in" });
    expect(loadRecord(browserStorage()).marks["sign-in"]).toBe("skipped");
  });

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
