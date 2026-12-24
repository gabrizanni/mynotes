/** Signing in: each assistant's own way, and no waiting for a sign-in that ended. */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import config from "../../tests/fixtures/rpc/config.get.json";
import { loadAll, mockApp } from "../../tests/unit/helpers";
import { I18nProvider } from "../i18n";
import { StoreProvider } from "../state";
import { startSync } from "../state/sync";
import { OnboardingProvider } from "./onboarding/controller";
import { EMPTY_RECORD } from "./onboarding/model";
import type { Provider } from "./onboarding/model";
import { SignInStep } from "./onboarding/steps/SetupSteps";
import { browserStorage, saveRecord } from "./onboarding/storage";

const NOW = "2026-11-26T09:42:00Z";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

async function open(provider: Provider, status: string) {
  saveRecord(browserStorage(), { ...EMPTY_RECORD, provider });
  const { app } = mockApp("default", { now: new Date(NOW), fixtures: { "config.get": { ...config, data: { ...config.data, providers: { default: provider } } } }, answers: { "provider.status": () => ({ exitCode: 0, data: { provider, status } }) } });
  startSync(app);
  await loadAll(app);
  const listeners: Array<(event: unknown) => void> = [];
  const original = app.rpc.on.bind(app.rpc);
  vi.spyOn(app.rpc, "on").mockImplementation(((name: string, listener: (event: unknown) => void) => {
    if (name === "job.finished") listeners.push(listener);
    return original(name as never, listener as never);
  }) as never);
  const call = vi.spyOn(app.rpc, "call");
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <OnboardingProvider step="sign-in">
          <SignInStep />
        </OnboardingProvider>
      </I18nProvider>
    </StoreProvider>,
  );
  const logins = () => call.mock.results.filter((_result, index) => call.mock.calls[index]?.[0] === "provider.login");
  return { user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }), logins, finish: (event: unknown) => listeners.forEach((listener) => listener(event)) };
}

describe("signing in to the assistant", () => {
  it("gives the terminal steps for agy, and opens nothing", async () => {
    const { logins } = await open("agy", "unverified");
    expect(await screen.findByText(/Open a terminal, type agy and press Return/)).toBeTruthy();
    expect(screen.queryByText(/Your browser opens next/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(screen.getByRole("button", { name: "I've signed in" })).toBeTruthy();
    expect(logins()).toEqual([]);
  });

  it("says at once when a sign-in was closed halfway", async () => {
    const { user, logins, finish } = await open("claude", "login_required");
    await user.click(await screen.findByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Finish signing in in your browser.")).toBeTruthy();
    const { jobId } = (await logins()[0]?.value) as { jobId: string };
    const data = { provider: "claude", status: "login_required", message: "The sign-in to claude was not completed." };
    finish({ jobId, method: "provider.login", state: "FAILED", exitCode: 1, result: { exitCode: 1, data } });
    await waitFor(() => expect(screen.getByText("Sign-in didn't finish. Try again.")).toBeTruthy());
    expect(screen.queryByText("Finish signing in in your browser.")).toBeNull();
  });
});
