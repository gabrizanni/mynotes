/** Settings that are saved: twice in a row, while they are read again, and faster than the engine answers. */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import doctorFixture from "../../../tests/fixtures/rpc/doctor.get.json";
import preferencesFixture from "../../../tests/fixtures/rpc/preferences.get.json";
import { dashboardWith, loadAll, mockApp, type Answers } from "../../../tests/unit/helpers";
import { I18nProvider } from "../../i18n";
import { en } from "../../i18n/en";
import { it as italian } from "../../i18n/it";
import { StoreProvider } from "../../state";
import type { SettingsSection } from "../../state/routes";
import { SettingsPage } from ".";

const revealPath = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock("./platform", async (original) => ({ ...(await original<object>()), canReveal: () => true, revealPath }));

const openSystemSettings = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("../onboarding/platform", async (original) => ({ ...(await original<object>()), openSystemSettings }));

beforeEach(() => revealPath.mockReset());

/** The engine's own rule: a save needs the revision of the file as it is now, and changes it. */
function engine() {
  const file = structuredClone(preferencesFixture) as { exitCode: number; data: { revision: string; language: string } & Record<string, unknown> };
  let revision = 1;
  const saved: string[] = [];
  file.data.revision = "r1";
  const answers: Answers = {
    "preferences.get": () => structuredClone(file),
    "preferences.saveModels": (params) => {
      const { models, expectedRevision } = params as { models: { language: string }; expectedRevision: string };
      if (expectedRevision !== file.data.revision) throw Object.assign(new Error("CONFIGURATION_CONFLICT"), { code: -32001, data: { exitCode: 1, code: "CONFIGURATION_CONFLICT" } });
      Object.assign(file.data, models, { revision: `r${(revision += 1)}` });
      saved.push(models.language);
      return structuredClone(file);
    },
  };
  /** A course saved elsewhere: another revision, the same choices. */
  const touch = () => void (file.data.revision = `r${(revision += 1)}`);
  return { answers, saved, touch };
}

async function open(section: SettingsSection, answers: Answers = {}) {
  const { app } = mockApp("default", { answers });
  await loadAll(app);
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <SettingsPage route={{ name: "settings", section }} />
      </I18nProvider>
    </StoreProvider>,
  );
  const toasts = () => app.store.getState().ui.toasts.map((toast) => toast.message);
  return { app, toasts };
}

it("leads out of a microphone that is off", async () => {
  const { app } = mockApp("default", { fixtures: dashboardWith((dashboard) => (dashboard.runtime.microphonePermission = "DENIED")) });
  await loadAll(app);
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <SettingsPage route={{ name: "settings", section: "recording" }} />
      </I18nProvider>
    </StoreProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Open Privacy settings" }));
  expect(openSystemSettings).toHaveBeenCalledWith("microphone");
});

it("on Windows says to download the speech model that is missing, without another setup", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
  const asked: string[] = [];
  const doctor = structuredClone(doctorFixture);
  doctor.data.checks.transcription.status = "missing";
  await open("transcription", { "doctor.get": () => doctor, "speech.installModel": () => void asked.push("model") });
  expect(await screen.findByText(en.settings.transcription.modelMissing)).toBeTruthy();
  expect(screen.queryByRole("button", { name: en.settings.diagnostics.fixes.installation })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Download model" }));
  expect(asked).toEqual(["model"]);
  vi.restoreAllMocks();
});

it("on Windows a speech model that was downloaded is not missing: it is to check, with the engine's own sample", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
  const asked: unknown[] = [];
  const doctor = structuredClone(doctorFixture);
  Object.assign(doctor.data.checks.transcription, { status: "missing", executable: "C:\\whisper-cli.exe", model_present: true });
  const answers: Answers = { "doctor.get": () => doctor, "speech.verify": (params) => void asked.push(params) };
  await open("transcription", answers);
  expect(await screen.findByText(en.settings.transcription.modelUnchecked)).toBeTruthy();
  expect(screen.getByText(en.status.assistant.unchecked)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Download model" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Check transcription" }));
  // The sample is in English: asked for the language of the app, the engine refused in Italian.
  expect(asked).toEqual([undefined]);
  cleanup();
  await open("diagnostics", answers);
  expect(await screen.findByText(en.settings.diagnostics.speechUnchecked)).toBeTruthy();
  vi.restoreAllMocks();
});

describe("the language", () => {
  it("reaches the engine from its own page, every time it is changed", async () => {
    const { answers, saved, touch } = engine();
    const { toasts } = await open("general", answers);
    await userEvent.click(screen.getByRole("radio", { name: "Italiano" }));
    await waitFor(() => expect(saved).toEqual(["it"]));
    touch();
    await userEvent.click(screen.getByRole("radio", { name: "English" }));
    await waitFor(() => expect(saved).toEqual(["it", "en"]));
    expect(toasts()).toEqual([]);
  });
});

describe("the assistant's choices", () => {
  it("are saved twice in a row, with a course saved in between", async () => {
    const { answers, saved, touch } = engine();
    const { toasts } = await open("assistant", answers);
    const separate = await screen.findByRole("switch", { name: /different assistant for notes/i });
    const save = () => screen.getByRole("button", { name: "Save changes" });
    await userEvent.click(separate);
    await userEvent.click(save());
    await waitFor(() => expect(saved).toHaveLength(1));
    touch();
    await userEvent.click(separate);
    await userEvent.click(save());
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(toasts()).toEqual(["Saved."]);
  });

  it("stay as the student set them when the saved ones are read again", async () => {
    const { answers } = engine();
    const { app } = await open("assistant", answers);
    const separate = await screen.findByRole("switch", { name: /different assistant for notes/i });
    const was = separate.getAttribute("aria-checked");
    await userEvent.click(separate);
    await act(() => app.actions.settings.loadPreferences());
    expect(separate.getAttribute("aria-checked")).not.toBe(was);
  });
});

describe("the recording margins", () => {
  it("count every click, however slow the engine is", async () => {
    const sent: number[] = [];
    let release = () => {};
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    await open("recording", {
      "capture.configure": async (params) => {
        sent.push((params as { config: { recordBeforeSeconds: number } }).config.recordBeforeSeconds / 60);
        await slow;
        return undefined;
      },
    });
    const value = () => Number(screen.getByRole("spinbutton", { name: "Start early" }).getAttribute("aria-valuenow"));
    const start = value();
    const more = screen.getAllByRole("button", { name: "Increase" })[0]!;
    for (let click = 0; click < 3; click += 1) await userEvent.click(more);
    expect(value()).toBe(start + 3);
    release();
    await waitFor(() => expect(sent.at(-1)).toBe(start + 3));
    await waitFor(() => expect(value()).toBe(start + 3));
  });
});

describe("a save that failed", () => {
  const down = () => {
    throw new Error("connection closed");
  };

  it("is said over the Save button, with no notice that goes away, until the next try", async () => {
    let works = false;
    const { answers } = engine();
    const { toasts } = await open("assistant", { ...answers, "preferences.saveModels": (params) => (works ? (answers["preferences.saveModels"] as (given: unknown) => unknown)(params) : down()) });
    await userEvent.click(await screen.findByRole("switch", { name: /different assistant for notes/i }));
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect((await screen.findByRole("alert")).textContent).toBe(en.settings.saveFailed);
    expect(toasts()).toEqual([]);
    works = true;
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(toasts()).toEqual([en.settings.saved]));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is said in the card of the setting", async () => {
    await open("recording", { "capture.configure": down });
    await userEvent.click(screen.getAllByRole("button", { name: "Increase" })[0]!);
    const alert = await screen.findByRole("alert");
    expect(alert.closest("section, div")?.parentElement?.parentElement?.contains(screen.getByRole("spinbutton", { name: "Start early" }))).toBe(true);
  });

  it("is a notice when the student is already on another page", async () => {
    let fail = () => {};
    const { app, toasts } = await open("general", { "preferences.saveModels": () => new Promise((_resolve, reject) => (fail = () => reject(new Error("connection closed")))) });
    await userEvent.click(screen.getByRole("radio", { name: "Italiano" }));
    await waitFor(() => expect(app.store.getState().ui.lang).toBe("it"));
    cleanup();
    fail();
    await waitFor(() => expect(toasts()).toHaveLength(1));
  });
});

describe("what a button leads to", () => {
  it("says when a folder cannot be shown", async () => {
    revealPath.mockResolvedValue(false);
    const { toasts } = await open("general");
    await userEvent.click(screen.getAllByRole("button", { name: en.settings.recording.reveal })[0]!);
    await waitFor(() => expect(toasts()).toEqual([en.settings.revealFailed]));
  });

  it("has setup one click away when transcription is not installed", async () => {
    const { app } = await open("transcription", {
      "doctor.get": () => ({ exitCode: 1, data: { status: "not_ready", ready: false, checks: { transcription: { status: "missing" } } } }),
    });
    await userEvent.click(await screen.findByRole("button", { name: "Open setup" }));
    expect(app.store.getState().ui.route).toEqual({ name: "welcome", step: "assistant" });
  });
});

it("counts one lesson and one event in the singular", () => {
  expect(en.calendar.titles.lessons(1, "Mon Nov 30, 09:00")).toBe("1 lesson: Mon Nov 30, 09:00");
  expect(italian.calendar.titles.everything(1, "Orario")).toBe("1 evento di «Orario» non ha un corso, ma viene registrato col microfono: è una lezione?");
});

it("does not ask for a calendar whose end comes before its start", async () => {
  const connect = vi.fn(() => undefined);
  await open("calendars", { "capture.connect": connect });
  await userEvent.type(screen.getByLabelText(/Calendar link/), "https://example.com/a.ics");
  fireEvent.change(screen.getByLabelText(/Until/), { target: { value: "2020-01-01" } });
  await userEvent.click(screen.getByRole("button", { name: "Connect" }));
  expect(screen.getByText("Choose both dates, with the end after the start.")).toBeTruthy();
  expect(connect).not.toHaveBeenCalled();
});
