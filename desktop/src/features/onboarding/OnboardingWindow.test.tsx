/** Waiting for the setup: never a spinner with nothing behind it. */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import setupStatus from "../../../tests/fixtures/rpc/setup.status.json";
import { loadAll, mockApp } from "../../../tests/unit/helpers";
import { I18nProvider } from "../../i18n";
import { StoreProvider } from "../../state";
import { EMPTY_RECORD, markStep, type OnboardingRecord, type StepId } from "./model";
import { OnboardingWindow } from "./OnboardingWindow";
import { browserStorage, saveRecord } from "./storage";

afterEach(() => localStorage.clear());

const answered = (["language", "assistant", "sign-in", "privacy", "studies", "course", "style"] as StepId[]).reduce<OnboardingRecord>(
  (record, step) => markStep(record, step, "done"),
  { ...EMPTY_RECORD, provider: "agy", courseCode: "STAT" },
);

async function waiting(state: string, reason?: string, more: Record<string, unknown> = {}) {
  saveRecord(browserStorage(), answered);
  const { app } = mockApp("default", { fixtures: { "setup.status": { ...setupStatus, state, reason, ...more } } });
  await loadAll(app);
  const call = vi.spyOn(app.rpc, "call");
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <OnboardingWindow route={{ name: "welcome", step: "files" }} />
      </I18nProvider>
    </StoreProvider>,
  );
  return call;
}

it("offers to go on when MyNotes was removed after the assistant was chosen", async () => {
  const call = await waiting("idle", "RUNTIME_MISSING");
  await userEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(call.mock.calls.some(([method]) => method === "setup.run")).toBe(true));
});

it("just waits while the setup runs", async () => {
  await waiting("running");
  expect(await screen.findByText("Almost there")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

/** A row of the checklist, by its title. */
const row = (title: string) => within(screen.getByText(title).closest("li") as HTMLElement);
/** Longer ago than the wait for the network. */
const LONG_AGO = "2020-01-01T00:00:00Z";

it("counts the megabytes of all the downloads", async () => {
  await waiting("running", undefined, { stage: "components", phase: "download", lastDataAt: new Date().toISOString(), overallDone: 212_000_000, overallTotal: 926_000_000 });
  expect(await screen.findByText("212 / 926 MB")).toBeTruthy();
  expect(row("Download MyNotes").getByText("212 / 926 MB")).toBeTruthy();
  expect(row("Download MyNotes").getByText("In progress")).toBeTruthy();
  expect(row("Install and test").getByText("Waiting")).toBeTruthy();
  expect(screen.queryByText(/Waiting for network/)).toBeNull();
});

it("says it waits for the network when a download stays silent", async () => {
  await waiting("running", undefined, { stage: "components", phase: "retry", lastDataAt: LONG_AGO, overallDone: 212_000_000, overallTotal: 926_000_000 });
  expect(await screen.findByText("Waiting for network. Downloads resume on their own.")).toBeTruthy();
});

it("says the first test takes minutes, and never blames the network for them", async () => {
  await waiting("running", undefined, { stage: "verification", lastDataAt: LONG_AGO, overallDone: 926_000_000, overallTotal: 926_000_000 });
  expect(await screen.findByText(/first time can take several minutes/)).toBeTruthy();
  expect(row("Download MyNotes").getByText("Done")).toBeTruthy();
  expect(row("Install and test").getByText("In progress")).toBeTruthy();
  expect(row("Install and test").getByText(/first time can take several minutes/)).toBeTruthy();
  expect(screen.queryByText(/Waiting for network/)).toBeNull();
});

it("shows nothing as running once the setup has stopped", async () => {
  await waiting("failed", "ENGINE_BLOCKED", { stage: "failed", overallDone: 926_000_000, overallTotal: 926_000_000 });
  expect(await screen.findByText(/Your Mac stopped the program/)).toBeTruthy();
  expect(row("Install and test").getByText("Waiting")).toBeTruthy();
});
