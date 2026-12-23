/**
 * Files inside the app: the engine opens them by path, so every import must send the path the
 * native dialog or Tauri's drop event gave, never a bare name. Only the Tauri modules are faked.
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadAll, mockApp } from "../../tests/unit/helpers";
import { I18nProvider } from "../i18n";
import { StoreProvider } from "../state";
import { CoursePage } from "./courses/CoursePage";
import { LessonPage } from "./lesson";
import { LibraryPage } from "./library";
import { OnboardingProvider } from "./onboarding/controller";
import { FirstNotesStep } from "./onboarding/steps/RecordingSteps";

type DropEvent = { payload: { type: "enter" | "over" | "leave" } | { type: "drop"; paths: string[] } };

const open = vi.fn<(options: Record<string, unknown>) => Promise<string | string[] | null>>();
const listeners = new Set<(event: DropEvent) => void>();

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (options: Record<string, unknown>) => open(options) }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: (listener: (event: DropEvent) => void) => {
      listeners.add(listener);
      return Promise.resolve(() => listeners.delete(listener));
    },
  }),
}));

const NOW = "2026-11-26T09:42:00Z";
const AUDIO = ["m4a", "mp3", "wav", "caf"];

beforeEach(() => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  open.mockReset();
  listeners.clear();
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setup(ui: ReactNode, scenario = "workspace") {
  const { app, rpc } = mockApp(scenario, { now: new Date(NOW) });
  await loadAll(app);
  const call = vi.spyOn(rpc, "call");
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">{ui}</I18nProvider>
    </StoreProvider>,
  );
  const sent = (method: string) => call.mock.calls.filter(([name]) => name === method).map(([, params]) => params);
  const lesson = (course: string, number: number) => {
    const row = app.store.getState().library.library?.lessons?.find((item) => item.course === course && item.number === number);
    if (!row) throw new Error(`no ${course} ${number}`);
    return row;
  };
  return { app, sent, lesson, user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }) };
}

async function drop(...paths: string[]) {
  await waitFor(() => expect(listeners.size).toBeGreaterThan(0));
  await act(async () => {
    for (const listener of [...listeners]) listener({ payload: { type: "drop", paths } });
    await Promise.resolve();
  });
}

describe("Import audio", () => {
  const library = <LibraryPage route={{ name: "library", course: null, q: "", unassigned: false }} />;
  const picked = ["/srv/in/Statistics 17 Nov.m4a", "/srv/in/other.mp3"];

  it("inspects and imports the paths chosen in the native dialog", async () => {
    open.mockResolvedValue(picked);
    const { user, sent } = await setup(library);
    await user.click(screen.getByRole("button", { name: "Import audio" }));
    await screen.findByRole("dialog", { name: "Import audio" });
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ directory: false, multiple: true, filters: [{ name: "M4A, MP3, WAV, CAF", extensions: AUDIO }] }));
    await waitFor(() => expect(sent("library.inspectAudio")).toEqual([{ paths: picked }]));
  });

  it("does nothing when the dialog is cancelled, and says so when it cannot open", async () => {
    open.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("no dialog"));
    const { app, user, sent } = await setup(library);
    await user.click(screen.getByRole("button", { name: "Import audio" }));
    expect(app.store.getState().ui.toasts).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Import audio" }));
    await waitFor(() => expect(app.store.getState().ui.toasts.map((toast) => toast.message)).toEqual([expect.stringMatching(/couldn't open/)]));
    expect(sent("library.inspectAudio")).toEqual([]);
  });

  it("takes dropped paths", async () => {
    const { sent } = await setup(library);
    await drop(...picked, "/srv/in/slides.pdf");
    await waitFor(() => expect(sent("library.inspectAudio")).toEqual([{ paths: picked }]));
  });
});

describe("Link recording", () => {
  const page = (id: string) => <LessonPage route={{ name: "lesson", id }} />;
  const start = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: "Lesson actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Link recording" }));
    return screen.getByRole("dialog");
  };

  it("copies the chosen file into this lesson", async () => {
    open.mockResolvedValue("/srv/in/new lecture.m4a");
    const { user, sent, lesson } = await setup(page("STAT-L05"));
    const dialog = await start(user);
    await user.click(within(dialog).getByRole("button", { name: "Choose files" }));
    await waitFor(() => expect(sent("library.importAudio")).toEqual([{ items: [{ path: "/srv/in/new lecture.m4a", target: lesson("STAT", 5).id }] }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(lesson("STAT", 5).recording_ids).toHaveLength(1);
  });

  it("links a file dropped on an empty lesson, once, even with its dialog open", async () => {
    const { user, sent, lesson } = await setup(page("MICRO-L03"), "course");
    await start(user);
    await drop("/srv/in/micro.wav");
    await waitFor(() => expect(lesson("MICRO", 3).recording_ids).toHaveLength(1));
    expect(sent("library.importAudio")).toEqual([{ items: [{ path: "/srv/in/micro.wav", target: lesson("MICRO", 3).id }] }]);
  });

  it("asks before taking audio from another lesson", async () => {
    const { user, sent, lesson } = await setup(page("STAT-L05"));
    const dialog = await start(user);
    const recording = lesson("STAT", 6).recording_ids[0];
    await drop("/srv/in/STAT-L06.m4a");
    expect(await within(dialog).findByText(/already belongs to Statistics.*6/)).toBeTruthy();
    expect(sent("library.editLesson")).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Move here" }));
    await waitFor(() => expect(lesson("STAT", 5).recording_ids).toEqual([recording]));
    expect(sent("library.editLesson")).toEqual([{ edit: { action: "move-audio", recording, target: lesson("STAT", 5).id } }]);
    expect(lesson("STAT", 6).recording_ids).toEqual([]);
  });

  it("refuses a file that is not audio before calling the engine", async () => {
    const { user, sent } = await setup(page("STAT-L05"));
    const dialog = await start(user);
    await drop("/srv/in/transcript.txt");
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(/can't read that file as audio/);
    expect(sent("library.importAudio")).toEqual([]);
  });

  it("names the course and number of a lesson only the calendar knows", async () => {
    const { user, sent } = await setup(page("STAT-L08"), "default");
    await start(user);
    await drop("/srv/in/eight.m4a");
    await waitFor(() => expect(sent("library.importAudio")).toEqual([{ items: [{ path: "/srv/in/eight.m4a", course: "STAT", lesson: 8 }] }]));
  });
});

describe("Folders and first notes", () => {
  it("previews the folder dropped on the Files tab", async () => {
    const { sent } = await setup(<CoursePage route={{ name: "course", code: "STAT", tab: "files" }} />, "course");
    await drop("/srv/courses/Statistics");
    await waitFor(() => expect(sent("course.link")).toEqual([{ code: "STAT", path: "/srv/courses/Statistics", dryRun: true }]));
  });

  it.each([
    ["audio", "/srv/in/first lecture.m4a"],
    ["transcript", "/srv/in/first lecture.txt"],
  ])("processes the real %s path in the last onboarding step", async (kind, path) => {
    open.mockResolvedValue(path);
    const { user, sent } = await setup(
      <OnboardingProvider step="first-notes">
        <FirstNotesStep />
      </OnboardingProvider>,
      "default",
    );
    await user.click(screen.getByRole("radio", { name: /I have a recording/ }));
    await user.click(screen.getByRole("button", { name: "Choose files" }));
    expect(await screen.findByText(path.split("/").pop() ?? "")).toBeTruthy();
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ filters: [{ name: "M4A, MP3, WAV, CAF, TXT", extensions: [...AUDIO, "txt"] }] }));
    await user.click(screen.getByRole("button", { name: /Generate/ }));
    await waitFor(() => expect(sent("lesson.process")).toEqual([{ lectureId: "STAT-L01", [kind]: path }]));
  });
});
