/** The lesson page and its menu, against the ids, dates and requests of the real engine. */
import { cleanup, act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { audioOverText, laterParts, libraryWith, loadAll, mockApp, textMoved, writtenFromText, type LibraryEdit, type MockAppOptions } from "../../../tests/unit/helpers";
import { I18nProvider, type Lang } from "../../i18n";
import { RpcCode, RpcError, type LibraryLesson, type LibraryRecording } from "../../rpc";
import { toJob } from "../../rpc/jobs";
import { startSync, StoreProvider } from "../../state";
import { LessonPage } from "./index";
import type * as Platform from "./platform";
import { pickFiles } from "./platform";

vi.mock("./platform", async (original) => ({ ...(await original<typeof Platform>()), pickFiles: vi.fn(() => Promise.resolve([])) }));

const NOW = "2026-11-26T09:42:00Z";

beforeEach(() => {
  vi.stubEnv("TZ", "Europe/Rome");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type EditAnswer = () => Promise<{ exitCode: number; data: Record<string, unknown> }>;

/** `answerEdit` stands in for `library.editLesson`; every other call reaches the mock. */
async function openLesson(pageId: string | ((lessons: LibraryLesson[]) => string), scenario = "generate", answerEdit?: EditAnswer, { lang = "en", ...options }: MockAppOptions & { lang?: Lang } = {}) {
  const { app, rpc } = mockApp(scenario, { now: new Date(NOW), ...options });
  await loadAll(app);
  const lessons = () => app.store.getState().library.library?.lessons ?? [];
  const id = typeof pageId === "string" ? pageId : pageId(lessons());
  const real = rpc.call.bind(rpc);
  const call = vi.spyOn(rpc, "call").mockImplementation(((method, ...rest) =>
    answerEdit && method === "library.editLesson" ? answerEdit() : real(method, ...rest)));
  render(
    <StoreProvider value={app}>
      <I18nProvider lang={lang}>
        <LessonPage route={{ name: "lesson", id }} />
      </I18nProvider>
    </StoreProvider>,
  );
  const find = (course: string, number: number) => {
    const row = lessons().find((lesson) => lesson.course === course && lesson.number === number);
    if (!row) throw new Error(`no ${course} ${number} in the library`);
    return row;
  };
  const sent = (method: string) => call.mock.calls.filter(([name]) => name === method).map(([, params]) => params);
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const menu = async (item: string) => {
    await user.click(screen.getByRole("button", { name: "Lesson actions" }));
    await user.click(screen.getByRole("menuitem", { name: item }));
    return screen.getByRole(item === "Remove lesson" ? "alertdialog" : "dialog");
  };
  return { app, rpc, user, find, sent, menu };
}

/** An answer that comes when the test says so; the mock then does its work. */
function pending() {
  let answer = () => {};
  const answered = new Promise<undefined>((resolve) => {
    answer = () => resolve(undefined);
  });
  return { answered, answer };
}

/** A lesson of the "generate" scenario after a change to the library. */
const openEdited = (pageId: Parameters<typeof openLesson>[0], edit: (library: LibraryEdit) => void, options: MockAppOptions & { lang?: Lang } = {}) =>
  openLesson(pageId, "generate", undefined, { ...options, fixtures: { ...libraryWith("generate", edit), ...options.fixtures } });

const registryIdOf = (course: string, number: number) => (lessons: LibraryLesson[]) => lessons.find((row) => row.course === course && row.number === number)?.id ?? "";

describe("a lecture in another language than the course", () => {
  const message = "Questa lezione è in italiano: l’ho trascritta in italiano.";
  const heard = (language: string) => ({
    answers: { "library.transcript": () => ({ exitCode: 0, data: { path: "~/STAT-L07.txt", text: `${message}\n[00:00:01–00:00:05] UNKNOWN: Buongiorno.`, truncated: false, encoding: "utf-8", size: 90, other_language: { language, message } } }) },
  });

  it("is said once, over the transcript, with the way to the course profile", async () => {
    const { app, user } = await openLesson("STAT-L07", "generate", undefined, heard("it"));
    expect(await screen.findByText(/^This lecture is in Italian, and MyNotes transcribed it in Italian\./)).toBeTruthy();
    expect(screen.queryByText(message)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Correct the course" }));
    expect(app.store.getState().ui.route).toEqual({ name: "course", code: "STAT", tab: "profile" });
  });

  it("is not said when the course has that language by now", async () => {
    await openLesson("STAT-L07", "generate", undefined, heard("en"));
    expect(await screen.findByText("Buongiorno.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Correct the course" })).toBeNull();
  });
});

describe("lesson identity", () => {
  it.each([
    ["the lecture id", "STAT-L07"],
    ["the registry id", registryIdOf("STAT", 7)],
  ])("opens the same lesson by %s", async (_name, id) => {
    const { sent } = await openLesson(id);
    expect(screen.getByRole("heading", { level: 1, name: "Lesson 7" })).toBeTruthy();
    expect(screen.getByText(/^Thursday .*26/)).toBeTruthy();
    await waitFor(() => expect(sent("library.transcript")).toEqual([{ lectureId: "STAT-L07" }]));
  });

  it("goes on as a lesson with one recording once the student has said which one to use", async () => {
    const { user, sent } = await openLesson(registryIdOf("CORPFIN", 2), "course");
    await user.click(screen.getByRole("button", { name: "Use this recording" }));
    await waitFor(() => expect(sent("library.preferAudio")).toHaveLength(1));
    expect(sent("transcription.run")).toEqual([]);
    await user.click(await screen.findByRole("button", { name: "Transcribe only" }));
    await waitFor(() => expect(sent("transcription.run")).toEqual([{ lectureId: "CORPFIN-L02" }]));
  });
});

it("starts one transcription, however many times the button is pressed", async () => {
  const { answered, answer } = pending();
  const { user, sent } = await openEdited("STAT-L07", ({ lesson, recording }) => {
    Object.assign(lesson("STAT", 7), { transcript_ids: [] });
    Object.assign(recording("rstat07aa71c2"), { transcription_status: "NOT_STARTED", can_transcribe: true });
  }, { answers: { "transcription.run": () => answered } });
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Transcribe only" });
  await user.dblClick(button);
  expect(sent("transcription.run")).toHaveLength(1);
  expect(button.disabled).toBe(true);
  answer();
  await waitFor(() => expect(button.isConnected && button.disabled).toBe(false));
});

describe("a lesson whose number changed", () => {
  const generate = () => screen.queryByRole("button", { name: "Generate notes" });

  it("says why notes wait, and lets them start once its files are confirmed", async () => {
    const { app, rpc, user, find, sent } = await openLesson(registryIdOf("STAT", 7));
    const { id } = find("STAT", 7);
    expect(generate()).toBeTruthy();
    // The engine asks for it by itself, after a new number over files that already exist.
    const { data } = await rpc.call("library.editLesson", { edit: { action: "update", id, patch: { number: 9 }, preview: true } });
    await rpc.call("library.editLesson", { edit: { action: "update", id, patch: { number: 9 }, token: data.token } });
    await act(() => app.actions.library.refresh());

    expect(find("STAT", 9).revision_required).toBe(true);
    expect(generate()).toBeNull();
    const card = screen.getByRole("region", { name: "Confirm this lesson's files" });
    expect(card.textContent).toMatch(/It was Lesson 7 and is now Lesson 9\..*STAT-L07\.txt/);
    await user.click(within(card).getByRole("button", { name: "Confirm this transcript" }));

    await waitFor(() => expect(generate()).toBeTruthy());
    expect(sent("library.editLesson").at(-1)).toEqual({ edit: { action: "review-sources", id, transcript: "tstat07" } });
    expect(app.store.getState().ui.toasts.at(-1)?.message).toBe("Files confirmed. You can generate the notes now.");
    expect(screen.queryByRole("region", { name: "Confirm this lesson's files" })).toBeNull();
  });

  it("asks which transcript is right when there are two", async () => {
    const { user, find, sent } = await openEdited("STAT-L07", ({ lesson, transcripts }) => {
      transcripts.push({ id: "tother", path: "/srv/txt/office hours.txt", title: "office hours.txt", status: "COMPLETED", course_code: "STAT", created_at: "2026-11-26T11:00:00Z" });
      Object.assign(lesson("STAT", 7), { revision_required: true, transcript_ids: ["tstat07", "tother"] });
    });
    // The number is the one it always had: it is only the text that is not decided.
    expect(screen.getByRole("region", { name: "Choose the transcript" }).textContent).toMatch(/more than one transcript.+They are all kept/);
    await user.click(screen.getByRole("radio", { name: /office hours/ }));
    await user.click(screen.getByRole("button", { name: "Confirm this transcript" }));
    await waitFor(() => expect(sent("library.editLesson")).toEqual([{ edit: { action: "review-sources", id: find("STAT", 7).id, transcript: "tother" } }]));
  });

  it("confirms the recording while there is no transcript", async () => {
    const { user, find, sent } = await openEdited("STAT-L07", ({ lesson, recording }) => {
      Object.assign(lesson("STAT", 7), { revision_required: true, transcript_ids: [] });
      Object.assign(recording("rstat07aa71c2"), { transcription_status: "NOT_STARTED" });
    });
    await user.click(screen.getByRole("button", { name: "Confirm this recording" }));
    await waitFor(() => expect(sent("library.editLesson")).toEqual([{ edit: { action: "review-sources", id: find("STAT", 7).id, recording: "rstat07aa71c2" } }]));
  });

  it("keeps the question and says what to do when the engine refuses", async () => {
    const refuse = () => Promise.reject(new Error("Lezione in uso"));
    const { user } = await openLesson("STAT-L07", "generate", refuse, { fixtures: libraryWith("generate", ({ lesson }) => Object.assign(lesson("STAT", 7), { revision_required: true })) });
    await user.click(screen.getByRole("button", { name: "Confirm this transcript" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/^The files couldn't be confirmed\. Nothing was changed\./);
    expect(generate()).toBeNull();
  });

  it("leads to the lesson that had this number and is still to confirm", async () => {
    const { app, user, find } = await openEdited("STAT-L07", ({ lesson }) => {
      Object.assign(lesson("STAT", 6), { number: 9, revision_required: true, aliases: ["lesson:STAT-L07"] });
    });
    expect(generate()).toBeNull();
    expect(screen.getByText(/^Statistics · Lesson 9 was Lesson 7 before its number changed/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Open that lesson" }));
    expect(app.store.getState().ui.route).toEqual({ name: "lesson", id: find("STAT", 9).id });
  });
});

describe("what the page shows for the files a lesson has", () => {
  it("reads the transcript when no library folder is set", async () => {
    // The engine then lists no transcript, but the recording is done and its text can be read.
    const { sent } = await openEdited("STAT-L07", ({ lesson, transcripts }) => {
      transcripts.length = 0;
      lesson("STAT", 7).transcript_ids = [];
    });
    await waitFor(() => expect(sent("library.transcript")).toEqual([{ lectureId: "STAT-L07" }]));
    expect(await screen.findByRole("region", { name: "Transcript" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Transcribe now" })).toBeNull();
    expect(screen.getByRole("button", { name: "Generate notes" })).toBeTruthy();
  });

  it("opens a TXT without a lesson number in its own file, and takes the number", async () => {
    const { user, sent } = await openEdited("lesson-x", ({ lessons, lesson, transcripts }) => {
      transcripts.push({ id: "tx", path: "/srv/txt/Seminar.txt", title: "Seminar.txt", status: "COMPLETED", course_code: "STAT", created_at: "2026-11-20T09:00:00Z" });
      lessons.push({ ...lesson("STAT", 6), id: "lesson-x", aliases: [], number: null, title: "Seminar", recording_ids: [], event_ids: [], transcript_ids: ["tx"] });
    });
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(screen.getByText("MyNotes shows it here, and writes the notes, once the lesson has a number.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open full TXT" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add the number" }));
    const dialog = screen.getByRole("dialog", { name: "Edit lesson" });
    await user.type(within(dialog).getByRole("textbox", { name: "Lesson number" }), "12");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent("library.editLesson")[1]).toMatchObject({ edit: { action: "update", id: "lesson-x", patch: { number: 12 } } });
    expect(screen.getByRole("heading", { level: 1, name: "Lesson 12" })).toBeTruthy();
  });

  /** STAT-L07 with its audio away and nothing transcribed. */
  const away = (actions: string[]) => ({ lesson, recording }: LibraryEdit) => {
    lesson("STAT", 7).transcript_ids = [];
    Object.assign(recording("rstat07aa71c2"), { audio_available: false, can_transcribe: false, transcription_status: "WAITING", actions });
  };

  it("downloads audio that is only in the cloud", async () => {
    const { app, user, sent } = await openEdited("STAT-L07", away(["download"]));
    expect(screen.queryByText(/Add the recording/)).toBeNull();
    const card = screen.getByRole("region", { name: "The audio is in the cloud" });
    await user.click(within(card).getByRole("button", { name: "Download" }));
    await waitFor(() => expect(app.store.getState().ui.toasts.at(-1)?.message).toBe("Recording downloaded."));
    expect(sent("library.download")).toEqual([{ recordingId: "rstat07aa71c2" }]);
    expect(screen.queryByRole("region", { name: "The audio is in the cloud" })).toBeNull();
    expect(screen.getByRole("button", { name: "Transcribe only" })).toBeTruthy();
  });

  it("says the recording is still safe when the download fails", async () => {
    const failed = { "library.download.result": { exitCode: 2, data: { status: "FAILED", message: "Rete assente" } } };
    const fixtures = { ...libraryWith("generate", away(["download"])), ...failed };
    const { app, user } = await openLesson("STAT-L07", "generate", undefined, { fixtures });
    await user.click(screen.getByRole("button", { name: "Download" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/still in the cloud/);
    expect(app.store.getState().ui.toasts).toEqual([]);
    expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
  });

  /** STAT-L07 with its audio moved: the engine keeps the recording's name in the lesson and lists it no more. */
  const moved = (transcribed: boolean) => (library: LibraryEdit) => {
    const row = library.lesson("STAT", 7);
    row.audio_missing = true;
    if (!transcribed) row.transcript_ids = [];
    library.recordings.splice(library.recordings.findIndex((recording) => recording.id === "rstat07aa71c2"), 1);
  };
  const choosing = (path: string | null) => vi.mocked(pickFiles).mockResolvedValueOnce(path ? [path] : []);

  it("finds an audio file that was moved", async () => {
    const { app, user, sent } = await openEdited("STAT-L07", moved(false));
    const card = screen.getByRole("region", { name: "The audio file is missing" });
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    expect(screen.getByText("Or add the recording again, or its text")).toBeTruthy();
    choosing(null);
    await user.click(within(card).getByRole("button", { name: "Find the file" }));
    expect(sent("library.relink")).toEqual([]);

    const path = `${app.store.getState().library.library?.folder ?? ""}/STAT found.m4a`;
    choosing(path);
    await user.click(within(card).getByRole("button", { name: "Find the file" }));
    await waitFor(() => expect(app.store.getState().ui.toasts.at(-1)?.message).toBe("Audio found."));
    expect(sent("library.relink")).toEqual([{ recordingId: "rstat07aa71c2", path }]);
  });

  it.each([
    ["OUTSIDE_COLLECTION", /^Statistics\.m4a isn't in the recordings folder/],
    ["OTHER_AUDIO", /^Statistics\.m4a isn't the audio this lesson had/],
    ["REFUSED", /^Statistics\.m4a can't take its place.*recordings folder/],
  ])("offers a copy of a file that cannot take the place of the lost one (%s)", async (code, words) => {
    const refuse = () => {
      throw new RpcError("library.relink", RpcCode.CliError, "Scegli un altro file", { exitCode: 2, code });
    };
    const { app, user, sent } = await openEdited("STAT-L07", moved(true), { answers: { "library.relink": refuse } });
    const card = screen.getByRole("region", { name: "The audio file is missing" });
    expect(card.textContent).toMatch(/The transcript and the notes don't need it/);
    choosing("/elsewhere/Statistics.m4a");
    await user.click(within(card).getByRole("button", { name: "Find the file" }));
    expect(await within(card).findByText(words)).toBeTruthy();
    expect(sent("library.importAudio")).toEqual([]);
    await user.click(within(card).getByRole("button", { name: "Add a copy" }));
    await waitFor(() => expect(app.store.getState().ui.toasts.at(-1)?.message).toBe("Statistics.m4a is linked."));
    expect(sent("library.importAudio")).toMatchObject([{ items: [{ path: "/elsewhere/Statistics.m4a" }] }]);
  });

  it("says what the engine said when it is not about the file", async () => {
    const busy = () => {
      throw new RpcError("library.relink", RpcCode.CliError, "MyNotes sta usando la raccolta", { exitCode: 2, code: "LIBRARY_BUSY" });
    };
    const { user } = await openEdited("STAT-L07", moved(false), { answers: { "library.relink": busy } });
    choosing("/elsewhere/Statistics.m4a");
    await user.click(screen.getByRole("button", { name: "Find the file" }));
    expect(await screen.findByText("The audio couldn't be linked again. Nothing changed. Try again.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a copy" })).toBeNull();
  });
});

describe("Edit lesson", () => {
  it("previews, saves the same patch with the token and shows the new title and day", async () => {
    const { user, find, sent, menu } = await openLesson("STAT-L07");
    const { id, title } = find("STAT", 7);
    const dialog = await menu("Edit lesson");
    const name = within(dialog).getByRole<HTMLInputElement>("textbox", { name: "Title" });
    const day = within(dialog).getByLabelText<HTMLInputElement>("Date");
    expect([name.value, day.value]).toEqual([title, "2026-11-26"]);

    await user.clear(name);
    await user.type(name, "Sampling and estimators");
    await user.clear(day);
    await user.type(day, "2026-11-27");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const patch = { title: "Sampling and estimators", date: "2026-11-27T08:00:00Z", end: "2026-11-27T09:30:00Z" };
    const [preview, save, ...more] = sent("library.editLesson");
    expect(preview).toEqual({ edit: { action: "update", id, patch, preview: true } });
    expect(save).toMatchObject({ edit: { action: "update", id, patch } });
    expect(save).toHaveProperty("edit.token");
    expect(more).toEqual([]);
    expect(find("STAT", 7)).toMatchObject({ title: "Sampling and estimators", date: "2026-11-27T08:00:00Z" });
    expect(screen.getByText("Sampling and estimators")).toBeTruthy();
    expect(screen.getByText(/^Friday .*27/)).toBeTruthy();
  });

  it("asks nothing of the engine when nothing changed", async () => {
    const { user, sent, menu } = await openLesson("STAT-L07");
    await user.click(within(await menu("Edit lesson")).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent("library.editLesson")).toEqual([]);
  });

  it("shows the files it can rename and renames only the chosen ones", async () => {
    const renames = [
      { kind: "audio", path: "/srv/rec/lecture.m4a", target: "/srv/rec/STAT-L07-1.m4a" },
      { kind: "text", path: "/srv/txt/lecture.txt", target: "/srv/txt/STAT-L07-1.txt" },
    ];
    const { user, find, sent, menu } = await openLesson("STAT-L07", "generate", () => Promise.resolve({ exitCode: 0, data: { status: "OK", token: "t1", affected: [], renames } }));
    const { id } = find("STAT", 7);
    const dialog = await menu("Edit lesson");
    const name = within(dialog).getByRole("textbox", { name: "Title" });
    await user.clear(name);
    await user.type(name, "Estimators");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    const transcript = await within(dialog).findByRole("switch", { name: /STAT-L07-1\.txt/ });
    expect(within(dialog).getByRole("switch", { name: /STAT-L07-1\.m4a/ }).getAttribute("aria-checked")).toBe("false");
    expect(sent("library.editLesson")).toHaveLength(1);
    await user.click(transcript);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent("library.editLesson")[1]).toEqual({ edit: { action: "update", id, patch: { title: "Estimators" }, token: "t1", rename_paths: ["/srv/txt/lecture.txt"] } });
  });

  it("saves a new day at once, even when the engine proposes renames", async () => {
    const renames = [{ kind: "audio", path: "/srv/rec/lecture.m4a", target: "/srv/rec/STAT-L07-1.m4a" }];
    const { user, sent, menu } = await openLesson("STAT-L07", "generate", () => Promise.resolve({ exitCode: 0, data: { status: "OK", token: "t1", affected: [], renames } }));
    const dialog = await menu("Edit lesson");
    const day = within(dialog).getByLabelText("Date");
    await user.clear(day);
    await user.type(day, "2026-11-27");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent("library.editLesson")).toHaveLength(2);
    expect(sent("library.editLesson")[1]).not.toHaveProperty("edit.rename_paths");
  });

  /** Opens Edit lesson, types the number and saves. */
  const renumber = async ({ user, menu }: Awaited<ReturnType<typeof openLesson>>, number: string) => {
    const dialog = await menu("Edit lesson");
    const field = within(dialog).getByRole<HTMLInputElement>("textbox", { name: "Lesson number" });
    await user.clear(field);
    await user.type(field, number);
    return { dialog, field, save: () => user.click(within(dialog).getByRole("button", { name: "Save" })) };
  };

  it("corrects a number given before, and follows the lesson to its new page", async () => {
    const page = await openLesson("STAT-L07");
    act(() => page.app.actions.ui.navigate({ name: "lesson", id: "STAT-L07" }));
    const { id } = page.find("STAT", 7);
    const { field, save } = await renumber(page, "12");
    expect(field.value).toBe("12");
    await save();
    await waitFor(() => expect(page.app.store.getState().ui.route).toEqual({ name: "lesson", id: "STAT-L12" }));
    expect(page.sent("library.editLesson")[0]).toEqual({ edit: { action: "update", id, patch: { number: 12 }, preview: true } });
    expect(page.find("STAT", 12).id).toBe(id);
  });

  it("moves a lesson to another course", async () => {
    const page = await openLesson("STAT-L07");
    const { id } = page.find("STAT", 7);
    const { dialog, save } = await renumber(page, "42");
    await page.user.selectOptions(within(dialog).getByRole("combobox", { name: "Course" }), "MICRO");
    await save();
    await waitFor(() => expect(page.find("MICRO", 42).id).toBe(id));
  });

  it("names the lesson that has the number, and swaps the two only when told to", async () => {
    const page = await openLesson("STAT-L07");
    const [seven, six] = [page.find("STAT", 7).id, page.find("STAT", 6).id];
    const { dialog, save } = await renumber(page, "6");
    await save();
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(/^This course already has a Lesson 6.*Nothing was changed/);
    expect(page.find("STAT", 7).id).toBe(seven);
    await page.user.click(within(dialog).getByRole("button", { name: "Swap the numbers" }));
    await waitFor(() => expect([page.find("STAT", 6).id, page.find("STAT", 7).id]).toEqual([seven, six]));
  });

  it("says that notes in the Word keep the old number, and never swaps them", async () => {
    const page = await openEdited("STAT-L07", ({ lesson }) => Object.assign(lesson("STAT", 7), { in_course_word: true, notes_updated_at: "2026-11-26T09:30:00Z", course_word: "/srv/Stat.docx" }));
    const { dialog, save } = await renumber(page, "6");
    expect(within(dialog).getByText(/^The notes already in your Word stay under Lesson 7\./)).toBeTruthy();
    await save();
    expect(await within(dialog).findByRole("alert")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Swap the numbers" })).toBeNull();
  });

  it("sends nothing the student did not touch, even if it changed under the form", async () => {
    const { app, user, sent, menu } = await openLesson("STAT-L07");
    const dialog = await menu("Edit lesson");
    act(() => {
      const library = structuredClone(app.store.getState().library.library);
      const row = library?.lessons?.find((lesson) => lesson.course === "STAT" && lesson.number === 7);
      if (!library || !row) throw new Error("fixture changed");
      row.title = "Renamed elsewhere";
      app.actions.library.apply(library);
    });
    const day = within(dialog).getByLabelText("Date");
    await user.clear(day);
    await user.type(day, "2026-11-27");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent("library.editLesson")).not.toEqual([]));
    expect(sent("library.editLesson")[0]).toMatchObject({ edit: { patch: { date: "2026-11-27T08:00:00Z", end: "2026-11-27T09:30:00Z" } } });
    expect(sent("library.editLesson")[0]).not.toHaveProperty("edit.patch.title");
  });

  it("says why Save waits", async () => {
    const { user, menu } = await openLesson("STAT-L07");
    const dialog = await menu("Edit lesson");
    const save = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Save" });
    await user.clear(within(dialog).getByRole("textbox", { name: "Title" }));
    await user.clear(within(dialog).getByRole("textbox", { name: "Lesson number" }));
    expect(save.disabled).toBe(true);
    expect(within(dialog).getByText("Still needed to save: the title, the number.")).toBeTruthy();
    await user.type(within(dialog).getByRole("textbox", { name: "Title" }), "Sampling");
    await user.type(within(dialog).getByRole("textbox", { name: "Lesson number" }), "0");
    expect(within(dialog).queryByText(/^Still needed/)).toBeNull();
    expect(within(dialog).getByText("Use a whole number from 1 to 999.")).toBeTruthy();
    await user.type(within(dialog).getByRole("textbox", { name: "Lesson number" }), "{Backspace}8");
    expect(save.disabled).toBe(false);
  });

  it("keeps the dialog and what was typed when the engine refuses", async () => {
    const { user, menu } = await openLesson("STAT-L07", "generate", () => Promise.reject(new Error("Lezione in uso")));
    const dialog = await menu("Edit lesson");
    const name = within(dialog).getByRole<HTMLInputElement>("textbox", { name: "Title" });
    await user.type(name, " II");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(/couldn't be saved/);
    expect(name.value).toMatch(/ II$/);
  });
});

describe("Remove and menu", () => {
  it("hides the registry row", async () => {
    const { user, find, sent, menu } = await openLesson("STAT-L07");
    const { id } = find("STAT", 7);
    const dialog = await menu("Remove lesson");
    await user.click(within(dialog).getByRole("button", { name: "Remove lesson" }));
    await waitFor(() => expect(sent("library.editLesson")).toEqual([{ edit: { action: "hide", id } }]));
    await waitFor(() => expect(find("STAT", 7).hidden).toBe(true));
  });

  it("offers no way back while the engine works, and leaves alone a student who moved on", async () => {
    const { answered, answer } = pending();
    const { app, user, find, menu } = await openLesson("STAT-L07", "generate", undefined, { answers: { "library.editLesson": () => answered } });
    const dialog = await menu("Remove lesson");
    await user.click(within(dialog).getByRole("button", { name: "Remove lesson" }));
    expect(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Cancel" }).disabled).toBe(true);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("alertdialog")).toBeTruthy();

    const elsewhere = { name: "course", code: "CORPFIN", tab: "profile" } as const;
    act(() => app.actions.ui.navigate(elsewhere));
    answer();
    await waitFor(() => expect(find("STAT", 7).hidden).toBe(true));
    await waitFor(() => expect(app.store.getState().ui.toasts.at(-1)?.message).toBe("Lesson removed. It's in Library, under Hidden."));
    expect(app.store.getState().ui.route).toEqual(elsewhere);
  });

  it("goes back to the course from the lesson removed", async () => {
    const { app, user, menu } = await openLesson("STAT-L07");
    act(() => app.actions.ui.navigate({ name: "lesson", id: "STAT-L07" }));
    await user.click(within(await menu("Remove lesson")).getByRole("button", { name: "Remove lesson" }));
    await waitFor(() => expect(app.store.getState().ui.route).toEqual({ name: "course", code: "STAT", tab: "lessons" }));
  });

  it("undoes the removal from the notice", async () => {
    const { app, user, find, sent, menu } = await openLesson("STAT-L07");
    const { id } = find("STAT", 7);
    await user.click(within(await menu("Remove lesson")).getByRole("button", { name: "Remove lesson" }));
    await waitFor(() => expect(app.store.getState().ui.toasts.at(-1)?.action?.label).toBe("Undo"));
    act(() => app.store.getState().ui.toasts.at(-1)?.action?.run());
    await waitFor(() => expect(find("STAT", 7).hidden).toBe(false));
    expect(sent("library.editLesson").at(-1)).toEqual({ edit: { action: "restore", id } });
    await waitFor(() => expect(app.store.getState().ui.toasts.at(-1)?.message).toBe("Lesson restored."));
  });

  it("offers only what works: no TXT, and no edit for a lesson only the calendar knows", async () => {
    const { user } = await openLesson("STAT-L08", "default");
    await user.click(screen.getByRole("button", { name: "Lesson actions" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Add audio or transcript"]);
  });
});

describe("a removed lesson", () => {
  /** Opens STAT-L07 after it was removed, by its own registry id. */
  async function openRemoved() {
    const page = await openLesson(registryIdOf("STAT", 7));
    const { id } = page.find("STAT", 7);
    const edit = async (change: Parameters<typeof page.rpc.call<"library.editLesson">>[1]) => {
      await page.rpc.call("library.editLesson", change);
      await act(() => page.app.actions.library.refresh());
    };
    await edit({ edit: { action: "hide", id } });
    return { ...page, id, edit };
  }

  it("says so and offers to restore it, not changes the engine refuses", async () => {
    const { user, find } = await openRemoved();
    expect(screen.getByText("You removed this lesson.")).toBeTruthy();
    for (const name of ["Lesson actions", "Generate notes"]) expect(screen.queryByRole("button", { name })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Restore lesson" }));
    await waitFor(() => expect(screen.queryByText("You removed this lesson.")).toBeNull());
    expect(find("STAT", 7).hidden).toBe(false);
    expect(screen.getByRole("button", { name: "Lesson actions" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Generate notes" })).toBeTruthy();
  });

  it("says what to do when another lesson took its number, and leads there", async () => {
    const { app, rpc, user, find, id, edit } = await openRemoved();
    const other = find("STAT", 6).id;
    const { data } = await rpc.call("library.editLesson", { edit: { action: "update", id: other, patch: { number: 7 }, preview: true } });
    await edit({ edit: { action: "update", id: other, patch: { number: 7 }, token: data.token } });

    await user.click(screen.getByRole("button", { name: "Restore lesson" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Another lesson of this course is number 7 now, so nothing was restored\. Remove that one first/);
    expect(app.store.getState().library.library?.lessons?.find((lesson) => lesson.id === id)?.hidden).toBe(true);
    await user.click(screen.getByRole("button", { name: "Open that lesson" }));
    expect(app.store.getState().ui.route).toEqual({ name: "lesson", id: other });
  });

  it("keeps the offer when the engine refuses for another reason", async () => {
    const { rpc, user } = await openRemoved();
    vi.spyOn(rpc, "call").mockRejectedValueOnce(new Error("Completa l’eliminazione dei file"));
    await user.click(screen.getByRole("button", { name: "Restore lesson" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't be restored\. Its recordings and transcripts are safe/);
    expect(screen.getByRole("button", { name: "Restore lesson" })).toBeTruthy();
  });
});

describe("a lesson that is only recorded", () => {
  const registryIdOf7 = (lessons: LibraryLesson[]) => lessons.find((row) => row.recording_ids.includes("rstat07aa71c2"))?.id ?? "";
  const T = Date.parse(NOW);
  const job = (id: string, method: string, stage: string | null, more: Record<string, unknown> = {}) => ({ "job.list@to-transcribe": { jobs: [{ id, method, params: { lectureId: "STAT-L07" }, state: "RUNNING", startedAt: T / 1000 - 492, ...(stage ? { lastProgress: { stage } } : {}), ...more }] } });
  const openRecorded = (options: MockAppOptions = {}) => openLesson("STAT-L07", "to-transcribe", undefined, options);
  const states = () => within(screen.getByRole("list", { name: "Lesson status" })).getAllByRole("listitem").map((item) => item.textContent);

  it("goes from its audio to the Word in one job, after the sheet has said what is sent and what it costs", async () => {
    const { user, sent } = await openRecorded();
    await user.click(screen.getByRole("button", { name: "Transcribe and create the notes" }));
    const sheet = within(await screen.findByRole("dialog", { name: /Lesson 7/ }));
    expect(await sheet.findByText("MyNotes makes it from the audio, on this computer")).toBeTruthy();
    expect(sheet.getByText(/^The audio is transcribed first, and stays on this computer\. Sends the transcript and selected slides to .*It uses one request of your subscription\.$/)).toBeTruthy();
    expect(sheet.queryByRole("heading", { name: "To complete" })).toBeNull();
    await user.click(sheet.getByRole("radio", { name: /Thorough/ }));
    await user.click(sheet.getByRole("button", { name: /More options/ }));
    await user.click(sheet.getByRole("switch", { name: /Focus on the lecturer/ }));
    await user.type(sheet.getByRole("textbox", { name: /Other lessons for context/ }), "5, 6");
    expect(sent("lesson.process")).toEqual([]);
    await user.click(sheet.getByRole("button", { name: "Transcribe and create the notes" }));
    await waitFor(() => expect(sent("lesson.process")).toEqual([{ lectureId: "STAT-L07", quality: "approfondito", speakerFocus: "professor", contextLessons: "5,6" }]));
    expect(sent("notes.run")).toEqual([]);
    expect(await sheet.findByText("Transcribing the audio")).toBeTruthy();
  });

  it.each([
    ["one that only transcribes", "transcription.run", /You can create the notes when the transcript is ready/],
    ["one that writes the notes too", "lesson.process", /The notes start by themselves/],
  ])("shows the live job: %s", async (_name, method, next) => {
    await openRecorded({ fixtures: job("j1", method, "TRANSCRIBING") });
    expect(screen.getByRole("status").textContent).toBe("The model is transcribing the audio on this computer");
    expect(screen.getByText("for 8 min 12 s")).toBeTruthy();
    expect(screen.getByText(next)).toBeTruthy();
    expect(states()).toEqual(["Recorded", "Transcribing", "No notes yet"]);
    expect(screen.queryByRole("button", { name: /^Transcribe/ })).toBeNull();
  });

  it("asks nothing of a student who stopped it, and says so when it stopped by itself", async () => {
    const ended = (state: string) => ({ state, startedAt: T / 1000 - 492, finishedAt: T / 1000 - 60, exitCode: null, error: { code: -32001, message: "Il lavoro è stato interrotto.", data: { code: "JOB_INTERRUPTED" } } });
    await openRecorded({ fixtures: job("j1", "lesson.process", "TRANSCRIBING", ended("CANCELLED")) });
    expect(states()).toEqual(["Recorded", "Not transcribed", "No notes yet"]);
    expect(screen.getByRole("button", { name: "Transcribe and create the notes" })).toBeTruthy();
    cleanup();
    await openRecorded({ fixtures: job("j1", "lesson.process", "TRANSCRIBING", ended("INTERRUPTED")) });
    expect(states()).toContain("Needs a transcript");
    expect(screen.getByRole("button", { name: "Transcribe and create the notes" })).toBeTruthy();
  });

  it("does not offer the notes where the engine would not write them", async () => {
    const edits: Array<(library: LibraryEdit) => void> = [
      ({ lesson }) => Object.assign(lesson("STAT", 7), { number: null }),
      ({ lesson }) => Object.assign(lesson("STAT", 7), { in_course_word: true, notes_updated_at: "2026-11-26T09:30:12Z", course_word: "/srv/Words/Statistics.docx" }),
      ({ recording }) => Object.assign(recording("rstat07aa71c2"), { transcription_status: "FAILED", warnings: [{ code: "TRANSCRIPTION_FAILED", cause: "NO_SPEECH", message: "…" }] }),
    ];
    for (const edit of edits) {
      await openLesson(registryIdOf7, "to-transcribe", undefined, { fixtures: libraryWith("to-transcribe", edit) });
      expect(screen.queryByRole("button", { name: "Transcribe and create the notes" })).toBeNull();
      expect(screen.getByRole("button", { name: /^Transcribe (now|again)$/ })).toBeTruthy();
      cleanup();
    }
  });

  it("offers both again after a transcription that was interrupted", async () => {
    const interrupted = libraryWith("to-transcribe", ({ recording }) => Object.assign(recording("rstat07aa71c2"), { transcription_status: "INTERRUPTED" }));
    await openRecorded({ fixtures: interrupted });
    const card = within(screen.getByRole("region", { name: "The transcript has to be made again" }));
    expect(card.getAllByRole("button").map((button) => button.textContent)).toEqual(["Transcribe again", "Transcribe and create the notes"]);
  });

  it("says why it waits in the queue, and where a queue in pause goes on", async () => {
    const queue = (change: Record<string, unknown>, status = "QUEUED") => ({ "queue.status@to-transcribe": { data: { parallel: 1, paused: false, jobs: [{ id: "q7", recording_id: "rstat07aa71c2", title: "STAT-L07", status, queue_position: 1 }], ...change } } });
    await openRecorded({ fixtures: queue({}) });
    expect(screen.getByText("It's next in line.")).toBeTruthy();
    cleanup();
    await openRecorded({ fixtures: queue({}, "WAITING") });
    expect(screen.getByText("The audio isn't ready yet. It may still be saving.")).toBeTruthy();
    cleanup();
    const { app, user } = await openRecorded({ fixtures: queue({ paused: true }) });
    await user.click(screen.getByRole("button", { name: "Open Activity" }));
    expect(app.store.getState().ui.route.name).toBe("activity");
  });

  it("while it is being recorded asks for no file, and before it takes place says so", async () => {
    await openLesson("STAT-L07", "recording");
    expect(screen.getByRole("region", { name: "Recording now" }).textContent).toMatch(/When it ends, you can transcribe it/);
    expect(screen.queryByText(/Add the recording/)).toBeNull();
    cleanup();
    await openLesson("STAT-L08", "generate");
    expect(screen.getByText("This lesson hasn't taken place yet")).toBeTruthy();
  });

  it("tells a student who has left the page that the transcript is ready", async () => {
    // Long enough to leave before it ends, also on a busy computer.
    const { app, user } = await openRecorded({ simulate: true, stageMs: 200 });
    await user.click(screen.getByRole("button", { name: "Transcribe only" }));
    await waitFor(() => expect(app.store.getState().ui.toasts).toHaveLength(1));
    cleanup();
    await waitFor(() => expect(app.store.getState().ui.toasts.at(-1)?.message).toBe("Lesson 7: the transcript is ready. You can create the notes now."));
    act(() => app.store.getState().ui.toasts.at(-1)?.action?.run());
    expect(app.store.getState().ui.route).toMatchObject({ name: "lesson", id: "STAT-L07" });
  });

  it("puts the Word first once the notes are in it, and says when", async () => {
    await openLesson("STAT-L07", "generate", undefined, { fixtures: { ...libraryWith("generate", ({ lesson }) => Object.assign(lesson("STAT", 7), { in_course_word: true, notes_updated_at: "2026-11-26T09:30:12Z", course_word: "/srv/Words/Statistics.docx" })), "job.list": { jobs: [] } } });
    const notes = within(screen.getByRole("region", { name: "Notes" }));
    expect(notes.getByText("Added to the course Word 12 min. ago.")).toBeTruthy();
    expect(notes.getAllByRole("button")[0]?.textContent).toBe("Open in Word");
  });

  it("says how many things there are to check in this lesson, and where they are", async () => {
    const data = { status: "COMPLETED_WITH_WARNINGS", requested_lectures: ["STAT-L06", "STAT-L07"], lectures: ["STAT-L06", "STAT-L07"], warnings: [["part_left_out", 7], ["part_corrected", 7], ["part_left_out", 6]].map(([code, number]) => ({ code, lecture_id: `STAT-L0${number}`, reason: `${code} ${number}` })) };
    const jobs = [{ id: "j1", method: "notes.run", params: { course: "STAT", lessons: "6,7" }, state: "COMPLETED", startedAt: T / 1000 - 900, finishedAt: T / 1000 - 700, exitCode: 0, result: { exitCode: 0, data } }];
    const { user } = await openLesson("STAT-L07", "generate", undefined, { fixtures: { ...libraryWith("generate", ({ lesson }) => Object.assign(lesson("STAT", 7), { in_course_word: true, notes_updated_at: "2026-11-26T09:30:12Z", course_word: "/srv/Words/Statistics.docx" })), "job.list": { jobs } } });
    expect(screen.getByText("Added to the course Word 12 min. ago. There are 2 things to check.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "See what to check" }));
    const sheet = within(await screen.findByRole("dialog", { name: /Lessons 6 and 7/ }));
    // Asked for by name: no other click before reading them.
    expect(sheet.getByText(/^Lesson 7: You corrected a text/)).toBeTruthy();
    expect(sheet.getByRole("button", { name: "Open in Word" })).toBeTruthy();
  });

  it("shows who is writing, next to the transcript", async () => {
    await openLesson("STAT-L07", "generate", undefined, { fixtures: { "job.list": { jobs: [{ id: "j1", method: "notes.run", params: { course: "STAT", lessons: "7" }, state: "RUNNING", startedAt: T / 1000 - 492, lastProgress: { stage: "GENERATING" } }] } } });
    const notes = within(screen.getByRole("region", { name: "Notes" }));
    expect(notes.getByRole("status").textContent).toMatch(/is writing the notes$/);
    expect(notes.getByRole("button", { name: "Show progress" })).toBeTruthy();
  });
});

describe("notes the course Word already has", () => {
  const inWord = { in_course_word: true, notes_updated_at: "2026-11-26T09:30:12Z", course_word: "/srv/Words/Statistics.docx" };
  const notesCard = () => within(screen.getByRole("region", { name: "Notes" }));

  it("open from where the engine says they are, written here or not", async () => {
    const { app, user } = await openEdited("STAT-L07", ({ lesson }) => Object.assign(lesson("STAT", 7), inWord));
    expect(screen.queryByRole("button", { name: "Generate notes" })).toBeNull();
    await user.click(notesCard().getByRole("button", { name: "Open in Word" }));
    await waitFor(() => expect(app.store.getState().ui.toasts.map((toast) => toast.message)).toEqual([expect.stringContaining("Statistics.docx")]));
  });

  it("are only looked for while the file is away: writing them again is never offered", async () => {
    await openEdited("STAT-L07", ({ lesson }) => Object.assign(lesson("STAT", 7), { ...inWord, course_word: null }));
    expect(notesCard().getByText(/Your notes are in it: put the file back/)).toBeTruthy();
    expect(notesCard().queryAllByRole("button")).toEqual([]);
  });
});

describe("what a run that ended leaves on the page", () => {
  const ended = (data: Record<string, unknown>, lessons = "7") => ({
    "job.list": { jobs: [{ id: "j1", method: "notes.run", params: { course: "STAT", lessons }, state: "FAILED", startedAt: Date.parse("2026-11-26T09:20:00Z") / 1000, finishedAt: Date.parse("2026-11-26T09:25:00Z") / 1000, exitCode: 3, result: { exitCode: 3, data } }] },
  });
  const openAfter = (data: Record<string, unknown>, edit: (library: LibraryEdit) => void = () => {}, lessons?: string) =>
    openLesson("STAT-L07", "generate", undefined, { fixtures: { ...libraryWith("generate", edit), ...ended(data, lessons) } });
  const states = () => within(screen.getByRole("list", { name: "Lesson status" })).getAllByRole("listitem").map((item) => item.textContent);
  const inWord = { in_course_word: true, notes_updated_at: "2026-11-26T09:10:12Z", course_word: "/srv/Words/Statistics.docx" };
  const missing = { status: "NEEDS_TRANSCRIPT", lessons_needing_preparation: [{ lecture_id: "STAT-L07", code: "MISSING_TRANSCRIPT", reason: "…" }] };

  it("is one state with the thing to do: a transcript that came since can be written", async () => {
    await openAfter(missing);
    expect(states()).toContain("Transcribed");
    expect(document.body.textContent).not.toMatch(/needs? a transcript|Transcript missing|Unknown/i);
    expect(screen.getByRole("button", { name: "Generate notes" })).toBeTruthy();
  });

  it.each([
    ["a missing transcript", missing],
    ["a failure", { status: "FAILED", error: "…" }],
    ["a status this app has never seen", { status: "SOMETHING_NEW" }],
  ])("keeps saying that the notes are in the Word after %s", async (_name, data) => {
    const { user } = await openAfter(data, ({ lesson }) => Object.assign(lesson("STAT", 7), inWord));
    expect(states()).toContain("Notes ready");
    expect(document.body.textContent).not.toMatch(/Unknown/i);
    expect(screen.getByRole("button", { name: "Open in Word" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Write from scratch…" }));
    expect(await screen.findByRole("dialog", { name: /Lesson 7/ })).toBeTruthy();
  });

  it("never calls ready the notes that stop before the end, and says it of that lesson alone", async () => {
    const half = (lecture: string, change = {}) => ({ status: "COMPLETED_WITH_WARNINGS", requested_lectures: ["STAT-L06", "STAT-L07"], lectures: ["STAT-L06", "STAT-L07"], incomplete: [{ lecture_id: lecture, code: "lesson_incomplete", reason: "…", ...change }] });
    const written = ({ lesson }: LibraryEdit) => Object.assign(lesson("STAT", 7), inWord);
    await openAfter(half("STAT-L07"), written, "6,7");
    expect(states()).toContain("Notes incomplete");
    expect(screen.getByText("The notes of Lesson 7 are incomplete: the model stopped before the end.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open in Word" })).toBeTruthy();
    cleanup();
    await openAfter(half("STAT-L06"), written, "6,7");
    expect(states()).toContain("Notes ready");
    cleanup();
    // The Word kept the fuller notes of before: those are ready.
    await openAfter(half("STAT-L07", { kept: true }), written, "6,7");
    expect(states()).toContain("Notes ready");
  });

  it("does not offer to pay again for notes that an undo took back to the earlier version", async () => {
    const done = { status: "COMPLETED", batch_id: "b7", publication: { status: "PUBLISHED", lectures: ["STAT-L07"] } };
    const { user } = await openAfter(done, ({ lesson }) => Object.assign(lesson("STAT", 7), { ...inWord, notes_updated_at: "2026-11-20T09:00:00Z" }));
    expect(screen.getByText(/^The course Word has the earlier version: the last update was undone\. The notes are saved\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open in Word" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Write from scratch…" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Put back in the Word" }));
    expect(await screen.findByText("The last update was undone: Lesson 7 is back to the earlier version in the course Word.")).toBeTruthy();
  });

  it("gives back the notes the student did not want, also when the run that wrote them is forgotten", async () => {
    const { app, user } = await openAfter({ status: "PAUSED_QUOTA" }, ({ lesson }) => Object.assign(lesson("STAT", 7), { notes_declined: true }), "5");
    const call = vi.spyOn(app.rpc, "call");
    expect(states()).toContain("Not in the Word");
    expect(screen.getByText("The notes are ready, but you didn't add them to the Word.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Read them again" }));
    const sheet = within(await screen.findByRole("dialog", { name: /Lesson 7/ }));
    await user.click(sheet.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Write them again…" }));
    expect(await screen.findByText(/^The notes of Lesson 7 are ready, but not in the Word\./)).toBeTruthy();
    await user.type(screen.getByRole("textbox", { name: /instructions/i }), "More examples");
    await user.click(await screen.findByRole("button", { name: "Write from scratch…" }));
    expect(call.mock.calls.some(([method]) => method === "notes.run")).toBe(false);
    await user.click(await screen.findByRole("button", { name: "Write from scratch" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("notes.run", { course: "STAT", lessons: "7", quality: "standard", instructions: "More examples", regenerate: true }));
  });

  it("says that the notes are older than the files, and offers to update them", async () => {
    const old = { ...inWord, notes_outdated: { reason: "…", files: [{ name: "Lecture 7.pdf", change: "changed" }] } };
    const done = { status: "COMPLETED", requested_lectures: ["STAT-L07"], lectures: ["STAT-L07"] };
    const { user } = await openAfter(done, ({ lesson }) => Object.assign(lesson("STAT", 7), old));
    expect(states()).toContain("To update");
    expect(screen.getByText("The notes in the Word were written before the files of this lesson changed (Lecture 7.pdf).")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Update the notes…" }));
    expect(await screen.findByRole("dialog", { name: /Lesson 7/ })).toBeTruthy();
  });

  it("does not call outdated what nobody has compared yet", async () => {
    await openAfter({ status: "COMPLETED" }, ({ lesson }) => Object.assign(lesson("STAT", 7), { ...inWord, notes_to_check: true }));
    expect(states()).toContain("Notes ready");
    expect(screen.getByText(/^A file of this lesson changed\./)).toBeTruthy();
  });

  it("offers the notes of a lesson the answer never got to", async () => {
    await openAfter({ status: "COMPLETED_WITH_WARNINGS", requested_lectures: ["STAT-L06", "STAT-L07"], lectures: ["STAT-L06", "STAT-L07"], unwritten: { "STAT-L07": "…" }, warnings: [{ code: "lesson_not_written", lecture_id: "STAT-L07", reason: "…" }] }, () => {}, "6,7");
    expect(screen.getByRole("button", { name: "Generate notes" })).toBeTruthy();
  });
});

describe("a lesson written from a text file", () => {
  const open = (change: Partial<LibraryLesson> = {}) => openEdited("STAT-L12", ({ lessons }) => lessons.push(writtenFromText("STAT", 12, change)));

  it("has its notes, and misses nothing", async () => {
    const { app, user } = await open();
    expect(within(screen.getByRole("list", { name: "Lesson status" })).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Notes ready"]);
    expect(screen.getByText("The notes of this lesson are in the course Word.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Missed|Scheduled|No recording|Not transcribed|Add its recording/);
    expect(screen.queryByRole("button", { name: /Generate/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open in Word" }));
    await waitFor(() => expect(app.store.getState().ui.toasts.map((toast) => toast.message)).toEqual([expect.stringContaining("STAT.docx")]));
  });

  it("can still be given its recording", async () => {
    const { user } = await open();
    await user.click(screen.getByRole("button", { name: "Lesson actions" }));
    expect(screen.getByRole("menuitem", { name: "Add audio or transcript" })).toBeTruthy();
  });
});

describe("audio added to a lesson that has a text", () => {
  const states = () => within(screen.getByRole("list", { name: "Lesson status" })).getAllByRole("listitem").map((item) => item.textContent);
  const notices = () => screen.queryAllByRole("status").map((status) => status.textContent).filter((words) => /notes don't use|among the transcriptions/.test(words ?? ""));

  it("says that the notes of a TXT do not use it, and has it transcribed", async () => {
    const { user, sent } = await openEdited("STAT-L07", audioOverText());
    expect(states()).toContain("Notes ready");
    expect(notices()).toEqual([expect.stringMatching(/^The notes don't use “Lecture\.m4a”: it isn't transcribed yet\. Transcribe it, then choose which text to use or join them\./)]);
    await user.click(screen.getByRole("button", { name: "Transcribe" }));
    await waitFor(() => expect(sent("queue.enqueue")).toEqual([{ readyRecordings: ["rnew07"] }]));
  });

  it("says it of the second half of a lecture, added after the notes of the first", async () => {
    const { user, sent } = await openEdited("STAT-L07", laterParts({ id: "Seconda parte" }), { lang: "it" });
    expect(screen.getByText(/^Gli appunti non usano «Seconda parte\.m4a»: non è ancora trascritto\./)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Trascrivi" }));
    // Not the first half, which was heard.
    await waitFor(() => expect(sent("queue.enqueue")).toEqual([{ readyRecordings: ["Seconda parte"] }]));
  });

  it("names them all when there are several, and transcribes them together", async () => {
    const { user, sent } = await openEdited("STAT-L07", laterParts({ id: "part 2" }, { id: "part 3" }));
    expect(notices()).toEqual([expect.stringContaining("The notes don't use “part 2.m4a” and “part 3.m4a”: they aren't transcribed yet.")]);
    await user.click(screen.getByRole("button", { name: "Transcribe" }));
    await waitFor(() => expect(sent("queue.enqueue")).toEqual([{ readyRecordings: ["part 2", "part 3"] }]));
  });

  it.each([
    ["queued", { transcription_status: "QUEUED", can_transcribe: false }, /^“later\.m4a” is among the transcriptions in Activity\. When it is ready, choose in the lesson which text the notes use/],
    ["running", { transcription_status: "RUNNING", can_transcribe: false }, /^“later\.m4a” is among the transcriptions in Activity\./],
    ["failed", { transcription_status: "FAILED", can_transcribe: true }, /^The notes don't use “later\.m4a”: the transcription didn't work\. Activity says why\./],
  ])("sends to Activity for one that is %s, without transcribing it again", async (_name, change, words) => {
    const { app, user } = await openEdited("STAT-L07", laterParts({ id: "later", ...change }));
    expect(notices()).toEqual([expect.stringMatching(words)]);
    expect(screen.queryByRole("button", { name: "Transcribe" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Activity" }));
    expect(app.store.getState().ui.route.name).toBe("activity");
  });

  it("knows from the queue that it was just asked for, before the library does", async () => {
    const jobs = [{ id: "q9", recording_id: "later", title: "later", status: "QUEUED", created_at: NOW, source_present: true, actions: ["remove"], queue_position: 1 }];
    const queue = { exitCode: 0, data: { status: "OK", parallel: 1, paused: false, ui_open: true, jobs } };
    await openEdited("STAT-L07", laterParts({ id: "later" }), { fixtures: { "queue.status": queue, "queue.status@generate": queue } });
    expect(notices()).toEqual([expect.stringContaining("among the transcriptions in Activity")]);
  });

  it("offers to download one that is only in the cloud", async () => {
    await openEdited("STAT-L07", laterParts({ id: "later", audio_available: false, can_transcribe: false, actions: ["download"] }));
    expect(within(screen.getByRole("region", { name: "The audio is in the cloud" })).getByText(/later\.m4a/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Transcribe" })).toBeNull();
  });

  it.each([
    ["one that the student left out", laterParts({ id: "later", source_excluded: true, can_transcribe: false })],
    ["one put aside by choosing another", (library: LibraryEdit) => {
      laterParts({ id: "later", can_transcribe: false })(library);
      library.recording("rstat07aa71c2").source_selected = true;
    }],
    ["one whose text the lesson has", (library: LibraryEdit) => {
      audioOverText()(library);
      for (const text of library.transcripts) if (text.id === "ttxt07") text.recording_id = "rnew07";
    }],
    ["a lesson that was removed", (library: LibraryEdit) => {
      laterParts({ id: "later" })(library);
      library.lesson("STAT", 7).hidden = true;
    }],
    ["a lesson marked as cancelled", (library: LibraryEdit) => {
      laterParts({ id: "later" })(library);
      library.lesson("STAT", 7).cancelled = true;
    }],
  ])("says nothing of %s", async (_name, edit) => {
    await openEdited(registryIdOf("STAT", 7), edit);
    expect(notices()).toEqual([]);
    expect(screen.queryByRole("button", { name: "Transcribe" })).toBeNull();
  });
});

describe("notes whose text is another lesson's now", () => {
  it("gives the reason and the way to add the right one, not that none is needed", async () => {
    await openEdited("STAT-L07", textMoved, { lang: "it" });
    expect(screen.getAllByText(/^Gli appunti nel Word sono scritti da un testo che ora è della lezione 2 di MICRO\. Aggiungi la trascrizione giusta/)).toHaveLength(1);
    expect(document.body.textContent).not.toContain("non servono");
    expect(screen.getByText("Aggiungi la registrazione o la trascrizione")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Apri in Word" })).toBeTruthy();
  });

  it("says it in English too, where the engine has only Italian", async () => {
    await openEdited("STAT-L07", textMoved);
    expect(screen.getByText("The notes in the Word were written from a text that now belongs to another lesson. Add the right transcript, then ask for them again.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/none is needed|before the files of this lesson changed/);
  });
});

it("shows the recording under the name its file had", async () => {
  await openEdited("STAT-L07", ({ recording }) => Object.assign(recording("rstat07aa71c2"), { path: "/srv/processate/Lesson seven--13ae1298c1e4.m4a", original_name: "Lesson seven.m4a" }));
  expect(screen.getByText("Lesson seven.m4a")).toBeTruthy();
  expect(document.body.textContent).not.toContain("13ae1298c1e4");
});

it("opens the Word of a lesson written from a TXT before the library lists it", async () => {
  const data = { status: "COMPLETED", notes: { status: "COMPLETED", publication: { status: "PUBLISHED", output: "/srv/Words/Marketing.docx" } } };
  const job = { id: "j1", method: "lesson.process", params: { lectureId: "MKT-L01" }, state: "COMPLETED", startedAt: 1, finishedAt: 2, exitCode: 0, result: { exitCode: 0, data } };
  const { app, user } = await openLesson("MKT-L01", "generate", undefined, { fixtures: { "job.list": { jobs: [job] } } });
  expect(screen.getByText("The notes of this lesson are in the course Word.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Open in Word" }));
  await waitFor(() => expect(app.store.getState().ui.toasts.map((toast) => toast.message)).toEqual([expect.stringContaining("Marketing.docx")]));
});

describe("audio that has no transcript", () => {
  const withAudio = (change: Partial<LibraryRecording>) =>
    openEdited("STAT-L07", ({ lesson, recording }) => {
      Object.assign(lesson("STAT", 7), { transcript_ids: [] });
      Object.assign(recording("rstat07aa71c2"), { transcription_status: "NOT_STARTED", can_transcribe: true, audio_available: true }, change);
    });

  it("says why a cancelled lesson goes no further, and takes it back", async () => {
    const { user, sent } = await openEdited("STAT-L07", ({ lesson, recording }) => {
      Object.assign(lesson("STAT", 7), { transcript_ids: [], cancelled: true });
      Object.assign(recording("rstat07aa71c2"), { transcription_status: "NOT_STARTED", can_transcribe: false, audio_available: true, actions: [], blocking_reasons: [{ code: "LESSON_STATE", message: "…" }] });
    });
    const card = screen.getByRole("region", { name: "This lesson is marked as cancelled" });
    expect(card.textContent).toMatch(/without a transcript there are no notes to write/);
    expect(screen.queryByRole("button", { name: /Transcribe|Check again/ })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "It took place" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "This lesson is marked as cancelled" })).toBeNull());
    expect(sent("library.editLesson")).toMatchObject([{ edit: { action: "uncancelled" } }]);
  });

  describe("a past lesson without audio", () => {
    const empty = (change: Partial<LibraryLesson> = {}) => ({ lesson }: LibraryEdit) => void Object.assign(lesson("STAT", 7), { recording_ids: [], transcript_ids: [], in_course_word: false, notes_updated_at: null, course_word: null, date: "2026-11-20T09:00:00Z", event_ids: [], ...change });

    it("marked as not recorded says what the notes need, takes the text, and takes the mark back", async () => {
      const { user, sent } = await openEdited("STAT-L07", empty({ not_recorded: true }));
      const card = screen.getByRole("region", { name: "This lesson is marked as not recorded" });
      expect(card.textContent).toMatch(/There is nothing to transcribe/);
      expect(screen.getByText(/the slides alone aren't enough/)).toBeTruthy();
      expect(screen.queryByText("Missed")).toBeNull();
      // One button takes both: the audio and the text.
      await user.upload(document.querySelector<HTMLInputElement>("input[type=file]") as HTMLInputElement, new File(["testo"], "Lezione 7.txt"));
      await waitFor(() => expect(sent("library.importTranscript")).toMatchObject([{ path: "Lezione 7.txt", course: "STAT", lesson: 7 }]));
    });

    it("can be marked from the menu, and the notice undoes it", async () => {
      const { app, user, sent } = await openEdited("STAT-L07", empty());
      const choose = async (name: string) => {
        await user.click(screen.getByRole("button", { name: "Lesson actions" }));
        await user.click(screen.getByRole("menuitem", { name }));
      };
      await choose("Mark as not recorded");
      expect(await screen.findByRole("region", { name: "This lesson is marked as not recorded" })).toBeTruthy();
      act(() => app.store.getState().ui.toasts.at(-1)?.action?.run());
      await waitFor(() => expect(screen.queryByRole("region", { name: "This lesson is marked as not recorded" })).toBeNull());
      await choose("Mark as cancelled");
      await user.click(within(await screen.findByRole("region", { name: "This lesson is marked as cancelled" })).getByRole("button", { name: "It took place" }));
      await waitFor(() => expect(sent("library.editLesson").map((params) => (params as { edit: { action: string } }).edit.action)).toEqual(["not-recorded", "recorded", "cancelled", "uncancelled"]));
    });

    it("cannot be called not recorded before it ends, nor cancelled once it has something", async () => {
      const ahead = await openEdited("STAT-L07", empty({ date: "2027-01-20T09:00:00Z" }));
      await ahead.user.click(screen.getByRole("button", { name: "Lesson actions" }));
      expect(screen.getByRole("menuitem", { name: "Mark as cancelled" })).toBeTruthy();
      expect(screen.queryByRole("menuitem", { name: "Mark as not recorded" })).toBeNull();
      cleanup();
      const full = await openEdited("STAT-L07", () => undefined);
      await full.user.click(screen.getByRole("button", { name: "Lesson actions" }));
      expect(screen.queryByRole("menuitem", { name: /^Mark as/ })).toBeNull();
    });
  });

  it("lets a cancelled lesson with a transcript have its notes", async () => {
    await openEdited("STAT-L07", ({ lesson }) => {
      lesson("STAT", 7).cancelled = true;
    });
    expect(screen.getByRole("region", { name: "This lesson is marked as cancelled" }).textContent).toMatch(/Nothing it has was touched/);
    expect(screen.getAllByRole("button", { name: /Generate notes/ }).length).toBeGreaterThan(0);
  });

  it("says why the attempt failed, and tries again", async () => {
    const { user, sent } = await withAudio({ transcription_status: "FAILED", warnings: [{ code: "TRANSCRIPTION_FAILED", cause: "NO_SPEECH", message: "…" }] });
    expect(screen.getByText(/^There are no words in this recording/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Transcribe again" }));
    await waitFor(() => expect(sent("transcription.run")).toHaveLength(1));
  });

  it("asks for another file when this one is empty or damaged: waiting and trying again are useless", async () => {
    await withAudio({ transcription_status: "WAITING", can_transcribe: false, blocking_reasons: [{ code: "AUDIO_EMPTY", message: "…" }] });
    expect(screen.getByText(/^The audio file is empty: copy it again/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Transcribe/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Choose files" })).toBeTruthy();
  });

  it("waits for a file that is still being saved, and looks again when asked", async () => {
    const { user, sent } = await withAudio({ transcription_status: "WAITING", can_transcribe: false, blocking_reasons: [{ code: "AUDIO_NOT_FINAL", message: "…" }] });
    expect(screen.getByText(/^The audio is still being saved/)).toBeTruthy();
    const before = sent("library.list").length;
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(sent("library.list").length).toBeGreaterThan(before));
  });

  it("says why the engine refused before it touched the audio, and where to look", async () => {
    const { app, user, sent } = await withAudio({});
    expect(screen.getByRole("button", { name: "Transcribe only" })).toBeTruthy();
    const job = { method: "transcription.run", params: { lectureId: "STAT-L07" }, startedAt: 1795684320, finishedAt: 1795684321, exitCode: 2 };
    const refused = toJob({ id: "t1", ...job, state: "FAILED", result: { exitCode: 2, data: { status: "FAILED", code: "ENGINE_MISSING", message: "…" } } });
    act(() => app.store.setState((state) => ({ ...state, jobs: { ...state.jobs, byId: { ...state.jobs.byId, t1: refused }, order: ["t1", ...state.jobs.order] } })));
    expect(screen.getByText(/^The transcription engine isn't complete on this computer/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Transcribe again" }));
    await waitFor(() => expect(sent("transcription.run")).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Open Settings" }));
    expect(app.store.getState().ui.route).toMatchObject({ name: "settings", section: "transcription" });
  });

  it("never shows the technical words of an engine that has no others", async () => {
    await withAudio({ transcription_status: "FAILED", can_transcribe: false, warnings: [{ code: "TRANSCRIPTION_FAILED", message: "ENGINE_ERROR: whisper: Traceback" }], blocking_reasons: [{ code: "ASR_RESULT_INVALID", message: "Traceback" }] });
    expect(document.body.textContent).not.toContain("Traceback");
    expect(screen.getByRole("button", { name: "Transcribe again" })).toBeTruthy();
  });
});

describe("Transcribe again", () => {
  it("asks first, says what stays, and has the finished recording heard once more", async () => {
    const { user, sent, menu } = await openLesson("STAT-L07", "generate", undefined, { simulate: true, stageMs: 20 });
    const dialog = within(await menu("Transcribe again…"));
    expect(dialog.getByText(/The earlier text, with your corrections, stays among the lesson's transcripts\./)).toBeTruthy();
    expect(sent("transcription.run")).toEqual([]);
    await user.click(dialog.getByRole("button", { name: "Transcribe again" }));
    await waitFor(() => expect(sent("transcription.run")).toEqual([{ lectureId: "STAT-L07", again: true }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("says that it is being heard, over the text it has, and does not offer it twice", async () => {
    const { app, user } = await openLesson("STAT-L07", "generate", undefined, { simulate: true, stageMs: 60_000 });
    startSync(app);
    await user.click(screen.getByRole("button", { name: "Lesson actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Transcribe again…" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Transcribe again" }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Lesson status" })).getByText("Transcribing")).toBeTruthy());
    expect(app.store.getState().library.library?.lessons?.find((lesson) => lesson.course === "STAT" && lesson.number === 7)?.transcript_ids.length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Lesson actions" }));
    expect(screen.queryByRole("menuitem", { name: "Transcribe again…" })).toBeNull();
  });

  it("is not offered without an audio that was heard", async () => {
    const { user } = await openEdited("STAT-L07", ({ lesson, recording }) => lesson("STAT", 7).recording_ids.forEach((id) => Object.assign(recording(id), { audio_available: false })));
    await user.click(screen.getByRole("button", { name: "Lesson actions" }));
    expect(screen.queryByRole("menuitem", { name: "Transcribe again…" })).toBeNull();
  });
});
