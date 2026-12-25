/** Asked to record from outside the window: the tray, the keys, a second launch with `--action record-dialog`. */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dashboardWith, loadAll, mockApp, type MockAppOptions } from "../../tests/unit/helpers";
import { NewCourseWindow } from "../features/onboarding";
import { I18nProvider } from "../i18n";
import { it as italian } from "../i18n/it";
import type { AppAction } from "../rpc/native";
import { StoreProvider } from "../state";
import { Shell } from "./Shell";
import { REQUEST_MS } from "./useRecordRequest";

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
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

async function open(scenario = "default", { answers, ...options }: MockAppOptions = {}) {
  const calls: string[] = [];
  const said = (method: string) => () => void calls.push(method);
  const { app } = mockApp(scenario, { ...options, answers: { "capture.start": said("start"), "capture.stop": said("stop"), ...answers } });
  await loadAll(app);
  app.actions.ui.navigate({ name: "library", course: null, q: "", unassigned: false });
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <Shell />
      </I18nProvider>
    </StoreProvider>,
  );
  await waitFor(() => expect(native.listener).not.toBeNull());
  return { app, calls };
}

/** What the recorder says while it records something the student started. */
const byHand = dashboardWith(({ runtime }) => {
  const event = { id: "recording:0a1b", sourceID: "manual", courseCode: null, lessonNumber: null, title: "Recording" };
  Object.assign(runtime, { recording: true, currentSession: { id: "s-hand", event, status: "RECORDING", actualStart: "2026-11-26T09:40:00Z", outputPath: null } });
});

describe("a request to record from outside the window", () => {
  it("starts a recording and shows it on Today", async () => {
    const { app, calls } = await open();
    act(() => native.listener?.("record-shortcut"));
    await waitFor(() => expect(calls).toEqual(["start"]));
    expect(app.store.getState().ui.route.name).toBe("today");
    expect(screen.getByRole("heading", { level: 1, name: "Today" })).toBeTruthy();
  });

  it("shows the lesson that the timetable records, and never stops it or starts another", async () => {
    for (const action of ["record-shortcut", "record-dialog"] as const) {
      const { app, calls } = await open("recording");
      const refresh = vi.spyOn(app.rpc, "call");
      act(() => native.listener?.(action));
      await waitFor(() => expect(refresh).toHaveBeenCalledWith("capture.dashboard"));
      await waitFor(() => expect(app.store.getState().ui.route.name).toBe("today"));
      await act(() => Promise.resolve());
      expect(calls).toEqual([]);
    }
  });

  it("stops what the student started by hand when the keys ask again, and only then", async () => {
    const { app, calls } = await open("default", { fixtures: byHand });
    act(() => native.listener?.("record-dialog"));
    await waitFor(() => expect(app.store.getState().ui.route.name).toBe("today"));
    await act(() => Promise.resolve());
    expect(calls).toEqual([]);
    act(() => native.listener?.("record-shortcut"));
    await waitFor(() => expect(calls).toEqual(["stop"]));
  });

  it("is forgotten when the engine takes too long to answer", async () => {
    const now = vi.spyOn(Date, "now");
    const asked = Date.now();
    let late = false;
    const { app, calls } = await open("default", { answers: { "capture.dashboard": () => void (late && now.mockReturnValue(asked + REQUEST_MS + 5_000)) } });
    late = true;
    act(() => native.listener?.("record-shortcut"));
    await waitFor(() => expect(app.store.getState().ui.route.name).toBe("today"));
    await waitFor(() => expect(now.mock.results.at(-1)?.value).toBe(asked + REQUEST_MS + 5_000));
    await act(() => Promise.resolve());
    expect(calls).toEqual([]);
    now.mockRestore();
  });

  it("does what the app was opened for", async () => {
    native.pending = "record-dialog";
    const { calls } = await open();
    await waitFor(() => expect(calls).toEqual(["start"]));
  });

  it("only comes forward when nothing else was asked", async () => {
    const { app, calls } = await open();
    act(() => native.listener?.("show"));
    await Promise.resolve();
    expect(calls).toEqual([]);
    expect(app.store.getState().ui.route.name).toBe("library");
  });
});

describe("while a course is being added", () => {
  async function add(scenario: string, options: MockAppOptions = {}, lang: "en" | "it" = "en") {
    const { app } = mockApp(scenario, options);
    await loadAll(app);
    const route = { name: "new-course", step: "course" } as const;
    app.actions.ui.navigate(route);
    const call = vi.spyOn(app.rpc, "call");
    render(
      <StoreProvider value={app}>
        <I18nProvider lang={lang}>
          <NewCourseWindow route={route} />
        </I18nProvider>
      </StoreProvider>,
    );
    await waitFor(() => expect(native.listener).not.toBeNull());
    return { app, asked: () => call.mock.calls.map(([method]) => method as string).filter((method) => method === "capture.start" || method === "capture.stop") };
  }

  it("records, stops and says so there, and the answers stay", async () => {
    const { app, asked } = await add("default", { simulate: true });
    const name = await screen.findByRole<HTMLInputElement>("textbox", { name: /^Course name/ });
    await userEvent.type(name, "Econometrics");
    act(() => native.listener?.("record-shortcut"));
    expect(await screen.findByText("Recording is on. You'll find it on Today.")).toBeTruthy();
    act(() => native.listener?.("record-shortcut"));
    expect(await screen.findByText("Saving audio…")).toBeTruthy();
    expect(asked()).toEqual(["capture.start", "capture.stop"]);
    expect(app.store.getState().ui.route.name).toBe("new-course");
    expect(name.value).toBe("Econometrics");
  });

  it("says that a lesson is being recorded already", async () => {
    const { app, asked } = await add("recording");
    act(() => native.listener?.("record-shortcut"));
    expect(await screen.findByText("Recording is on. You'll find it on Today.")).toBeTruthy();
    expect(asked()).toEqual([]);
    expect(app.store.getState().ui.route.name).toBe("new-course");
  });

  it("says that a lesson starts by itself, and that the recording is on once the student insists", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-26T09:53:00Z"));
    const { asked } = await add("default", { simulate: true }, "it");
    act(() => native.listener?.("record-shortcut"));
    expect(await screen.findByText(/^La registrazione di Microeconomics parte da sola alle \d{1,2}:58\.$/)).toBeTruthy();
    expect(asked()).toEqual([]);
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Registra comunque adesso" }));
    expect(await screen.findByText(italian.nav.recorderRunning)).toBeTruthy();
    expect(asked()).toEqual(["capture.start"]);
    vi.useRealTimers();
  });

  it("says why nothing is recorded", async () => {
    const { app } = await add("default", {
      answers: {
        "capture.start": () => {
          throw new Error("the recorder is off");
        },
      },
    });
    act(() => native.listener?.("record-dialog"));
    await waitFor(() => expect(app.store.getState().ui.toasts.at(-1)?.tone).toBe("danger"));
    expect(screen.getByText(app.store.getState().ui.toasts.at(-1)?.message ?? "")).toBeTruthy();
    expect(screen.queryByText("Recording is on. You'll find it on Today.")).toBeNull();
  });
});

describe("just before a lesson that the timetable records", () => {
  /** Microeconomics is at 10:00 UTC, and the recorder starts two minutes before. */
  const at = (time: string) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`2026-11-26T${time}Z`));
  };
  afterEach(() => vi.useRealTimers());
  const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const ask = () => act(() => native.listener?.("record-shortcut"));

  it("says that it starts by itself, and records only if the student insists", async () => {
    at("09:53:00");
    const { calls } = await open();
    ask();
    expect(await screen.findByText(/^The recording of Microeconomics starts by itself at \d{1,2}:58\.$/)).toBeTruthy();
    expect(calls).toEqual([]);
    await user().click(screen.getByRole("button", { name: "Record now anyway" }));
    await waitFor(() => expect(calls).toEqual(["start"]));
  });

  it("says it also when the lesson is on and its recording is about to start", async () => {
    at("10:00:20");
    const { calls } = await open();
    ask();
    expect(await screen.findByText("The recording of Microeconomics is about to start by itself.")).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it.each<[string, string, Parameters<typeof dashboardWith>[0]]>([
    ["the lesson is further away", "09:42:00", () => {}],
    ["automatic recording is paused", "09:53:00", (dashboard) => (dashboard.paused = true)],
    ["the recorder is off", "09:53:00", (dashboard) => (dashboard.enabled = false)],
  ])("records at once when %s", async (_when, time, edit) => {
    at(time);
    const { calls } = await open("default", { fixtures: dashboardWith(edit) });
    ask();
    await waitFor(() => expect(calls).toEqual(["start"]));
    expect(screen.queryByRole("button", { name: "Record now anyway" })).toBeNull();
  });
});
