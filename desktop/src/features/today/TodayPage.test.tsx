import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import config from "../../../tests/fixtures/rpc/config.get.json";
import { addedLater, dashboardWith, libraryWith, loadAll, mockApp, type MockAppOptions } from "../../../tests/unit/helpers";
import { I18nProvider } from "../../i18n";
import { StoreProvider } from "../../state";
import { consumeImportRequest } from "../library/importRequest";
import { TodayPage } from "./TodayPage";

const openSystemSettings = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("../onboarding/platform", async (original) => ({ ...(await original<object>()), openSystemSettings }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

async function renderToday(scenario: string, iso: string, lang: "en" | "it" = "en", options: MockAppOptions = {}) {
  vi.setSystemTime(new Date(iso));
  const { app } = mockApp(scenario, { now: new Date(iso), ...options });
  await loadAll(app);
  render(
    <StoreProvider value={app}>
      <I18nProvider lang={lang}>
        <TodayPage />
      </I18nProvider>
    </StoreProvider>,
  );
  return app;
}

describe("TodayPage", () => {
  it("renders one h1 and exactly one primary action per state", async () => {
    await renderToday("default", "2026-11-26T09:42:00Z");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const hero = screen.getByRole("region", { name: "Microeconomics" });
    expect(within(hero).getByRole("button", { name: "Record now" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Needs you" })).toBeTruthy();
  });

  it.each([
    ["recording", "2026-11-26T08:47:00Z", "Stop recording"],
    ["error", "2026-11-26T07:51:00Z", "Open Privacy settings"],
    ["approval", "2026-11-26T09:42:00Z", "Review notes"],
    ["generate", "2026-11-26T09:42:00Z", "Generate notes"],
  ])("hero action for %s", async (scenario, iso, label) => {
    await renderToday(scenario, iso);
    expect(screen.getByRole("button", { name: label })).toBeTruthy();
  });

  it.each(["generate", "approval"])("a lecture can be recorded also while notes wait: %s", async (scenario) => {
    const app = await renderToday(scenario, "2026-11-26T09:42:00Z");
    const call = vi.spyOn(app.rpc, "call");
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Record now" }));
    await waitFor(() => expect(call.mock.calls.map(([method]) => method as string)).toContain("capture.start"));
  });

  it("says once that nothing is scheduled", async () => {
    await renderToday("default", "2026-11-26T09:42:00Z", "it", { fixtures: dashboardWith((dashboard) => (dashboard.events = [])) });
    expect(screen.getAllByText("Nessuna lezione in programma")).toHaveLength(1);
  });

  it("names the assistant that writes the notes, not always the same one", async () => {
    const fixture = structuredClone(config) as { data: { providers: Record<string, unknown> } };
    fixture.data.providers = { default: "agy" };
    await renderToday("default", "2026-11-26T09:42:00Z", "en", { fixtures: { "config.get": fixture } });
    expect(screen.getByText("Antigravity's usage limit is reached.")).toBeTruthy();
  });

  it("opens the Word of notes another app has just written", async () => {
    const fixtures = libraryWith("generate", ({ lesson }) => Object.assign(lesson("STAT", 7), { in_course_word: true, notes_updated_at: "2026-11-26T09:30:12Z", course_word: "/srv/Words/Statistics.docx" }));
    const app = await renderToday("generate", "2026-11-26T09:42:00Z", "en", { fixtures: { ...fixtures, "job.list": { jobs: [] } } });
    const notes = within(screen.getByRole("region", { name: "Notes" }));
    expect(notes.getByRole("link", { name: /Statistics · Lesson 7/ }).getAttribute("href")).toBe("#/lessons/STAT-L07");
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(notes.getByRole("button", { name: "Open in Word" }));
    await waitFor(() => expect(app.store.getState().ui.toasts.map((toast) => toast.message)).toEqual([expect.stringContaining("Statistics.docx")]));
  });

  describe("says what works now", () => {
    const NOW = "2026-11-26T09:42:00Z";
    const job = (stage: string, method = "lesson.process") => ({ "job.list": { jobs: [{ id: "j1", method, params: { lectureId: "STAT-L07" }, state: "RUNNING", startedAt: Date.parse(NOW) / 1000 - 492, lastProgress: { stage } }] } });
    it("in the words of Activity, with the way to the lesson, and the hero does not contradict it", async () => {
      await renderToday("to-transcribe", NOW, "it", { fixtures: { "job.list@to-transcribe": job("TRANSCRIBING")["job.list"] } });
      const now = within(screen.getByRole("region", { name: "In corso" }));
      expect(now.getByRole("status").textContent).toBe("Il modello sta trascrivendo l'audio su questo computer");
      expect(now.getByText("da 8 min 12 s")).toBeTruthy();
      expect(now.getByRole("listitem", { current: "step" }).textContent).toBe("Trascrizione");
      expect(now.getByRole("link", { name: "Statistics · Lezione 7" }).getAttribute("href")).toBe("#/lessons/STAT-L07");
      expect(now.getByRole("link", { name: "Apri Attività" }).getAttribute("href")).toBe("#/activity");
      expect(screen.getByText(/^Si registra da sola\./)).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/[Nn]ulla in attesa/);
    });

    it("names who writes the notes", async () => {
      await renderToday("generate", NOW, "it", { fixtures: job("GENERATING") });
      expect(within(screen.getByRole("region", { name: "In corso" })).getByRole("status").textContent).toMatch(/sta scrivendo gli appunti$/);
    });

    it("says that a paused queue waits for the student, and nothing when nothing works", async () => {
      await renderToday("paused", NOW, "it");
      expect(screen.getByText("Trascrizione in pausa: 3 registrazioni aspettano. Riprendi da Attività.")).toBeTruthy();
      cleanup();
      await renderToday("generate", NOW, "it");
      expect(screen.queryByRole("region", { name: "In corso" })).toBeNull();
    });

    it("says why a lesson got no transcript, when the engine did", async () => {
      const refused = { status: "FAILED", stage: "TRANSCRIBING", transcription: { status: "FAILED", code: "ENGINE_MISSING", message: "Il programma che trascrive non è completo." } };
      const ended = { jobs: [{ id: "j1", method: "lesson.process", params: { lectureId: "STAT-L07" }, state: "FAILED", exitCode: 2, startedAt: Date.parse(NOW) / 1000 - 60, finishedAt: Date.parse(NOW) / 1000 - 50, result: { exitCode: 2, data: refused } }] };
      await renderToday("to-transcribe", NOW, "it", { fixtures: { "job.list@to-transcribe": ended } });
      expect(screen.getByText("Il programma che trascrive non è completo.")).toBeTruthy();
      cleanup();
      await renderToday("to-transcribe", NOW, "en", { fixtures: { "job.list@to-transcribe": ended } });
      expect(screen.getByText(/^The transcription engine isn't complete/)).toBeTruthy();
    });

    it("opens the sheet of the notes here, without another page with the same button", async () => {
      const app = await renderToday("generate", NOW, "it");
      // The hero asks for something: "all in order" would contradict it.
      expect(screen.queryByText("Tutto in ordine.")).toBeNull();
      await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Crea gli appunti" }));
      expect(await screen.findByRole("dialog", { name: /Lezione 7 · Statistics/ })).toBeTruthy();
      expect(app.store.getState().ui.route.name).toBe("today");
    });
  });

  it("opens the lessons of the day from their row", async () => {
    await renderToday("default", "2026-11-26T09:42:00Z");
    const day = within(screen.getByRole("region", { name: "Today's lessons" }));
    expect(day.getByRole("link", { name: "Statistics" }).getAttribute("href")).toBe("#/lessons/STAT-L07");
  });

  it("shows the empty day with an import action", async () => {
    await renderToday("empty", "2026-11-26T09:42:00Z");
    expect(screen.getByText("No lessons today.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Import a recording" })).toBeTruthy();
  });

  it("speaks Italian without leaking backend codes", async () => {
    await renderToday("default", "2026-11-26T09:42:00Z", "it");
    expect(screen.getByRole("heading", { level: 1, name: "Oggi" })).toBeTruthy();
    expect(screen.getByText("In pausa")).toBeTruthy();
    // Why the notes stopped, as the engine says it.
    expect(screen.getByText(/^La quota dell’assistente AI è finita\. Riprendere costa/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/PAUSED_QUOTA|NEEDS_REVIEW|AWAITING_APPROVAL/);
  });

  describe("does what the button of a problem says", () => {
    const click = (name: string) => userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name }));
    const toasts = (app: Awaited<ReturnType<typeof renderToday>>) => app.store.getState().ui.toasts.map((toast) => toast.message);

    it("opens the system settings when the microphone is off", async () => {
      const app = await renderToday("error", "2026-11-26T07:51:00Z");
      await click("Open Privacy settings");
      expect(openSystemSettings).toHaveBeenCalledWith("microphone");
      expect(app.store.getState().ui.route.name).toBe("today");
    });

    it("restarts the recorder", async () => {
      const app = await renderToday("default", "2026-11-26T09:42:00Z", "en", { fixtures: dashboardWith((dashboard) => Object.assign(dashboard, { enabled: true, running: false })) });
      const call = vi.spyOn(app.rpc, "call");
      await click("Restart recorder");
      await waitFor(() => expect(toasts(app)).toEqual(["The recorder is running again."]));
      expect(call.mock.calls[0]?.[0]).toBe("capture.enable");
    });

    it("recovers the audio of a recording that failed, and says when it can't", async () => {
      const app = await renderToday("generate", "2026-11-26T09:42:00Z", "en", { fixtures: addedLater("FAILED", null) });
      const recover = vi.spyOn(app.actions.capture, "recoverAudio").mockResolvedValueOnce({ ok: false, error: "", cause: null });
      await click("Recover saved audio");
      expect((await screen.findByRole("alert")).textContent).toBe("The audio couldn't be recovered now. Anything that was recorded is still on this computer.");
      expect(toasts(app)).toEqual([]);
      expect(recover).toHaveBeenCalledOnce();
    });
  });

  it("opens the import itself, not only the Library", async () => {
    const app = await renderToday("empty", "2026-11-26T09:42:00Z");
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Import a recording" }));
    expect(app.store.getState().ui.route.name).toBe("library");
    expect(consumeImportRequest()).toBe(true);
  });

  it("sends Record now to the recorder", async () => {
    const app = await renderToday("default", "2026-11-26T09:42:00Z");
    const start = vi.spyOn(app.actions.capture, "start");
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Record now" }));
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ unassigned: true, durationMinutes: 180 }));
  });

  it("does not take the place of a lesson that is about to be recorded by itself", async () => {
    const app = await renderToday("default", "2026-11-26T09:53:00Z");
    const start = vi.spyOn(app.actions.capture, "start");
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Record now" }));
    expect(start).not.toHaveBeenCalled();
    expect(app.store.getState().ui.toasts.at(-1)).toMatchObject({ message: expect.stringMatching(/^The recording of Microeconomics starts by itself at/) as string, action: { label: "Record now anyway" } });
  });
});
