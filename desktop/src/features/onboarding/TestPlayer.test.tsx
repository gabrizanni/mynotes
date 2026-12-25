/** The microphone test: heard means that it sounded, and it can be heard where it was made. */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import doctorFixture from "../../../tests/fixtures/rpc/doctor.get.json";
import { dashboardWith, loadAll, mockApp } from "../../../tests/unit/helpers";
import { I18nProvider } from "../../i18n";
import { StoreProvider } from "../../state";
import { SettingsPage } from "../settings";
import { OnboardingProvider } from "./controller";
import { EMPTY_RECORD } from "./model";
import { playableUrl } from "./platform";
import { MicrophoneStep } from "./steps/MicrophoneStep";
import { browserStorage, loadRecord, saveRecord } from "./storage";
import { TestPlayer, usePlayback } from "./TestPlayer";

vi.mock("./platform", async (original) => ({ ...(await original<object>()), playableUrl: vi.fn(() => Promise.resolve(null)) }));

const NOW = new Date("2026-11-26T09:42:00Z");

/** Stands in for the browser's player; `play` is what the computer answers. */
class Sound extends EventTarget {
  static last: Sound | null = null;
  static answer: () => Promise<void> = () => Promise.resolve();
  paused = true;
  currentTime = 0;
  duration = 60;
  constructor(readonly src: string) {
    super();
    Sound.last = this;
  }
  play() {
    return Sound.answer().then(() => {
      this.paused = false;
      this.dispatchEvent(new Event("playing"));
    });
  }
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubGlobal("Audio", Sound);
  Sound.answer = () => Promise.resolve();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  vi.mocked(playableUrl).mockReset().mockResolvedValue(null);
});

describe("playing the test", () => {
  function Probe() {
    const playback = usePlayback("/srv/test.m4a");
    return (
      <>
        <TestPlayer playback={playback} />
        <output>{String(playback.played)}</output>
      </>
    );
  }
  const open = async () => {
    vi.mocked(playableUrl).mockResolvedValue("asset://test.m4a");
    render(
      <I18nProvider lang="en">
        <Probe />
      </I18nProvider>,
    );
    await waitFor(() => expect(Sound.last?.src).toBe("asset://test.m4a"));
    await userEvent.click(screen.getByRole("button", { name: "Play test" }));
  };

  it("counts as heard once it sounds", async () => {
    await open();
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("true"));
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
  });

  it("does not count, and says so, when the computer cannot play it", async () => {
    Sound.answer = () => Promise.reject(new Error("NotSupportedError"));
    await open();
    expect(await screen.findByText("This test can't be played. Make another one.")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("false");
  });
});

describe("the microphone step", () => {
  it("lets the student go on when the computer cannot play the test", async () => {
    Sound.answer = () => Promise.reject(new Error("NotSupportedError"));
    vi.mocked(playableUrl).mockResolvedValue("asset://test.m4a");
    saveRecord(browserStorage(), { ...EMPTY_RECORD, micTestAt: NOW.getTime() - 3_600_000 });
    const { app } = mockApp("mic-recorded", { now: NOW });
    await loadAll(app);
    render(
      <StoreProvider value={app}>
        <I18nProvider lang="en">
          <OnboardingProvider step="microphone">
            <MicrophoneStep />
          </OnboardingProvider>
        </I18nProvider>
      </StoreProvider>,
    );
    expect(await screen.findByText("Do you hear yourself clearly?")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Skip for now" })).toBeNull();
    await waitFor(() => expect(Sound.last?.src).toBe("asset://test.m4a"));
    await userEvent.click(screen.getByRole("button", { name: "Play test" }));
    await userEvent.click(await screen.findByRole("button", { name: "Skip for now" }));
    expect(loadRecord(browserStorage()).marks.microphone).toBe("skipped");
  });
});

describe("Settings › Recording", () => {
  async function open(scenario: string, fixtures?: Record<string, unknown>) {
    const { app } = mockApp(scenario, { now: NOW, fixtures });
    await loadAll(app);
    const call = vi.spyOn(app.rpc, "call");
    render(
      <StoreProvider value={app}>
        <I18nProvider lang="en">
          <SettingsPage route={{ name: "settings", section: "recording" }} />
        </I18nProvider>
      </StoreProvider>,
    );
    return { app, methods: () => call.mock.calls.map(([method]) => method as string), toast: () => app.store.getState().ui.toasts.at(-1)?.message, user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }) };
  }

  it("lets the student hear the test there, and confirm it only then", async () => {
    const { methods, toast, user } = await open("mic-recorded");
    await user.click(screen.getByRole("button", { name: "Yes, I hear it" }));
    expect(screen.getByText("Play the test before you confirm.")).toBeTruthy();
    expect(methods()).not.toContain("capture.confirmTest");
    await user.click(screen.getByRole("button", { name: "Play test" }));
    await user.click(screen.getByRole("button", { name: "Yes, I hear it" }));
    await waitFor(() => expect(toast()).toBe("Microphone confirmed."));
    expect(methods()).toContain("capture.confirmTest");
    expect(screen.queryByText("Do you hear yourself clearly?")).toBeNull();
    expect(screen.queryByRole("button", { name: "Yes, I hear it" })).toBeNull();
  });

  it("does not ask again about a test that was confirmed another day", async () => {
    const heard = "/t/12.m4a";
    const fixtures = dashboardWith(({ runtime }) => void (runtime.sessions = [{ id: "t-12", event: { id: "test:12", sourceID: "test" }, status: "COMPLETED", isTest: true, actualStart: "2026-12-01T09:00:00Z", outputPath: heard }]));
    const doctor = structuredClone(doctorFixture) as { data: { checks: Record<string, unknown> } };
    doctor.data.checks.capture = { status: "ready", action: "", path: heard };
    await open("default", { ...fixtures, "doctor.get": doctor });
    await waitFor(() => expect(screen.getByText("Microphone confirmed.")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Yes, I hear it" })).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Test microphone" }).disabled).toBe(false);
  });

  it("plays the last test, not the first one", async () => {
    vi.mocked(playableUrl).mockImplementation((path) => Promise.resolve(`asset:/${path}`));
    const test = (month: string) => ({ id: `t-${month}`, event: { id: `test:${month}`, sourceID: "test" }, status: "COMPLETED", isTest: true, actualStart: `2026-${month}-26T09:00:00Z`, outputPath: `/t/${month}.m4a` });
    await open("default", dashboardWith(({ runtime }) => void (runtime.sessions = [test("11"), test("09")])));
    await waitFor(() => expect(Sound.last?.src).toBe("asset://t/11.m4a"));
  });

  it("says when the test did not start, instead of waiting for ever", async () => {
    const { toast, user } = await open("default");
    await user.click(screen.getByRole("button", { name: "Test microphone" }));
    await waitFor(() => expect(toast()).toMatch(/^Recording a one-minute test/));
    expect(await screen.findByText("Starting the Recorder…")).toBeTruthy();
    vi.setSystemTime(new Date(NOW.getTime() + 100_000));
    await waitFor(() => expect(screen.getByText("The test didn't start. Try again.")).toBeTruthy(), { timeout: 3000 });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Test microphone" }).disabled).toBe(false);
  });
});
