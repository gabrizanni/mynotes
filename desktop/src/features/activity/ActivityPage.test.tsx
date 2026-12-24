import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadAll, mockApp } from "../../../tests/unit/helpers";
import { I18nProvider } from "../../i18n";
import type { QueueJob } from "../../rpc";
import { StoreProvider } from "../../state";
import { ActivityPage } from "./ActivityPage";

const NOW = new Date("2026-11-26T09:42:00Z");
const TRANSCRIBING = "Il modello sta trascrivendo l'audio su questo computer";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(NOW);
});

afterEach(() => vi.useRealTimers());

async function openActivity(queueJobs: QueueJob[] = []) {
  const { app } = mockApp("default", { now: NOW });
  await loadAll(app);
  app.actions.library.apply({ recordings: [], lessons: [] });
  app.actions.queue.apply({ parallel: 1, paused: false, ui_open: true, jobs: queueJobs });
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="it"><ActivityPage /></I18nProvider>
    </StoreProvider>,
  );
  return app;
}

describe("Activity live jobs", () => {
  it("shows a lesson transcribing, updates its timer outside the live region and then announces writing", async () => {
    const app = await openActivity();
    expect(screen.getByText("Niente in attesa.")).toBeTruthy();
    act(() => {
      app.actions.jobs.started({ jobId: "lesson", method: "lesson.process", params: { lectureId: "STAT-L08" } });
      app.actions.jobs.progress({
        jobId: "lesson", stage: "TRANSCRIBING", phase: "primary_pass",
        at: new Date(NOW.getTime() - 492_000).toISOString(),
      });
    });

    const live = screen.getByText(TRANSCRIBING);
    const row = within(live.closest("li")!);
    expect(live.getAttribute("role")).toBe("status");
    expect(row.getByText("· da 8 min 12 s")).toBeTruthy();
    expect(row.getByText(/Un'ora di lezione/)).toBeTruthy();
    expect(row.getByRole("listitem", { current: "step" }).textContent).toBe("Trascrizione");
    expect(screen.getByText("1 in trascrizione")).toBeTruthy();

    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(row.getByText("· da 8 min 13 s")).toBeTruthy();
    expect(row.getByText(TRANSCRIBING)).toBe(live);
    expect(live.textContent).toBe(TRANSCRIBING);

    const cancel = vi.spyOn(app.actions.jobs, "cancel").mockResolvedValue(undefined);
    await act(() => {
      fireEvent.click(row.getByRole("button", { name: "Ferma" }));
      return Promise.resolve();
    });
    expect(cancel).toHaveBeenCalledWith("lesson");
    expect(screen.queryByRole("alertdialog")).toBeNull();

    act(() => app.actions.jobs.progress({ jobId: "lesson", stage: "GENERATING" }));
    expect(live.textContent).toMatch(/sta scrivendo gli appunti$/);
    expect(row.getByRole("listitem", { current: "step" }).textContent).toContain("Appunti");
    expect(screen.getByText("1 in scrittura")).toBeTruthy();
    expect(screen.queryByText("1 in trascrizione")).toBeNull();
    fireEvent.click(row.getByRole("button", { name: "Ferma" }));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it.each([
    { elapsed_seconds: 492 },
    { updated: NOW.getTime() / 1000 - 492 },
  ])("advances the timer for a running queue job with %j", async (timing) => {
    await openActivity([{ id: "q", recording_id: "r", title: "STAT-L08", status: "RUNNING", ...timing }]);
    expect(screen.getByText("1 in trascrizione")).toBeTruthy();
    const row = within(screen.getByText(TRANSCRIBING).closest("li")!);
    expect(row.getByText("· da 8 min 12 s")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(row.getByText("· da 8 min 13 s")).toBeTruthy();
    expect(row.queryByRole("list")).toBeNull();
  });
});
