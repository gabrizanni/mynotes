/**
 * Files inside the app: the engine opens them by path, so every import must send the path the
 * native dialog or Tauri's drop event gave, never a bare name. Only the Tauri modules are faked.
 */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import doctorFixture from "../../tests/fixtures/rpc/doctor.get.json";
import { libraryWith, loadAll, mockApp, type MockAppOptions } from "../../tests/unit/helpers";
import { I18nProvider } from "../i18n";
import { RpcCode, RpcError } from "../rpc";
import { StoreProvider } from "../state";
import { CoursePage } from "./courses/CoursePage";
import { LessonPage } from "./lesson";
import { LibraryPage } from "./library";
import { audioExtensions } from "./library/model";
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
const AUDIO = audioExtensions(null);
const TEXT = ["txt", "md", "docx", "pdf", "srt", "vtt"];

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
    await user.click(screen.getByRole("button", { name: "Import audio or text" }));
    await screen.findByRole("dialog", { name: "Import audio or text" });
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ directory: false, multiple: true, filters: [{ name: "M4A, MP3, WAV, AAC, AIF…", extensions: [...AUDIO, ...TEXT] }] }));
    await waitFor(() => expect(sent("library.inspectAudio")).toEqual([{ paths: picked }]));
  });

  it("shows on Linux also the files whose extension is in capitals", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15");
    open.mockResolvedValue(null);
    const { user } = await setup(library);
    await user.click(screen.getByRole("button", { name: "Import audio or text" }));
    await waitFor(() => expect(open).toHaveBeenCalled());
    const [{ name, extensions }] = (open.mock.calls[0]?.[0] as { filters: [{ name: string; extensions: string[] }] }).filters;
    expect(name).toBe("M4A, MP3, WAV, AAC, AIF…");
    expect(extensions).toEqual(expect.arrayContaining(["wav", "WAV", "pdf", "PDF"]));
  });

  it("does nothing when the dialog is cancelled, and says so when it cannot open", async () => {
    open.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("no dialog"));
    const { app, user, sent } = await setup(library);
    await user.click(screen.getByRole("button", { name: "Import audio or text" }));
    expect(app.store.getState().ui.toasts).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Import audio or text" }));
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
      "/srv/in/broken.m4a": "broken.m4a: Il file audio è incompleto o rovinato: copialo di nuovo dal registratore o dal telefono.",
      "/srv/in/cloud.m4a": "Scarica il file dal cloud prima di importarlo",
      "/srv/in/odd.m4a": "Un motivo nuovo",
    };
    const { user, sent } = await setup(library, "workspace", { answers: inspecting(bad) });
    await drop(...Object.keys(bad), good);
    const refused = await screen.findByRole("region", { name: "3 files can't be imported" });
    expect(within(refused).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "broken.m4aIt can't be read, or it's incomplete. Copy it again from where it was recorded.",
      "cloud.m4aIt's still in the cloud. Download it, then try again.",
      "odd.m4aMyNotes can't use this file. Check that it plays, then try again.",
    ]);
    await user.click(screen.getByRole("button", { name: "Import 1 file" }));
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
      await page.user.click(await screen.findByRole("button", { name: "Import 1 file" }));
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
      await waitFor(() => expect(toasts()).toEqual(["1 file imported."]));
    });

    it("tells when it failed", async () => {
      const { toasts } = await leave(() => {
        throw new RpcError("library.importAudio", RpcCode.CliError, "disco pieno");
      });
      await waitFor(() => expect(toasts()).toEqual(["Couldn't import the files. Your originals are untouched. Try again."]));
    });

    it("counts nothing as imported when the engine already had it", async () => {
      const { toasts } = await leave(imported(true));
      await waitFor(() => expect(toasts()).toEqual(["These files are already in your library."]));
    });
  });
});

describe("Import transcripts", () => {
  const library = <LibraryPage route={{ name: "library", course: null, q: "", unassigned: false }} />;
  const row = (name: string) => within(screen.getByText(name).closest("li") ?? document.body);

  it("reads the course and the lesson from the name, and lets the student correct both", async () => {
    const { user, sent, lesson, toasts } = await setup(library);
    await drop("/srv/in/Statistics lezione 9.docx", "/srv/in/scorte.txt");
    await screen.findByText("scorte.txt");
    expect(row("Statistics lezione 9.docx").getByRole<HTMLSelectElement>("combobox", { name: "Course" }).value).toBe("STAT");
    expect(row("Statistics lezione 9.docx").getByRole<HTMLInputElement>("textbox", { name: "Lesson" }).value).toBe("9");
    // Nothing in this one says where it goes: it waits in the library unless the student says.
    expect(row("scorte.txt").getByRole<HTMLSelectElement>("combobox", { name: "Course" }).value).toBe("");
    await user.selectOptions(row("scorte.txt").getByRole("combobox", { name: "Course" }), "MICRO");
    await user.type(row("scorte.txt").getByRole("textbox", { name: "Lesson" }), "0");
    await user.click(screen.getByRole("button", { name: "Import 2 files" }));
    expect(row("scorte.txt").getByText("Use a whole number from 1 to 999.")).toBeTruthy();
    expect(sent("library.importTranscript")).toEqual([]);
    await user.clear(row("scorte.txt").getByRole("textbox", { name: "Lesson" }));
    await user.type(row("scorte.txt").getByRole("textbox", { name: "Lesson" }), "12");
    await user.click(screen.getByRole("button", { name: "Import 2 files" }));
    await waitFor(() => expect(toasts()).toEqual(["2 files imported."]));
    expect(sent("library.importTranscript")).toEqual([
      { path: "/srv/in/Statistics lezione 9.docx", course: "STAT", lesson: 9 },
      { path: "/srv/in/scorte.txt", course: "MICRO", lesson: 12 },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(lesson("STAT", 9).transcript_ids).toHaveLength(1);
  });

  it("brings in the audio and the texts of one drop together", async () => {
    const { user, sent, toasts } = await setup(library, "workspace", {
      answers: { "library.inspectAudio": () => ({ exitCode: 0, data: { status: "OK", files: [{ path: "/srv/in/five.m4a", name: "five.m4a", duration: 60, recorded_at: null, size: 1, duplicate: false }] } }) },
    });
    await drop("/srv/in/five.m4a", "/srv/in/STAT_L09.txt", "/srv/in/photo.png");
    await user.click(await screen.findByRole("button", { name: "Import 2 files" }));
    expect(sent("library.inspectAudio")).toEqual([{ paths: ["/srv/in/five.m4a"] }]);
    await waitFor(() => expect(toasts()).toEqual(["2 files imported."]));
    expect([sent("library.importAudio").length, sent("library.importTranscript").length]).toEqual([1, 1]);
  });

  it("asks before a text takes the place of another, and leaves the other files alone", async () => {
    const { user, sent, toasts } = await setup(library);
    await drop("/srv/in/STAT_L06 bis.txt", "/srv/in/STAT_L09.txt", "/srv/in/MICRO_L04 bis.txt");
    await user.click(await screen.findByRole("button", { name: "Import 3 files" }));
    expect((await row("STAT_L06 bis.txt").findByRole("alert")).textContent).toMatch(/^Lesson 6 already has a transcript\. Nothing was added/);
    expect(row("MICRO_L04 bis.txt").getByRole("alert").textContent).toMatch(/^Lesson 4 already has a transcript/);
    expect(toasts()).toEqual(["1 file imported."]);
    expect(screen.queryByText("STAT_L09.txt")).toBeNull();
    const before = sent("library.importTranscript").length;
    await user.click(row("STAT_L06 bis.txt").getByRole("button", { name: "Use this text STAT_L06 bis.txt" }));
    await waitFor(() => expect(screen.queryByText("STAT_L06 bis.txt")).toBeNull());
    expect(sent("library.importTranscript").slice(before)).toEqual([{ path: "/srv/in/STAT_L06 bis.txt", course: "STAT", lesson: 6, replace: true }]);
    expect(screen.getByText("MICRO_L04 bis.txt")).toBeTruthy();
  });

  it("says which file has no text to read, and keeps the others", async () => {
    const answers = {
      "library.importTranscript": (params: unknown) => {
        if ((params as { path: string }).path.endsWith(".pdf")) throw new RpcError("library.importTranscript", RpcCode.CliError, "Questo PDF contiene solo immagini.");
        return { exitCode: 0, data: { status: "OK", duplicate: false } };
      },
    };
    const { user, toasts } = await setup(library, "workspace", { answers });
    await drop("/srv/in/scan.pdf", "/srv/in/STAT_L09.txt");
    await user.click(await screen.findByRole("button", { name: "Import 2 files" }));
    expect((await screen.findByRole("region", { name: "1 file can't be imported" })).textContent).toMatch(/scan\.pdf.*couldn't read the text of this file/);
    expect(toasts()).toEqual(["1 file imported."]);
  });

  it("tells what was left out when the window was closed in the meantime", async () => {
    let end = () => {};
    const copied = new Promise<void>((resolve) => (end = resolve));
    const taken = { exitCode: 0, data: { status: "CONFLICT", code: "LESSON_HAS_TRANSCRIPT", lecture_id: "STAT-L06", existing: [], in_course_word: true, message: "La lezione 6 ha già i suoi appunti." } };
    const { user, toasts } = await setup(library, "workspace", { answers: { "library.importTranscript": () => copied.then(() => taken) } });
    await drop("/srv/in/STAT_L06.txt");
    await user.click(await screen.findByRole("button", { name: "Import 1 file" }));
    await user.click(screen.getByRole("button", { name: "Keep working" }));
    end();
    await waitFor(() => expect(toasts()).toEqual([expect.stringMatching(/^1 text wasn't added/)]));
  });
});

describe("Add audio or a transcript", () => {
  const page = (id: string) => <LessonPage route={{ name: "lesson", id }} />;
  const start = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: "Lesson actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Add audio or transcript" }));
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
    expect((await within(dialog).findByRole("status")).textContent).toBe("Copying five.wav…A file saved a moment ago can take a few seconds. You can close this: the copy goes on, and a notice tells you how it went.");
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

  it("adds a text to a lesson that has none, and shows it", async () => {
    const fixtures = libraryWith("course", ({ lesson }) => Object.assign(lesson("MICRO", 3), { in_course_word: false }));
    const { sent, lesson, toasts } = await setup(page("MICRO-L03"), "course", { fixtures });
    await drop("/srv/in/sbobina.docx");
    await waitFor(() => expect(lesson("MICRO", 3).transcript_ids).toHaveLength(1));
    expect(sent("library.importTranscript")).toEqual([{ path: "/srv/in/sbobina.docx", course: "MICRO", lesson: 3 }]);
    expect(toasts()).toEqual(["sbobina.docx is now this lesson's transcript."]);
  });

  it("asks before a text takes the place of the one the lesson has", async () => {
    const { user, sent, lesson, toasts } = await setup(page("STAT-L06"));
    const before = lesson("STAT", 6).transcript_ids;
    const dialog = await start(user);
    await drop("/srv/in/sbobina.txt");
    expect(await within(dialog).findByText(/^Lesson 6 already has a transcript\. Nothing was added/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect([lesson("STAT", 6).transcript_ids, toasts()]).toEqual([before, []]);
    await drop("/srv/in/sbobina.txt");
    await user.click(await within(dialog).findByRole("button", { name: "Use this text" }));
    await waitFor(() => expect(toasts()).toEqual(["sbobina.txt is now this lesson's transcript."]));
    expect(sent("library.importTranscript").at(-1)).toEqual({ path: "/srv/in/sbobina.txt", course: "STAT", lesson: 6, replace: true });
    expect(lesson("STAT", 6).transcript_ids).toHaveLength(before.length + 1);
  });

  it("says how the copy went even when the window was closed before the end", async () => {
    let end = () => {};
    const copied = new Promise<void>((resolve) => (end = resolve));
    const refuse = () => copied.then(() => Promise.reject(new RpcError("library.importTranscript", RpcCode.CliError, "Il file è vuoto.")));
    const { user, toasts } = await setup(page("STAT-L06"), "workspace", { answers: { "library.importTranscript": refuse } });
    const dialog = await start(user);
    await drop("/srv/in/vuoto.txt");
    expect(await within(dialog).findByText(/You can close this: the copy goes on/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    end();
    await waitFor(() => expect(toasts()).toEqual([expect.stringMatching(/^vuoto\.txt/)]));
  });

  it("adds a text as the next part of the lesson, and says in which order", async () => {
    const { user, sent, toasts } = await setup(page("STAT-L06"));
    const dialog = await start(user);
    await drop("/srv/in/seconda parte.txt");
    await user.click(await within(dialog).findByRole("button", { name: "It's the next part: join them" }));
    await waitFor(() => expect(toasts()[0]).toMatch(/^The texts are joined in this order: “.+”, “seconda parte\.txt”\. The originals stay in Library\.$/));
    expect(sent("library.importTranscript").at(-1)).toEqual({ path: "/srv/in/seconda parte.txt", course: "STAT", lesson: 6, join: true });
  });

  it("refuses a file that is neither audio nor text before calling the engine", async () => {
    const { user, sent } = await setup(page("STAT-L05"));
    const dialog = await start(user);
    await drop("/srv/in/photo.png");
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(/can't read that file/);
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
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ filters: [{ name: "M4A, MP3, WAV, AAC, AIF…", extensions: [...AUDIO, ...TEXT] }] }));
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

  it("on Windows writes from a text while the speech model is still missing, and asks a recording to wait", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    const doctor = structuredClone(doctorFixture);
    Object.assign(doctor.data.checks.transcription, { status: "missing", model_present: false });
    const noModel = { fixtures: { ...emptyCourse.fixtures, "doctor.get": doctor } };
    const { generate, sent } = await lastStep("/srv/in/Lesson 3.m4a", noModel);
    expect(await screen.findByText(/Recordings need the speech model/)).toBeTruthy();
    await generate();
    expect(sent("lesson.process")).toEqual([]);
    cleanup();
    const text = await lastStep("/srv/in/Lezione 4 scorte.txt", noModel);
    expect(screen.queryByText(/Recordings need the speech model/)).toBeNull();
    await text.generate();
    await waitFor(() => expect(text.sent("lesson.process")).toHaveLength(1));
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
