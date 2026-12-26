/** Waiting for the setup: never a spinner with nothing behind it. */
import { render, screen, waitFor } from "@testing-library/react";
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

async function waiting(state: string, reason?: string) {
  saveRecord(browserStorage(), answered);
  const { app } = mockApp("default", { fixtures: { "setup.status": { ...setupStatus, state, reason } } });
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
