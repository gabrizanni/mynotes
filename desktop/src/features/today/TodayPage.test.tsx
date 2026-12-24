import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import config from "../../../tests/fixtures/rpc/config.get.json";
import { dashboardWith, libraryWith, loadAll, mockApp, type MockAppOptions } from "../../../tests/unit/helpers";
import { I18nProvider } from "../../i18n";
import { StoreProvider } from "../../state";
import { TodayPage } from "./TodayPage";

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
    expect(screen.getByText(/^La quota dell’agente è finita\. Riprendere costa/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/PAUSED_QUOTA|NEEDS_REVIEW|AWAITING_APPROVAL/);
  });

  it("sends Record now to the recorder", async () => {
    const app = await renderToday("default", "2026-11-26T09:42:00Z");
    const start = vi.spyOn(app.actions.capture, "start");
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Record now" }));
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ unassigned: true, durationMinutes: 180 }));
  });
});
