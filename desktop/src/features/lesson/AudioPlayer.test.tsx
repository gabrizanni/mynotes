/** Real playback, with the file opened by Rust: what Play does before the file is open, and when it never opens. */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useReducer } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../i18n";
import type { LibraryRecording } from "../../rpc";
import { AudioPlayer } from "./AudioPlayer";
import { initialPlayer, playerReducer } from "./model";

const playableUrl = vi.hoisted(() => vi.fn<(path: string) => Promise<string>>());
vi.mock("../../rpc/native", () => ({ playableUrl }));
vi.mock("../../rpc/transports/tauri", () => ({ isTauriRuntime: () => true }));

class FakeAudio extends EventTarget {
  static last: FakeAudio | null = null;
  paused = true;
  currentTime = 0;
  duration = 60;
  playbackRate = 1;
  preload = "";
  constructor(readonly src: string) {
    super();
    FakeAudio.last = this;
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}

const recording = { id: "r1", title: "Lesson 3", path: "/srv/rec/lesson-3.m4a", duration: 60 } as LibraryRecording;

function Player() {
  const [state, dispatch] = useReducer(playerReducer, initialPlayer(60));
  return <AudioPlayer recording={recording} alternatives={[]} state={state} dispatch={dispatch} />;
}

const open = () =>
  render(
    <I18nProvider lang="en">
      <Player />
    </I18nProvider>,
  );

beforeEach(() => {
  FakeAudio.last = null;
  playableUrl.mockReset();
  vi.stubGlobal("Audio", FakeAudio);
});

describe("Play", () => {
  it("starts the recording even when it is pressed before the file is open", async () => {
    let answer = (_url: string) => {};
    playableUrl.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    open();
    await userEvent.click(screen.getByRole("button", { name: "Play" }));
    act(() => answer("asset://lesson-3.m4a"));
    await waitFor(() => expect(FakeAudio.last?.paused).toBe(false));
  });

  it("says that the audio cannot be opened, and tries again when asked", async () => {
    playableUrl.mockRejectedValueOnce(new Error("refused")).mockResolvedValueOnce("asset://lesson-3.m4a");
    open();
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't be opened/);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Play" }).disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(FakeAudio.last).not.toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(FakeAudio.last?.paused).toBe(false);
  });

  it("says it too when the file opens but the computer cannot play it", async () => {
    playableUrl.mockResolvedValue("asset://lesson-3.caf");
    open();
    await waitFor(() => expect(FakeAudio.last).not.toBeNull());
    act(() => void FakeAudio.last?.dispatchEvent(new Event("error")));
    expect(screen.getByRole("alert").textContent).toMatch(/has not been touched/);
  });
});
