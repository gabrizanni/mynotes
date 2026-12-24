/**
 * Files inside the app: the engine opens them by path, so every import must send the path the
 * native dialog or Tauri's drop event gave, never a bare name. Only the Tauri modules are faked.
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { libraryWith, loadAll, mockApp, type MockAppOptions } from "../../tests/unit/helpers";
import { I18nProvider } from "../i18n";
import { RpcCode, RpcError } from "../rpc";
import { StoreProvider } from "../state";
import { CoursePage } from "./courses/CoursePage";
import { LessonPage } from "./lesson";
import { LibraryPage } from "./library";
import { OnboardingProvider } from "./onboarding/controller";
import { EMPTY_RECORD, type OnboardingRecord } from "./onboarding/model";
import { FirstNotesStep } from "./onboarding/steps/RecordingSteps";
import { browserStorage, loadRecord, saveRecord } from "./onboarding/storage";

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

async function setup(ui: ReactNode, scenario = "workspace", options: MockAppOptions = {}) {
  const { app, rpc } = mockApp(scenario, { now: new Date(NOW), ...options });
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
  const toasts = () => app.store.getState().ui.toasts.map((toast) => toast.message);
  return { app, sent, lesson, toasts, user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }) };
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

  const good = "/srv/in/good.m4a";
  /** Like the engine: the first bad file fails the whole list, with a reason and no name. */
  const inspecting = (bad: Record<string, string>) => ({
    "library.inspectAudio": (params: unknown) => {
      const { paths } = params as { paths: string[] };
      const reason = paths.map((path) => bad[path]).find(Boolean);
      if (reason) throw new RpcError("library.inspectAudio", RpcCode.CliError, reason);
      const files = paths.map((path) => ({ path, name: path.split("/").pop(), duration: 60, recorded_at: null, size: 1, duplicate: false, name_collision: false }));
      return { exitCode: 0, data: { status: "OK", files } };
    },
  });

  it("names each file it cannot take and why, and imports the others", async () => {
    const bad = {
      "/srv/in/broken.m4a": "Il file audio non è leggibile o è incompleto",
      "/srv/in/cloud.m4a": "Scarica il file dal cloud prima di importarlo",
      "/srv/in/odd.m4a": "Un motivo nuovo",
    };
    const { user, sent } = await setup(library, "workspace", { answers: inspecting(bad) });
    await drop(...Object.keys(bad), good);
    const refused = await screen.findByRole("region", { name: "3 files can't be imported" });
    expect(within(refused).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "broken.m4aIt can't be read, or it's incomplete. Copy it again from where it was recorded.",
      "cloud.m4aIt's still in the cloud. Download it, then try again.",
      "odd.m4aUn motivo nuovo",
    ]);
    await user.click(screen.getByRole("button", { name: "Import 1 recording" }));
    await waitFor(() => expect(sent("library.importAudio")).toEqual([{ items: [{ path: good }] }]));
  });

  it("says why when the only file is no good, and offers to choose again", async () => {
    await setup(library, "workspace", { answers: inspecting({ [good]: "Il file non contiene una traccia audio" }) });
    await drop(good);
    expect((await screen.findByRole("region", { name: "1 file can't be imported" })).textContent).toMatch(/good\.m4a.*It has no audio in it\./);
    expect(screen.getByRole("button", { name: "Choose files" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Import \d/ })).toBeNull();
  });

  it("blames no file when the engine does not answer", async () => {
    const down = () => {
      throw new RpcError("library.inspectAudio", RpcCode.InternalError, "gone");
    };
    await setup(library, "workspace", { answers: { "library.inspectAudio": down } });
    await drop(...picked);
    expect((await screen.findByRole("alert")).textContent).toMatch(/^MyNotes couldn't check these files\. Nothing was imported\./);
    expect(screen.queryByRole("region", { name: /can't be imported/ })).toBeNull();
  });

  describe("while it copies", () => {
    /** Leaves the dialog during the copy, which then ends with `answer`. */
    async function leave(answer: () => unknown) {
      let end = () => {};
      const copied = new Promise<void>((resolve) => {
        end = resolve;
      });
      const page = await setup(library, "workspace", { answers: { ...inspecting({}), "library.importAudio": () => copied.then(answer) } });
      await drop(good);
      await page.user.click(await screen.findByRole("button", { name: "Import 1 recording" }));
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).queryByRole("button", { name: "Cancel" })).toBeNull();
      expect(dialog.textContent).toMatch(/You can close this window: the copy goes on/);
      await page.user.click(within(dialog).getByRole("button", { name: "Keep working" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(page.toasts()).toEqual([]);
      end();
      return page;
    }
    const imported = (duplicate: boolean) => () => ({ exitCode: 0, data: { status: "OK", imported: [{ recording_id: "r", duplicate, name: "good.m4a" }] } });

    it("offers no cancel it cannot keep, and tells how it ended", async () => {
      const { toasts } = await leave(imported(false));
      await waitFor(() => expect(toasts()).toEqual(["1 recording imported."]));
    });

    it("tells when it failed", async () => {
      const { toasts } = await leave(() => {
        throw new RpcError("library.importAudio", RpcCode.CliError, "disco pieno");
      });
      await waitFor(() => expect(toasts()).toEqual(["Couldn't import the recordings. Your originals are untouched. Try again."]));
    });

    it("counts nothing as imported when the engine already had it", async () => {
      const { toasts } = await leave(imported(true));
      await waitFor(() => expect(toasts()).toEqual(["These recordings are already in your library."]));
    });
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
    const fixtures = libraryWith("course", ({ lesson }) => Object.assign(lesson("MICRO", 3), { in_course_word: false }));
    const { user, sent, lesson } = await setup(page("MICRO-L03"), "course", { fixtures });
    expect(screen.getByRole("button", { name: "Choose files" })).toBeTruthy(); // The page has its own drop zone.
    await start(user);
    await drop("/srv/in/micro.wav");
    await waitFor(() => expect(lesson("MICRO", 3).recording_ids).toHaveLength(1));
    expect(sent("library.importAudio")).toEqual([{ items: [{ path: "/srv/in/micro.wav", target: lesson("MICRO", 3).id }] }]);
  });

  it("says why it waits for a file just saved, and why the engine refused it", async () => {
    let refuse: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => (refuse = resolve));
    const answers = {
      "library.importAudio": () =>
        waiting.then(() => {
          throw new RpcError("library.importAudio", RpcCode.CliError, "Il file è ancora in copia: five.wav sta cambiando. Aspetta che finisca e riprova.");
        }),
    };
    const { user } = await setup(page("STAT-L05"), "workspace", { answers });
    const dialog = await start(user);
    await drop("/srv/in/five.wav");
    expect((await within(dialog).findByRole("status")).textContent).toBe("Copying five.wav…A file saved a moment ago can take a few seconds.");
    refuse();
    expect((await within(dialog).findByRole("alert")).textContent).toBe("five.wav wasn't linked. It's still being copied. Wait for it to finish, then try again.");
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

  it("asks before taking the audio of a removed lesson, and says whose it was", async () => {
    const fixtures = libraryWith("workspace", ({ lesson }) => Object.assign(lesson("STAT", 6), { hidden: true }));
    const { user, sent, toasts, lesson } = await setup(page("STAT-L05"), "workspace", { fixtures });
    const recording = lesson("STAT", 6).recording_ids[0];
    const dialog = await start(user);
    await drop("/srv/in/STAT-L06.m4a");
    expect(await within(dialog).findByText(/^STAT-L06\.m4a belongs to Statistics.*6, which you removed\. Move it to this lesson/)).toBeTruthy();
    expect([sent("library.editLesson"), toasts()]).toEqual([[], []]);
    await user.click(within(dialog).getByRole("button", { name: "Move here" }));
    await waitFor(() => expect(lesson("STAT", 5).recording_ids).toEqual([recording]));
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

  const lastStep = async (path: string, options?: MockAppOptions, record: Partial<OnboardingRecord> = {}) => {
    saveRecord(browserStorage(), { ...EMPTY_RECORD, courseCode: "STAT", ...record });
    open.mockResolvedValue(path);
    const page = await setup(
      <OnboardingProvider step="first-notes">
        <FirstNotesStep />
      </OnboardingProvider>,
      "default",
      options,
    );
    await page.user.click(screen.getByRole("radio", { name: /I have a recording/ }));
    await page.user.click(screen.getByRole("button", { name: "Choose files" }));
    const number = await screen.findByRole<HTMLInputElement>("textbox", { name: "Lesson number" });
    const generate = () => page.user.click(screen.getByRole("button", { name: "Generate" }));
    return { ...page, number, generate };
  };
  const emptyCourse = { fixtures: { "library.list": { exitCode: 0, data: { lessons: [], recordings: [], transcripts: [] } } } };

  it.each([
    ["Lezione 4 scorte.txt", "4"],
    ["STAT_L12.docx", "12"],
    ["Lesson 3.m4a", "3"],
  ])("gives %s the number its name says", async (name, expected) => {
    const { number, generate, sent } = await lastStep(`/srv/in/${name}`, emptyCourse);
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ filters: [{ name: "M4A, MP3, WAV, CAF, TXT, MD, DOCX, PDF, SRT, VTT", extensions: [...AUDIO, "txt", "md", "docx", "pdf", "srt", "vtt"] }] }));
    expect(number.value).toBe(expected);
    expect(screen.getByText(/^Read from the file name/)).toBeTruthy();
    await generate();
    await waitFor(() => expect(sent("lesson.process")).toHaveLength(1));
    expect(sent("lesson.process")[0]).toMatchObject({ lectureId: `STAT-L${expected.padStart(2, "0")}` });
    expect(loadRecord(browserStorage()).firstLecture).toBe(`STAT-L${expected.padStart(2, "0")}`);
  });

  it("proposes the first lesson of a new course, and takes the student's number", async () => {
    const { user, number, generate, sent } = await lastStep("/srv/in/first lecture.m4a", emptyCourse);
    expect(number.value).toBe("1");
    await user.clear(number);
    await generate();
    expect(screen.getByText("Use a whole number from 1 to 999.")).toBeTruthy();
    expect(sent("lesson.process")).toEqual([]);
    await user.type(number, "6");
    await generate();
    await waitFor(() => expect(sent("lesson.process")).toEqual([{ lectureId: "STAT-L06", audio: "/srv/in/first lecture.m4a" }]));
  });

  it("adds the transcript to its lesson, then writes its notes", async () => {
    const { generate, sent } = await lastStep("/srv/in/Lezione 4 scorte.txt", emptyCourse);
    await generate();
    await waitFor(() => expect(sent("lesson.process")).toEqual([{ lectureId: "STAT-L04" }]));
    expect(sent("library.importTranscript")).toEqual([{ path: "/srv/in/Lezione 4 scorte.txt", course: "STAT", lesson: 4 }]);
  });

  it("asks before it uses a text in place of the one the lesson has", async () => {
    const { user, number, generate, sent } = await lastStep("/srv/in/Lesson 6.txt");
    await generate();
    expect(await screen.findByText(/^Lesson 6 already has a transcript\. Nothing was added/)).toBeTruthy();
    expect(sent("lesson.process")).toEqual([]);
    // Another number is one way out: what was said of the first one goes away.
    await user.clear(number);
    await user.type(number, "7");
    expect(screen.queryByText(/already has/)).toBeNull();
    await user.clear(number);
    await user.type(number, "6");
    await generate();
    await user.click(await screen.findByRole("button", { name: "Use this text" }));
    await waitFor(() => expect(sent("lesson.process")).toEqual([{ lectureId: "STAT-L06" }]));
    expect(sent("library.importTranscript").at(-1)).toEqual({ path: "/srv/in/Lesson 6.txt", course: "STAT", lesson: 6, replace: true });
  });

  it("says that a file has no text to read, and starts nothing", async () => {
    const refuse = () => {
      throw new RpcError("library.importTranscript", RpcCode.CliError, "Il file è vuoto.");
    };
    const { generate, sent } = await lastStep("/srv/in/Lesson 6.pdf", { answers: { "library.importTranscript": refuse } });
    await generate();
    expect(await screen.findByText(/^MyNotes couldn't read the text of this file/)).toBeTruthy();
    expect(sent("lesson.process")).toEqual([]);
  });
});
