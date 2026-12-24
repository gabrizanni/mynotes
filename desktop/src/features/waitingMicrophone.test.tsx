import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dashboardWith, loadAll, mockApp } from "../../tests/unit/helpers";
import { RecorderStatus } from "../app/RecorderStatus";
import { capsuleState } from "../capsule-model";
import { I18nProvider } from "../i18n";
import { StoreProvider } from "../state";
import { calendarLessons } from "./calendar/model";
import { CommandPalette } from "./palette/CommandPalette";
import { TodayPage } from "./today/TodayPage";

const NOW = new Date("2026-11-26T08:47:00Z");
const EVENT = "uni-timetable:STAT-L07";

/** The recorder has lost the microphone in the middle of STAT 7 and tries again by itself (docs/CAPTURE.md). */
async function lost(change: Partial<{ running: boolean; permission: string }> = {}) {
  const { app, rpc } = mockApp("default", {
    now: NOW,
    fixtures: dashboardWith((dashboard) => {
      const session = { id: "s7", status: "INTERRUPTED", actualStart: "2026-11-26T08:00:00Z", event: { id: EVENT, courseCode: "STAT", lessonNumber: 7, title: "Statistics" } };
      const others = (dashboard.runtime.sessions ?? []).filter((row) => row.event.id !== EVENT);
      Object.assign(dashboard, { enabled: true, running: change.running ?? true });
      Object.assign(dashboard.runtime, { recording: false, exporting: false, title: "Recording failed", microphonePermission: change.permission ?? "AUTHORIZED", currentSession: null, waitingSession: session, sessions: [{ ...session, status: "FAILED" }, ...others] });
    }),
  });
  await loadAll(app);
  const call = vi.spyOn(rpc, "call");
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="it">
        <RecorderStatus />
        <TodayPage />
        <CommandPalette />
      </I18nProvider>
    </StoreProvider>,
  );
  return { app, dashboard: app.store.getState().capture.dashboard, stops: () => call.mock.calls.filter(([method]) => method === "capture.stop").length };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a recording that waits for its microphone", () => {
  it("says so on every screen, and can be stopped", async () => {
    const { app, dashboard, stops } = await lost();
    const hero = within(screen.getByRole("region", { name: "Statistics" }));
    expect(screen.getAllByText("Aspetto il microfono")).toHaveLength(3); // The sidebar, the hero, the lesson in the list.
    expect(hero.getByText(/riprova da solo fino alla fine/)).toBeTruthy();
    expect(hero.queryByRole("timer")).toBeNull();
    // It is not over: nothing says that it failed, or was missed.
    expect(document.body.textContent).not.toMatch(/Non riuscita|Mancata|non è riuscita/);
    expect(calendarLessons({ dashboard, library: null, now: NOW }).find((lesson) => lesson.id === EVENT)?.recording.status).toBe("MIC_WAITING");
    expect(capsuleState(dashboard, NOW)).toEqual({ kind: "waiting", title: "Statistics" });

    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(hero.getByRole("button", { name: "Ferma la registrazione" }));
    await waitFor(() => expect(app.store.getState().ui.toasts.at(-1)?.message).toMatch(/^Fermata\./));
    expect(stops()).toBe(1);
  });

  it("is stopped from the commands too", async () => {
    const { stops } = await lost();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.keyboard("{Control>}k{/Control}");
    await user.click(await screen.findByRole("option", { name: /Ferma la registrazione/ }));
    await waitFor(() => expect(stops()).toBe(1));
  });

  it("asks for the permission first, when that is what is missing", async () => {
    await lost({ permission: "DENIED" });
    expect(within(screen.getByRole("region", { name: "Statistics" })).queryByRole("button", { name: "Ferma la registrazione" })).toBeNull();
    expect(screen.getAllByText("Microfono bloccato").length).toBeGreaterThan(0);
    expect(screen.queryByText("Aspetto il microfono")).toBeNull();
  });

  it("is over when the recorder is gone", async () => {
    const { dashboard } = await lost({ running: false });
    expect(screen.queryByText("Aspetto il microfono")).toBeNull();
    expect(screen.queryByRole("button", { name: "Ferma la registrazione" })).toBeNull();
    expect(capsuleState(dashboard, NOW)).toBeNull();
  });
});
