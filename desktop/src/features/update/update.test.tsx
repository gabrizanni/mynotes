/** The banner, the dialog that updates and the card in Settings, in the window as the student has it. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { version } from "../../../package.json";
import { loadAll, mockApp, type MockAppOptions } from "../../../tests/unit/helpers";
import { Shell } from "../../app/Shell";
import { I18nProvider } from "../../i18n";
import type { Lang } from "../../i18n/lang";
import { StoreProvider, startSync } from "../../state";
import { SEARCH_EVERY_MS } from "../../state/slices/update";

const DAY = 86_400_000;
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64)";
const stops: Array<() => void> = [];

afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  vi.useRealTimers();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

async function open(scenario = "update", { system = WINDOWS, lang = "en", general = false, ...options }: MockAppOptions & { system?: string; lang?: Lang; general?: boolean } = {}) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(system);
  const called = vi.fn<(method: string) => void>();
  const answers = { ...options.answers };
  for (const method of ["update.check", "update.open"]) answers[method] ??= () => void called(method);
  const { app } = mockApp(scenario, { ...options, answers });
  await loadAll(app);
  stops.push(startSync(app));
  if (general) app.actions.ui.navigate({ name: "settings", section: "general" });
  const view = render(
    <StoreProvider value={app}>
      <I18nProvider lang={lang}>
        <Shell />
      </I18nProvider>
    </StoreProvider>,
  );
  const times = (method: string) => called.mock.calls.filter(([name]) => name === method).length;
  return { app, view, times, user: userEvent.setup() };
}

/** The clock jumps, then the window's own timers have `ms` to see it: a day of them, tick by tick, takes too long. */
async function later(jump: number, ms: number) {
  vi.setSystemTime(Date.now() + jump);
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

const banner = () => screen.findByText("MyNotes 0.9.0 is out");
const noBanner = () => expect(screen.queryByText("MyNotes 0.9.0 is out")).toBeNull();

describe("the banner", () => {
  it("says a newer version is out; the latest one says nothing", async () => {
    const { times } = await open("default");
    await waitFor(() => expect(times("update.check")).toBe(1));
    expect(screen.queryByText(/is out/)).toBeNull();
  });

  it.each(["Later", "Dismiss"])("goes with %s and comes back the day after, with MyNotes left open", async (name) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user } = await open("update");
    await banner();
    await user.click(screen.getByRole("button", { name }));
    noBanner();
    await later(DAY - 180_000, 60_000);
    noBanner();
    await later(120_000, 60_000);
    expect(await banner()).toBeTruthy();
  });

  it("is on every page", async () => {
    const { app } = await open("update");
    await banner();
    act(() => app.actions.ui.navigate({ name: "activity" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Activity" })).toBeTruthy();
    expect(screen.getByText("MyNotes 0.9.0 is out")).toBeTruthy();
  });

  it("searches again when the window is back after six hours, and by the timer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { app, times } = await open("update");
    await banner();
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(times("update.check")).toBe(1);
    vi.setSystemTime(Date.now() + SEARCH_EVERY_MS);
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(times("update.check")).toBe(2));
    await waitFor(() => expect(app.store.getState().update.searching).toBe(false)); // Its time is when it ends.
    await later(SEARCH_EVERY_MS, 300_000);
    expect(times("update.check")).toBe(3);
  });
});

describe("the dialog", () => {
  const ask = async (user: ReturnType<typeof userEvent.setup>) => {
    await banner();
    await user.click(screen.getByRole("button", { name: "Update" }));
    return screen.findByRole("dialog", { name: "Update to MyNotes 0.9.0" });
  };

  it("on Windows downloads, shows how far it is, opens the installer by itself and again on request", async () => {
    const { user, times } = await open("update", { simulate: true, stageMs: 40 });
    const dialog = await ask(user);
    expect(dialog.textContent).toContain("Don't uninstall MyNotes first.");
    expect(dialog.textContent).toContain("Finish recordings and notes in progress first.");
    await user.click(within(dialog).getByRole("button", { name: "Download and install" }));
    expect((await within(dialog).findByRole("progressbar", { name: "Downloading MyNotes 0.9.0" })).getAttribute("aria-valuetext")).toBe("46 / 115 MB");
    expect(await within(dialog).findByText("Checking what arrived")).toBeTruthy();
    expect((await within(dialog).findByText(/accept/)).textContent).toContain("If you don't see its window, look in the taskbar.");
    expect(times("update.open")).toBe(1);
    await user.click(within(dialog).getByRole("button", { name: "Open it again" }));
    await waitFor(() => expect(times("update.open")).toBe(2));
  });

  it("goes on when it is closed, and comes back with what to do", async () => {
    const { user, app } = await open("update", { simulate: true, stageMs: 40 });
    const dialog = await ask(user);
    await user.click(within(dialog).getByRole("button", { name: "Download and install" }));
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((await screen.findByRole("dialog")).textContent).toContain("accept");
    expect(app.store.getState().update.phase).toBe("opened");
  });

  it("on a Mac says to quit, drag and replace", async () => {
    const { user, times } = await open("update", { system: MAC });
    const dialog = await ask(user);
    await user.click(within(dialog).getByRole("button", { name: "Download" }));
    expect(await within(dialog).findByText("Choose Replace.")).toBeTruthy();
    expect(within(dialog).getByText("Quit MyNotes (⌘Q).")).toBeTruthy();
    expect(times("update.open")).toBe(1);
  });

  it("on Linux opens the release page, and promises no download", async () => {
    const browser = vi.spyOn(window, "open").mockReturnValue(null);
    const { user, times } = await open("update-browser", { system: LINUX });
    const dialog = await ask(user);
    expect(within(dialog).queryByRole("button", { name: /^Download/ })).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Open the download page" }));
    expect(browser).toHaveBeenCalledWith("https://github.com/example/mynotes/releases/tag/v0.9.0", "_blank", "noopener,noreferrer");
    expect(within(dialog).getAllByRole("listitem").map((step) => step.textContent)).toEqual([
      "Download the .deb or the AppImage.",
      "Quit MyNotes from its tray icon.",
      "Install what you downloaded.",
      "Open MyNotes.",
    ]);
    expect(times("update.open")).toBe(0);
  });

  it("on Windows, where the app cannot open the file, leaves it to the browser", async () => {
    const browser = vi.spyOn(window, "open").mockReturnValue(null);
    const file = "https://github.com/example/mynotes/releases/download/v0.9.0/MyNotes-0.9.0-Windows-x64.exe";
    const { user, times } = await open("update", { answers: { "update.check": () => ({ exitCode: 0, data: { status: "NEWER", current: version, version: "0.9.0", url: file, canInstall: false } }) } });
    const dialog = await ask(user);
    await user.click(within(dialog).getByRole("button", { name: "Download" }));
    expect(browser).toHaveBeenCalledWith(file, "_blank", "noopener,noreferrer");
    expect(within(dialog).getByText("Quit MyNotes from its icon near the clock.")).toBeTruthy();
    expect(times("update.open")).toBe(0);
  });

  it("opens the page of what changes", async () => {
    const browser = vi.spyOn(window, "open").mockReturnValue(null);
    const { user } = await open("update");
    await user.click(within(await ask(user)).getByRole("button", { name: "What changes" }));
    expect(browser).toHaveBeenCalledWith("https://github.com/example/mynotes/releases/tag/v0.9.0", "_blank", "noopener,noreferrer");
  });

  const stoppedDownload = { "update.download.result": { error: { code: -32001, message: "Il download si è fermato.", data: { code: "DOWNLOAD_STOPPED" } } } };

  it.each([
    ["en", "Update", "Download and install", /The download stopped/, "Try again", "Download with the browser"],
    ["it", "Aggiorna", "Scarica e installa", /Il download si è fermato/, "Riprova", "Scarica con il browser"],
  ] as const)("says why a download stopped (%s), tries again and offers the browser", async (lang, update, install, reason, retry, withBrowser) => {
    const browser = vi.spyOn(window, "open").mockReturnValue(null);
    const { user, app } = await open("update", { lang, fixtures: stoppedDownload });
    await user.click(await screen.findByRole("button", { name: update }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: install }));
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(reason);
    await user.click(within(dialog).getByRole("button", { name: retry }));
    await waitFor(() => expect(app.store.getState().jobs.order.filter((id) => app.store.getState().jobs.byId[id]?.kind === "app-update")).toHaveLength(2));
    await user.click(await within(dialog).findByRole("button", { name: withBrowser }));
    expect(browser).toHaveBeenCalledWith(expect.stringContaining("MyNotes-0.9.0-Windows-x64.exe"), "_blank", "noopener,noreferrer");
    expect(app.store.getState().update.phase).toBe("browser");
  });

  it("says why the file did not open", async () => {
    const answers = {
      "update.open": () => {
        throw Object.assign(new Error("Il file non c'è più."), { code: -32001, data: { code: "UPDATE_NOT_READY" } });
      },
    };
    const { user } = await open("update", { answers });
    const dialog = await ask(user);
    await user.click(within(dialog).getByRole("button", { name: "Download and install" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("isn't there any more");
  });

  it("puts off with Later, and a skipped version is quiet but still offered in Settings", async () => {
    const first = await open("update");
    await first.user.click(within(await ask(first.user)).getByRole("button", { name: "Later" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    noBanner();
    expect(first.app.store.getState().update.reminder).toMatchObject({ times: 1, skipped: false });
    first.view.unmount();
    localStorage.clear();

    const second = await open("update");
    await second.user.click(within(await ask(second.user)).getByRole("button", { name: "Skip this version" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    noBanner();
    second.view.unmount();

    // The line in Settings stays; the banner does not come back.
    const third = await open("update", { general: true });
    const card = within(screen.getByRole("region", { name: "Updates" }));
    expect(await card.findByText("MyNotes 0.9.0 is out")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Later" })).toBeNull();
    await third.user.click(card.getByRole("button", { name: "Update" }));
    expect(await screen.findByRole("dialog", { name: "Update to MyNotes 0.9.0" })).toBeTruthy();
  });
});

describe("Settings → General", () => {
  const card = () => within(screen.getByRole("region", { name: "Updates" }));

  it("shows the version, searches by hand and says each outcome", async () => {
    let said: unknown;
    const answers = { "update.check": () => said };
    const { user } = await open("default", { general: true, answers });
    expect(screen.getByText(`You have MyNotes ${version}`)).toBeTruthy();
    const check = screen.getByRole("button", { name: "Check for updates" });
    expect(await screen.findByText("You have the latest version.")).toBeTruthy();

    let answer: (value: unknown) => void = () => undefined;
    said = new Promise((resolve) => (answer = resolve));
    await user.click(check);
    expect(screen.getByText("Checking…")).toBeTruthy();
    said = undefined;
    act(() => answer({ exitCode: 0, data: { status: "UNKNOWN", current: version } }));
    expect(await screen.findByText("Couldn't check. Are you online?")).toBeTruthy();

    said = { exitCode: 0, data: { status: "NEWER", current: version, version: "0.9.0", canInstall: true } };
    await user.click(check);
    expect(await card().findByRole("button", { name: "Update" })).toBeTruthy();
  });

  it("turns the search off: no banner, and nothing asked at the next start", async () => {
    const first = await open("update", { general: true });
    await waitFor(() => expect(first.app.store.getState().update.found).not.toBeNull());
    const auto = screen.getByRole("switch", { name: "Tell me when a new version is out" });
    expect(auto.getAttribute("aria-checked")).toBe("true");
    await first.user.click(auto);
    expect(screen.queryByRole("button", { name: "Later" })).toBeNull();
    first.view.unmount();

    const again = await open("update", { general: true });
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(screen.getByRole("switch", { name: "Tell me when a new version is out" }).getAttribute("aria-checked")).toBe("false");
    expect(again.times("update.check")).toBe(0);
    await again.user.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(await card().findByRole("button", { name: "Update" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Later" })).toBeNull();
  });
});
