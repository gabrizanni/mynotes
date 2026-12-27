/** Signing in: each assistant's own way, and no waiting for a sign-in that ended. */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
import { RECHECK_MS } from "./useRecheck";

const NOW = "2026-11-26T09:42:00Z";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

async function open(provider: Provider, status: string | (() => object)) {
  saveRecord(browserStorage(), { ...EMPTY_RECORD, provider });
  const { app } = mockApp("default", { now: new Date(NOW), fixtures: { "config.get": { ...config, data: { ...config.data, providers: { default: provider } } } }, answers: { "provider.status": () => ({ exitCode: 0, data: { provider, ...(typeof status === "string" ? { status } : status()) } }) } });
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
  const checks = () => call.mock.calls.filter(([method]) => method === "provider.status").length;
  return { checks, user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }), logins, finish: (event: unknown) => listeners.forEach((listener) => listener(event)) };
}

describe("signing in to the assistant", () => {
  it("gives the terminal steps for agy, and opens nothing", async () => {
    const { logins } = await open("agy", "unverified");
    expect(await screen.findByText(/type agy and press/)).toBeTruthy();
    expect(screen.getByText("Choose to sign in with Google, then finish in your browser.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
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

const INSTALL = { install_url: "https://antigravity.google/docs/cli/", install_command: "irm https://antigravity.google/cli/install.ps1 | iex" };

describe("an assistant that is not installed", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("says the app is not enough and gives the line to paste in PowerShell", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const { user, logins } = await open("agy", () => ({ status: "missing", ...INSTALL }));
    expect(await screen.findByRole("heading", { name: "Install Antigravity" })).toBeTruthy();
    expect(screen.getByText(/The Antigravity app and website are not enough/)).toBeTruthy();
    expect(screen.getByText(/press the Start key, type PowerShell/)).toBeTruthy();
    expect(screen.getByText(/type agy and press Enter/)).toBeTruthy();
    expect(screen.getByText(/Close MyNotes completely/)).toBeTruthy();
    const written = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(written).toHaveBeenCalledWith(INSTALL.install_command);
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
    const page = vi.spyOn(window, "open").mockReturnValue(null);
    await user.click(screen.getByRole("button", { name: "Not working? Open the official page" }));
    expect(page).toHaveBeenCalledWith(INSTALL.install_url, "_blank", "noopener,noreferrer");
    expect(logins()).toEqual([]);
  });

  it("does not send every Linux to apt for curl", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await open("codex", () => ({ status: "missing", ...INSTALL }));
    expect(await screen.findByText(/on Ubuntu or Debian first type sudo apt install curl; elsewhere install curl with the package manager/)).toBeTruthy();
  });

  it("brings back to MyNotes to sign in to Claude: its installer may leave a new terminal without the command", async () => {
    let status = "missing";
    const { user, logins } = await open("claude", () => ({ status, ...INSTALL }));
    expect(await screen.findByText(/^Come back to MyNotes: .*Sign in/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/type claude/);
    status = "login_required";
    window.dispatchEvent(new Event("focus"));
    await user.click(await screen.findByRole("button", { name: "Sign in" }));
    expect(logins()).toHaveLength(1);
  });

  it("is looked for again by itself, also on the return to the window, until it is there", async () => {
    let status = "missing";
    const { checks } = await open("claude", () => ({ status, ...INSTALL }));
    expect(await screen.findByText(/The Claude Code app and website are not enough/)).toBeTruthy();
    const asked = checks();
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(checks()).toBe(asked + 1));
    // Silent: the button the student may be about to press never turns into a spinner.
    expect(screen.getByRole("button", { name: "Check again" }).getAttribute("aria-busy")).toBeNull();
    status = "login_required";
    window.dispatchEvent(new Event("focus"));
    expect(await screen.findByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByText(/app or website/)).toBeNull();
    expect(screen.getByText("In the browser, sign in with the Claude account that has your subscription.")).toBeTruthy();
    const found = checks();
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(checks()).toBe(found);
  });

  it("gives an old one its own line, never the one that installs, or only the official page", async () => {
    await open("agy", () => ({ status: "incompatible", ...INSTALL, update_command: "agy update" }));
    expect(await screen.findByText("agy update")).toBeTruthy();
    expect(screen.queryByText(INSTALL.install_command)).toBeNull();
    cleanup();
    await open("agy", () => ({ status: "incompatible", ...INSTALL }));
    expect(await screen.findByRole("button", { name: "Not working? Open the official page" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
  });

  it("is looked for every few seconds, and an old one needs no new sign-in", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const { checks } = await open("codex", () => ({ status: "incompatible", ...INSTALL }));
    expect(await screen.findByRole("heading", { name: "Update Codex" })).toBeTruthy();
    expect(screen.queryByText(/type codex and press/)).toBeNull();
    const asked = checks();
    await vi.advanceTimersByTimeAsync(RECHECK_MS);
    expect(checks()).toBe(asked + 1);
  });
});
