/** Windows installs MyNotes without its speech model and LibreOffice: the setup brings them, and Today has the button when one did not arrive. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import config from "../../tests/fixtures/rpc/config.get.json";
import doctorFixture from "../../tests/fixtures/rpc/doctor.get.json";
import setupStatus from "../../tests/fixtures/rpc/setup.status.json";
import { mockApp } from "../../tests/unit/helpers";
import { I18nProvider, type Lang } from "../i18n";
import { toJob } from "../rpc/jobs";
import { StoreProvider, useAppState } from "../state";
import { startSync } from "../state/sync";
import { EMPTY_RECORD, markStep } from "./onboarding/model";
import { OnboardingWindow } from "./onboarding/OnboardingWindow";
import { browserStorage, saveRecord } from "./onboarding/storage";
import { SettingsPage } from "./settings";
import { TodayPage } from "./today/TodayPage";
import { downloadState } from "./useDownload";

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const NO_ROOM = "Per scaricare il modello che trascrive servono 1,7 GB liberi sul disco: libera spazio, poi riprova.";
const NO_NETWORK = "Il download di LibreOffice si è interrotto: controlla la connessione, poi riprova. Riparte da dove era arrivato.";
const running = { id: "speech-0", method: "speech.installModel", params: {}, state: "RUNNING", startedAt: 1_795_600_000 };

beforeEach(() => void vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WINDOWS));
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

/** The app on a computer whose engine downloads the model when it is asked, until `end` says how that went. */
function computer(page: "today" | "setup" | "settings" | "diagnostics", options: { lang?: Lang; jobs?: unknown[]; office?: "missing" | "untried" | "ready" } = {}) {
  let here = false;
  let office = options.office ?? "ready";
  let downloads = 0;
  let offices = 0;
  let checks = 0;
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const emit = (name: string, event: unknown) => listeners.get(name)?.forEach((listener) => listener(event));
  const saved = structuredClone(config) as { data: { providers: Record<string, unknown> } };
  saved.data.providers = { default: "claude" };
  const { app, rpc } = mockApp("default", {
    fixtures: { "config.get": saved, "setup.status": { ...setupStatus, state: "complete" }, "job.list": { jobs: options.jobs ?? [] } },
    answers: {
      "doctor.get": () => {
        checks += 1;
        const doctor = structuredClone(doctorFixture);
        Object.assign(doctor.data.checks.transcription, { status: "missing", executable: "C:\\whisper-cli.exe", model_present: here });
        Object.assign(doctor.data.checks.word, { status: office === "ready" ? "ready" : "missing", executable: office === "missing" ? null : "C:\\soffice.com" });
        return doctor;
      },
      "speech.installModel": () => {
        downloads += 1;
        const jobId = `speech-${downloads}`;
        emit("job.started", { jobId, method: "speech.installModel", params: {} });
        return { jobId };
      },
      "word.installRenderer": () => {
        offices += 1;
        const jobId = `office-${offices}`;
        emit("job.started", { jobId, method: "word.installRenderer", params: {} });
        return { jobId };
      },
    },
  });
  const on = rpc.on.bind(rpc) as (name: string, listener: (event: unknown) => void) => () => void;
  vi.spyOn(rpc, "on").mockImplementation(((name: string, listener: (event: unknown) => void) => {
    listeners.set(name, (listeners.get(name) ?? new Set()).add(listener));
    const off = on(name, listener);
    return () => {
      listeners.get(name)?.delete(listener);
      off();
    };
  }) as typeof rpc.on);
  startSync(app, { onBackendStatus: () => () => undefined });

  function Setup() {
    const route = useAppState((state) => state.ui.route);
    return route.name === "welcome" ? <OnboardingWindow route={route} /> : null;
  }
  if (page === "setup") app.actions.ui.navigate({ name: "welcome", step: "assistant" });
  render(
    <StoreProvider value={app}>
      <I18nProvider lang={options.lang ?? "en"}>
        {page === "today" ? <TodayPage /> : page === "setup" ? <Setup /> : <SettingsPage route={{ name: "settings", section: page === "diagnostics" ? "diagnostics" : "transcription" }} />}
      </I18nProvider>
    </StoreProvider>,
  );
  const end = (outcome: "arrived" | { code: string; message: string }) =>
    act(async () => {
      here = outcome === "arrived";
      emit("job.finished", {
        jobId: `speech-${downloads}`,
        ...(outcome === "arrived" ? { state: "COMPLETED", exitCode: 0, result: { exitCode: 0, data: { status: "INSTALLED" } } } : { state: "FAILED", exitCode: 2, error: { code: -32001, message: outcome.message, data: outcome } }),
      });
      await Promise.resolve();
    });
  const progress = (event: { stage: string; done?: number; total?: number }) => act(() => emit("job.progress", { jobId: `office-${offices}`, ...event }));
  const endOffice = (error?: { code: string; message: string }) =>
    act(async () => {
      if (!error) office = "ready";
      emit("job.finished", {
        jobId: `office-${offices}`,
        ...(error ? { state: "FAILED", exitCode: 2, error: { code: -32001, message: error.message, data: error } } : { state: "COMPLETED", exitCode: 0, result: { exitCode: 0, data: { status: "INSTALLED" } } }),
      });
      await Promise.resolve();
    });
  return { app, end, endOffice, progress, downloads: () => downloads, offices: () => offices, checks: () => checks };
}

describe("the first setup", () => {
  it("downloads the model by itself once the assistant is chosen, and the student goes on", async () => {
    const { app, end, downloads } = computer("setup");
    expect(await screen.findByText(/downloads in the background while you go on: the speech model \(1.6 GB\)\./)).toBeTruthy();
    expect(downloads()).toBe(0);
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("button", { name: /Downloading the speech model/ })).toBeTruthy();
    expect(app.store.getState().ui.route).toEqual({ name: "welcome", step: "sign-in" });

    // It stops: said at the top, with the way to go on, and never tried again and again.
    await end({ code: "UNEXPECTED", message: "MyNotes si è fermato per un errore imprevisto." });
    await userEvent.click(await screen.findByRole("button", { name: /Setup paused/ }));
    expect(screen.getByText(/The speech model wasn't downloaded/)).toBeTruthy();
    expect(downloads()).toBe(1);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(downloads()).toBe(2);
    expect(await screen.findByRole("button", { name: /Downloading the speech model/ })).toBeTruthy();
    await end("arrived");
    expect(await screen.findByRole("button", { name: /Setup done/ })).toBeTruthy();
    expect(downloads()).toBe(2);
  });

  it("goes on with the download that was running when MyNotes was closed", async () => {
    saveRecord(browserStorage(), markStep({ ...EMPTY_RECORD, provider: "claude" }, "assistant", "done"));
    const { downloads } = computer("setup", { jobs: [running] });
    expect(await screen.findByRole("button", { name: /Downloading the speech model/ })).toBeTruthy();
    expect(downloads()).toBe(0);
  });

  it("starts again the one that stopped with it", async () => {
    saveRecord(browserStorage(), markStep({ ...EMPTY_RECORD, provider: "claude" }, "assistant", "done"));
    const { downloads } = computer("setup", { jobs: [{ ...running, state: "INTERRUPTED" }] });
    await waitFor(() => expect(downloads()).toBe(1));
  });
});

describe("Today", () => {
  const row = async () => within(await screen.findByRole("complementary", { name: /Finish setup|Completa/ }));

  it("has one button for the model that is missing, says why it did not arrive, and forgets it when it did", async () => {
    const { end, downloads } = computer("today", { lang: "it" });
    const card = await row();
    expect(await card.findByText("Scarica il modello vocale")).toBeTruthy();
    await userEvent.click(card.getByRole("button", { name: "Scarica il modello" }));
    expect(card.getByText(/intanto puoi usare MyNotes/)).toBeTruthy();
    expect(card.getByRole<HTMLButtonElement>("button", { name: "Scarica il modello" }).disabled).toBe(true);
    await end({ code: "REFUSED", message: NO_ROOM });
    expect(await card.findByText(NO_ROOM)).toBeTruthy();
    await userEvent.click(card.getByRole("button", { name: "Riprova" }));
    expect(downloads()).toBe(2);
    await end("arrived");
    await waitFor(() => expect(screen.queryByText("Scarica il modello vocale")).toBeNull());
  });

  it("follows a download that began before MyNotes was opened", async () => {
    const { end, downloads } = computer("today", { jobs: [running] });
    expect(await (await row()).findByText(/you can use MyNotes in the meantime/)).toBeTruthy();
    await end("arrived");
    await waitFor(() => expect(screen.queryByText("Download the speech model")).toBeNull());
    expect(downloads()).toBe(0);
  });

  it("asks nothing where the setup brings the model with the rest", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    const { checks } = computer("today");
    await row();
    expect(screen.queryByText("Download the speech model")).toBeNull();
    expect(checks()).toBe(0);
  });
});

it("Settings does not start a second download over the one that is running", async () => {
  computer("settings", { jobs: [running] });
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Download model" }).disabled).toBe(true));
});

describe("LibreOffice", () => {
  it("comes with the first setup, with its megabytes, and the student goes on", async () => {
    const { app, end, endOffice, progress, offices } = computer("setup", { office: "missing" });
    expect(await screen.findByText(/the speech model \(1.6 GB\), LibreOffice \(0.4 GB\)\./)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(app.store.getState().ui.route).toEqual({ name: "welcome", step: "sign-in" });
    await end("arrived");
    progress({ stage: "DOWNLOADING", done: 188_000_000, total: 376_000_000 });
    await userEvent.click(await screen.findByRole("button", { name: /Downloading LibreOffice · 50%/ }));
    expect(screen.getByText("188 / 376 MB")).toBeTruthy();
    progress({ stage: "UNPACKING", done: 5_000, total: 20_000 });
    expect(screen.getByText("Getting LibreOffice ready")).toBeTruthy();
    expect(screen.getByText("25%")).toBeTruthy();
    progress({ stage: "TRYING" });
    expect(screen.getByText("Trying LibreOffice")).toBeTruthy();

    // It stops: the reason, and one button that goes on from there.
    await endOffice({ code: "DOWNLOAD_STOPPED", message: NO_NETWORK });
    expect(screen.getByText(/The download stopped: check your connection/)).toBeTruthy();
    expect(offices()).toBe(1);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await endOffice();
    expect(offices()).toBe(2);
    expect(await screen.findByRole("button", { name: /Setup done/ })).toBeTruthy();
  });

  it("of this computer is tried in the first setup, without announcing a download", async () => {
    const { endOffice, end, offices } = computer("setup", { office: "untried" });
    expect((await screen.findByText(/downloads in the background/)).textContent).not.toContain("LibreOffice");
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(offices()).toBe(1));
    await end("arrived");
    await endOffice();
    expect(await screen.findByRole("button", { name: /Setup done/ })).toBeTruthy();
  });

  it("has its button in Today when it did not arrive", async () => {
    const { endOffice } = computer("today", { lang: "it", office: "missing" });
    const card = within(await screen.findByRole("complementary", { name: /Completa/ }));
    await userEvent.click(await card.findByRole("button", { name: "Scarica LibreOffice" }));
    await endOffice({ code: "DOWNLOAD_STOPPED", message: NO_NETWORK });
    expect(await card.findByText(NO_NETWORK)).toBeTruthy();
    await userEvent.click(card.getByRole("button", { name: "Riprova" }));
    await endOffice();
    await waitFor(() => expect(screen.queryByText("Scarica LibreOffice")).toBeNull());
  });

  it("is downloaded from the setup check too", async () => {
    const { endOffice, offices, progress } = computer("diagnostics", { office: "missing" });
    await userEvent.click(await screen.findByRole("button", { name: "Download LibreOffice" }));
    progress({ stage: "DOWNLOADING", done: 94_000_000, total: 376_000_000 });
    expect(screen.getByText("94 / 376 MB")).toBeTruthy();
    await endOffice();
    expect(offices()).toBe(1);
    // Now the button makes a Word: on Windows the same job, that downloads nothing when LibreOffice works.
    await userEvent.click(await screen.findByRole("button", { name: "Try making a Word" }));
    expect(offices()).toBe(2);
  });
});

describe("downloadState", () => {
  const job = (state: string) => toJob({ ...running, state });
  const missing = { status: "missing", model_present: false };
  it.each([
    ["nothing is known yet", undefined, null, false, null],
    ["it works", { status: "ready" }, null, false, null],
    ["it is here, and nobody has tried it", { status: "missing", model_present: true }, job("FAILED"), false, null],
    ["it was never asked for", missing, null, false, "missing"],
    ["it is on its way", missing, job("RUNNING"), false, "downloading"],
    ["the download failed", missing, job("FAILED"), false, "failed"],
    ["the download was interrupted", missing, job("INTERRUPTED"), true, "failed"],
    ["it has just arrived", missing, job("COMPLETED"), true, null],
    ["it arrived once and was deleted", missing, job("COMPLETED"), false, "missing"],
  ] as const)("%s", (_when, check, download, checking, expected) => {
    expect(downloadState("speech", check, download, checking)).toBe(expected);
  });

  const office = (state: string) => toJob({ ...running, method: "word.installRenderer", state });
  it.each([
    ["it is on this computer, and nobody has tried it", { status: "missing", executable: "C:\\soffice.com" }, null, null],
    ["it is on this computer and does not start", { status: "missing", executable: "C:\\soffice.com" }, office("FAILED"), "failed"],
    ["it is not here", { status: "missing", executable: null }, null, "missing"],
    ["the student put one after a failure", { status: "ready", executable: "C:\\soffice.com" }, office("FAILED"), null],
  ] as const)("of LibreOffice: %s", (_when, check, download, expected) => {
    expect(downloadState("office", check, download, false)).toBe(expected);
  });
});
