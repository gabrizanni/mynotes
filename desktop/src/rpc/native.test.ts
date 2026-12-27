import { beforeEach, describe, expect, it, vi } from "vitest";

import rustTable from "../../src-tauri/src/backend/methods.rs?raw";
import { methods } from "./schema";

const invoke = vi.fn<(command: string, args?: unknown) => Promise<unknown>>();
const convertFileSrc = vi.fn((path: string) => `asset://localhost/${encodeURIComponent(path)}`);

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => invoke(command, args),
  convertFileSrc: (path: string) => convertFileSrc(path),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => undefined) }));

const native = await import("./native");

beforeEach(() => {
  invoke.mockReset();
  convertFileSrc.mockClear();
});

describe("native commands", () => {
  it("asks Rust to allow a recording before building its asset URL", async () => {
    invoke.mockResolvedValue("/srv/rec/STAT-L01.m4a");
    const url = await native.playableUrl("/srv/rec/../rec/STAT-L01.m4a");
    expect(invoke).toHaveBeenCalledWith("audio_source", { path: "/srv/rec/../rec/STAT-L01.m4a" });
    expect(convertFileSrc).toHaveBeenCalledWith("/srv/rec/STAT-L01.m4a"); // The canonical path the scope allowed.
    expect(url).toBe("asset://localhost/%2Fsrv%2Frec%2FSTAT-L01.m4a");
  });

  it("reads the recording itself on Linux, whose players open no asset address", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15");
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
    const sound = new Blob(["sound"], { type: "audio/mp4" });
    const read = vi.fn(() => Promise.resolve({ ok: true, status: 200, blob: () => Promise.resolve(sound) }));
    const copy = vi.fn(() => "blob:tauri://localhost/1");
    vi.stubGlobal("fetch", read);
    vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: copy }));
    invoke.mockResolvedValue("/srv/rec/STAT-L01.m4a");
    expect(await native.playableUrl("/srv/rec/STAT-L01.m4a")).toBe("blob:tauri://localhost/1");
    expect(read).toHaveBeenCalledWith("asset://localhost/%2Fsrv%2Frec%2FSTAT-L01.m4a");
    expect(copy).toHaveBeenCalledWith(sound);
    read.mockResolvedValue({ ok: false, status: 403, blob: () => Promise.resolve(sound) });
    await expect(native.playableUrl("/srv/rec/STAT-L01.m4a")).rejects.toThrow(/cannot be read/);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("asks the engine for a WAV where the player does not know AAC, as in the AppImage", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15");
    const known = vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("");
    const read = vi.fn((_url: string) => Promise.resolve({ ok: true, status: 200, blob: () => Promise.resolve(new Blob(["sound"])) }));
    vi.stubGlobal("fetch", read);
    vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: () => "blob:tauri://localhost/2" }));
    const wav = "/srv/ws/state/listening/0123456789abcdef.wav";
    invoke.mockImplementation((name, args) => Promise.resolve(name === "rpc_call" ? { exitCode: 0, data: { status: "OK", path: wav } } : (args as { path: string }).path));
    const asked = () => invoke.mock.calls.filter(([name]) => name === "rpc_call").map(([, args]) => args);
    expect(await native.playableUrl("/srv/rec/STAT-L01.m4a")).toBe("blob:tauri://localhost/2");
    expect(asked()).toEqual([{ method: "library.playable", params: { path: "/srv/rec/STAT-L01.m4a" } }]);
    expect(read).toHaveBeenLastCalledWith(`asset://localhost/${encodeURIComponent(wav)}`);
    await native.playableUrl("/srv/rec/voice.MP3"); // Every GStreamer knows it.
    known.mockReturnValue("maybe"); // The .deb, with its decoder.
    await native.playableUrl("/srv/rec/STAT-L01.m4a");
    expect(asked()).toHaveLength(1);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("builds no URL for a recording Rust refuses", async () => {
    invoke.mockRejectedValue({ code: -32602, message: "the path is outside your MyNotes folders" });
    await expect(native.playableUrl("/etc/passwd")).rejects.toThrow(/outside/);
    expect(convertFileSrc).not.toHaveBeenCalled();
  });

  it("opens links and settings through their Rust commands", async () => {
    invoke.mockResolvedValue(null);
    await native.openExternal("https://github.com/openai/codex");
    expect(invoke).toHaveBeenLastCalledWith("open_external", { url: "https://github.com/openai/codex" });
    await native.openSystemSettings("microphone");
    expect(invoke).toHaveBeenLastCalledWith("open_system_settings", { pane: "microphone" });
  });

  it("asks Rust for the notification of a newer version, with its number alone", async () => {
    invoke.mockResolvedValue(null);
    await native.notifyUpdate("0.6.0");
    expect(invoke).toHaveBeenLastCalledWith("notify_update", { version: "0.6.0" });
  });
});

it("calls only methods the shell lets through: a missing one is refused in the real window, and nowhere else", () => {
  const allowed = new Set([...rustTable.matchAll(/^ {4}\("([a-z]+\.[a-zA-Z]+)", Lane::/gm)].map(([, name]) => name));
  // Answered by the shell itself (installer.rs).
  const own = ["setup.status", "setup.run"];
  expect(allowed.size).toBeGreaterThan(50);
  expect(Object.keys(methods).filter((name) => !allowed.has(name) && !own.includes(name))).toEqual([]);
});
