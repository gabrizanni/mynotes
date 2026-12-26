/** The keys that record: the ones the window names are the ones Rust asks the system for, and trying them tries those. */
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import rust from "../../src-tauri/src/lib.rs?raw";
import { loadAll, mockApp } from "../../tests/unit/helpers";
import { isMac, recordShortcut } from "../app/platform";
import { I18nProvider } from "../i18n";
import { en } from "../i18n/en";
import type { AppAction } from "../rpc/native";
import { StoreProvider } from "../state";
import { OnboardingProvider } from "./onboarding/controller";
import { AutomaticStep } from "./onboarding/steps/RecordingSteps";
import { buildCommands } from "./palette/model";

const native = vi.hoisted(() => ({ listener: null as ((action: AppAction) => void) | null, given: true }));
vi.mock("../rpc/native", () => ({
  onAppAction: (listener: (action: AppAction) => void) => {
    native.listener = listener;
    return () => undefined;
  },
  recordShortcutGiven: () => Promise.resolve(native.given),
}));

const shell = window as unknown as Record<string, unknown>;
afterEach(() => {
  native.given = true;
  delete shell.__TAURI_INTERNALS__;
  localStorage.clear();
});

async function open() {
  const { app } = mockApp();
  await loadAll(app);
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <OnboardingProvider step="automatic">
          <AutomaticStep />
        </OnboardingProvider>
      </I18nProvider>
    </StoreProvider>,
  );
}

describe("the record shortcut", () => {
  it("is the one that Rust registers, on a Mac and elsewhere", () => {
    const platform = vi.spyOn(navigator, "platform", "get");
    const registered = (system: string) => rust.split(`${system}))]\nconst RECORD_SHORTCUT: &str = "`)[1]?.split('"')[0];
    platform.mockReturnValue("MacIntel");
    const symbols: Record<string, string> = { Alt: "⌥", Shift: "⇧", Command: "⌘" };
    expect(registered('desktop, target_os = "macos"')?.split("+").map((key) => symbols[key] ?? key).join("")).toBe(recordShortcut());
    expect(recordShortcut()).toBe("⌥⇧⌘R");
    platform.mockReturnValue("Linux x86_64");
    expect(registered('not(target_os = "macos")')).toBe(recordShortcut());
    const commands = buildCommands({ t: en, courses: [], recording: false, resolvedTheme: "light", shortcut: (key) => key, mode: "all" });
    expect(commands.find((command) => command.id === "record")?.shortcut).toBe(recordShortcut());
  });

  it("works, in the app, when the system brings it back", async () => {
    shell.__TAURI_INTERNALS__ = {};
    await open();
    expect(await screen.findByText("Waiting for the keys…")).toBeTruthy();
    await vi.waitFor(() => expect(native.listener).not.toBeNull());
    act(() => native.listener?.("record-dialog")); // The tray, or another launch.
    expect(screen.queryByText("Shortcut works.")).toBeNull();
    act(() => native.listener?.("record-shortcut"));
    expect(screen.getByText("Shortcut works.")).toBeTruthy();
  });

  it("is not promised where the system gives none (Wayland)", async () => {
    shell.__TAURI_INTERNALS__ = {};
    native.given = false;
    await open();
    await vi.waitFor(() => expect(screen.queryByText("Try the record shortcut")).toBeNull());
    expect(screen.getByText(en.onboarding.automatic.status)).toBeTruthy();
    const commands = buildCommands({ t: en, courses: [], recording: false, resolvedTheme: "light", shortcut: (key) => key, recordShortcutGiven: false, mode: "all" });
    expect(commands.find((command) => command.id === "record")?.shortcut).toBeUndefined();
  });

  it("does not work, in the app, because the window alone saw the keys", async () => {
    shell.__TAURI_INTERNALS__ = {};
    await open();
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { altKey: true, shiftKey: true, metaKey: isMac(), code: "KeyR" })));
    expect(screen.queryByText("Shortcut works.")).toBeNull();
  });
});
