/** When MyNotes searches, when it reminds, and the one notification of a version. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mockApp, type MockAppOptions } from "../../tests/unit/helpers";
import { SEARCH_EVERY_MS } from "./slices/update";
import { AUTO_KEY, isQuiet, putOff, readReminder, REMINDER_KEY, reminderFor, type Reminder } from "./updateReminder";

const notifyUpdate = vi.hoisted(() => vi.fn<(version: string) => Promise<null>>());
vi.mock("../rpc/native", () => ({ notifyUpdate }));
vi.mock("../rpc/transports/tauri", async (original) => ({ ...(await original<object>()), isTauriRuntime: () => true }));

const DAY = 86_400_000;
const START = Date.parse("2026-11-26T09:42:00Z");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  notifyUpdate.mockReset().mockResolvedValue(null);
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

const newer = (version: string) => ({ exitCode: 0, data: { status: "NEWER", current: "0.5.6", version, canInstall: true } });

/** An app whose engine says `said` to each `update.check`. */
function open(scenario = "update", options: MockAppOptions = {}) {
  const asked = vi.fn();
  let said: unknown;
  const { app } = mockApp(scenario, { ...options, answers: { "update.check": () => (asked(), said) } });
  return { app, asked, state: () => app.store.getState().update, say: (answer: unknown) => void (said = answer) };
}

describe("the reminder", () => {
  it("comes back after 1 day, then 3, then every 7", () => {
    let reminder: Reminder = reminderFor(null, "0.9.0");
    let now = START;
    for (const days of [1, 3, 7, 7]) {
      reminder = putOff(reminder, now);
      expect((reminder.until - now) / DAY).toBe(days);
      expect(isQuiet(reminder, reminder.until - 1)).toBe(true);
      now = reminder.until;
      expect(isQuiet(reminder, now)).toBe(false);
    }
  });

  it("does not grow when asked again while quiet, and starts over with a newer version", () => {
    const once = putOff(reminderFor(null, "0.9.0"), START);
    expect(putOff(once, START + 1000)).toBe(once);
    expect(reminderFor({ ...once, skipped: true }, "0.9.1")).toEqual({ version: "0.9.1", times: 0, until: 0, skipped: false, notified: false });
  });

  it("reads nothing from a damaged record", () => {
    localStorage.setItem(REMINDER_KEY, "{oops");
    expect(readReminder()).toBeNull();
    localStorage.setItem(REMINDER_KEY, JSON.stringify({ version: "0.9.0" }));
    expect(readReminder()).toBeNull();
  });

  it("is kept on this computer, through a restart", async () => {
    const first = open();
    await first.app.actions.update.searchNow();
    first.app.actions.update.later();
    const again = open();
    expect(again.state().reminder).toMatchObject({ version: "0.9.0", times: 1, until: START + DAY });
  });
});

describe("the search", () => {
  it("is made at start, then only after six hours", async () => {
    const { app, asked } = open();
    await app.actions.update.searchIfDue();
    await app.actions.update.searchIfDue();
    vi.setSystemTime(START + SEARCH_EVERY_MS - 1);
    await app.actions.update.searchIfDue();
    expect(asked).toHaveBeenCalledTimes(1);
    vi.setSystemTime(START + SEARCH_EVERY_MS);
    await app.actions.update.searchIfDue();
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("is never made by itself when turned off, and the choice stays; by hand it still is", async () => {
    const first = open();
    first.app.actions.update.setAuto(false);
    expect(localStorage.getItem(AUTO_KEY)).toBe("off");
    const { app, asked, state } = open();
    expect(state().auto).toBe(false);
    await app.actions.update.searchIfDue();
    expect(asked).not.toHaveBeenCalled();
    await app.actions.update.searchNow();
    expect(asked).toHaveBeenCalledTimes(1);
    expect(state().found?.version).toBe("0.9.0");
  });

  it("keeps what it found when there is no answer, and says so only to who asked", async () => {
    const { app, state, say } = open();
    await app.actions.update.searchNow();
    say({ exitCode: 0, data: { status: "UNKNOWN", current: "0.5.6" } });
    vi.setSystemTime(START + SEARCH_EVERY_MS);
    await app.actions.update.searchIfDue();
    expect(state()).toMatchObject({ outcome: "newer", found: { version: "0.9.0" } });
    await app.actions.update.searchNow();
    expect(state()).toMatchObject({ outcome: "unreachable", found: { version: "0.9.0" }, searching: false });
  });

  it("forgets the version once this is the latest", async () => {
    const { app, state, say } = open();
    await app.actions.update.searchNow();
    say({ exitCode: 0, data: { status: "CURRENT", current: "0.9.0" } });
    await app.actions.update.searchNow();
    expect(state()).toMatchObject({ outcome: "current", found: null });
  });

  it("is one at a time: the button joins the one going on, and hears how it went", async () => {
    const { app, asked, state, say } = open();
    say({ exitCode: 0, data: { status: "UNKNOWN", current: "0.5.6" } });
    await Promise.all([app.actions.update.searchIfDue(), app.actions.update.searchNow()]);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(state().outcome).toBe("unreachable");
  });

  it("takes a refusal for no answer", async () => {
    const { app } = mockApp("default", { answers: { "update.check": () => Promise.reject(new Error("offline")) } });
    await app.actions.update.searchNow();
    expect(app.store.getState().update).toMatchObject({ searching: false, outcome: "unreachable", found: null });
  });
});

describe("the notification", () => {
  const away = () => vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const sixHoursLater = () => vi.setSystemTime(Date.now() + SEARCH_EVERY_MS);
  const told = () => vi.dynamicImportSettled();

  it("is one for each version, to a student who is not looking", async () => {
    away();
    const { app, say } = open();
    await app.actions.update.searchIfDue();
    sixHoursLater();
    await app.actions.update.searchIfDue();
    await told();
    expect(notifyUpdate.mock.calls).toEqual([["0.9.0"]]);
    say(newer("0.9.1"));
    sixHoursLater();
    await app.actions.update.searchIfDue();
    await told();
    expect(notifyUpdate.mock.calls).toEqual([["0.9.0"], ["0.9.1"]]);
  });

  it("waits for the student to look away", async () => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { app } = open();
    await app.actions.update.searchIfDue();
    await told();
    expect(notifyUpdate).not.toHaveBeenCalled();
    focus.mockReturnValue(false);
    sixHoursLater();
    await app.actions.update.searchIfDue();
    await told();
    expect(notifyUpdate).toHaveBeenCalledTimes(1);
  });

  it.each(["later", "skip"] as const)("is not sent for a version the student answered %s to", async (answer) => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { app } = open();
    await app.actions.update.searchIfDue();
    app.actions.update[answer]();
    focus.mockReturnValue(false);
    sixHoursLater();
    await app.actions.update.searchIfDue();
    await told();
    expect(notifyUpdate).not.toHaveBeenCalled();
  });
});
