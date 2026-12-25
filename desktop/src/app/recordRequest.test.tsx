/** Asked to record from outside the window: the tray, the keys, a second launch with `--action record-dialog`. */
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadAll, mockApp } from "../../tests/unit/helpers";
import { I18nProvider } from "../i18n";
import type { AppAction } from "../rpc/native";
import { StoreProvider } from "../state";
import { Shell } from "./Shell";

const native = vi.hoisted(() => ({ listener: null as ((action: AppAction) => void) | null, pending: null as AppAction | null }));
vi.mock("../rpc/native", () => ({
  onAppAction: (listener: (action: AppAction) => void) => {
    native.listener = listener;
    return () => {
      native.listener = null;
    };
  },
  takePendingAction: () => Promise.resolve(native.pending),
  getOldApps: () => Promise.resolve([]),
  revealOldApps: () => Promise.resolve(null),
}));

beforeEach(() => {
  native.pending = null;
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
});
afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  window.history.replaceState(null, "", "/");
});

async function open(scenario = "default") {
  const calls: string[] = [];
  const said = (method: string) => () => void calls.push(method);
  const { app } = mockApp(scenario, { answers: { "capture.start": said("start"), "capture.stop": said("stop") } });
  await loadAll(app);
  app.actions.ui.navigate({ name: "library", course: null, q: "", unassigned: false });
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <Shell />
      </I18nProvider>
    </StoreProvider>,
  );
  return { app, calls };
}

describe("a request to record from outside the window", () => {
  it("starts a recording and shows it on Today", async () => {
    const { app, calls } = await open();
    await waitFor(() => expect(native.listener).not.toBeNull());
    act(() => native.listener?.("record-dialog"));
    await waitFor(() => expect(calls).toEqual(["start"]));
    expect(app.store.getState().ui.route.name).toBe("today");
    expect(screen.getByRole("heading", { level: 1, name: "Today" })).toBeTruthy();
  });

  it("stops the lesson that is being recorded, and never starts another", async () => {
    const { calls } = await open("recording");
    await waitFor(() => expect(native.listener).not.toBeNull());
    act(() => native.listener?.("record-dialog"));
    await waitFor(() => expect(calls).toEqual(["stop"]));
  });

  it("does what the app was opened for", async () => {
    native.pending = "record-dialog";
    const { calls } = await open();
    await waitFor(() => expect(calls).toEqual(["start"]));
  });

  it("only comes forward when nothing else was asked", async () => {
    const { app, calls } = await open();
    await waitFor(() => expect(native.listener).not.toBeNull());
    act(() => native.listener?.("show"));
    await Promise.resolve();
    expect(calls).toEqual([]);
    expect(app.store.getState().ui.route.name).toBe("library");
  });
});
