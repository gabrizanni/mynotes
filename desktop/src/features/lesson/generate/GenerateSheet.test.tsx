/** The Generate notes sheet: nothing is paid without a yes, and it always says what the Word has now. */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { libraryWith, loadAll, mockApp, writtenFromText, type LibraryEdit, type MockAppOptions } from "../../../../tests/unit/helpers";
import { I18nProvider, type Lang } from "../../../i18n";
import { StoreProvider } from "../../../state";
import { startSync } from "../../../state/sync";
import { GenerateSheet } from "./GenerateSheet";

const NOW = "2026-11-26T09:42:00Z";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
});

interface Opened extends MockAppOptions {
  lessons?: readonly number[];
  jobs?: ReadonlyArray<Record<string, unknown>>;
  edit?: (library: LibraryEdit) => void;
  lang?: Lang;
}

/** The sheet of STAT lessons over the "generate" library, with only these jobs. */
async function openSheet({ lessons = [7], jobs = [], edit = () => undefined, lang = "en", ...options }: Opened = {}) {
  const fixtures = { ...libraryWith("generate", edit), "job.list@generate": { jobs }, ...options.fixtures };
  const { app } = mockApp("generate", { now: new Date(NOW), ...options, fixtures });
  startSync(app);
  await loadAll(app);
  const run = vi.spyOn(app.actions.jobs, "runNotes");
  const lectureIds = lessons.map((number) => `STAT-L0${number}`);
  render(
    <StoreProvider value={app}>
      <I18nProvider lang={lang}>
        <GenerateSheet open onClose={vi.fn()} courseCode="STAT" lectureIds={lectureIds} initialJobId={(jobs[0]?.id as string | undefined) ?? null} />
      </I18nProvider>
    </StoreProvider>,
  );
  return { app, run, user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }) };
}

const button = (name: string | RegExp) => screen.findByRole("button", { name });
const question = () => screen.findByRole("alertdialog");
const started = (run: { mock: { calls: unknown[][] } }) => run.mock.calls.map(([params]) => params);

const asked = { course: "STAT", lessons: "7", quality: "approfondito", instructions: "Esempi svolti" };
const stop = (code: string, next: string, cost: string, message = "Il motore spiega.") => ({ code, message, batch_id: "b7", lectures: ["STAT-L07"], answer_saved: cost === "free", next, cost });
const stoppedJob = (reason: ReturnType<typeof stop>, state = "FAILED") => ({
  id: "j7", method: "notes.run", params: asked, state, startedAt: 1795684320, finishedAt: 1795684897, exitCode: 2, result: { exitCode: 2, data: { status: "FAILED", batch_id: "b7", stop: reason } }, stop: reason,
});
const doneJob = (lessons = "7") => ({
  id: "j7", method: "notes.run", params: { ...asked, lessons }, state: "COMPLETED", startedAt: 1795684320, finishedAt: 1795684897, exitCode: 0, result: { exitCode: 0, data: { status: "COMPLETED", batch_id: "b7" } },
});
const inWord = (number: number, change = {}) => {
  const { in_course_word, notes_updated_at, course_word } = writtenFromText("STAT", number, change);
  return { in_course_word, notes_updated_at, course_word };
};

describe("going on after a stop", () => {
  it("resumes at once when the answer is saved, with the run's own batch and nothing the engine would charge", async () => {
    const { run, user } = await openSheet({ jobs: [stoppedJob(stop("word_failed", "resume", "free"))] });
    await user.click(await button("Resume"));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "7", resume: "b7" }]));
  });

  it("asks first when resuming uses a request", async () => {
    const { run, user } = await openSheet({ jobs: [stoppedJob(stop("offline", "resume", "one_request"))] });
    await user.click(await button("Resume"));
    const dialog = within(await question());
    expect(run).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(run).not.toHaveBeenCalled();
    await user.click(await button("Resume"));
    await user.click(within(await question()).getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "7", resume: "b7" }]));
  });

  it("writes again only after a yes that names the price, as the student had asked", async () => {
    const { run, user } = await openSheet({ jobs: [stoppedJob(stop("interrupted", "regenerate", "one_request"), "CANCELLED")] });
    expect(screen.queryByRole("button", { name: /^(Resume|Try again)$/ })).toBeNull();
    await user.click(await button("Write from scratch…"));
    const dialog = within(await question());
    expect(dialog.getByText(/uses more of your .+ subscription/)).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: "Write from scratch" }));
    await waitFor(() => expect(started(run)).toEqual([{ ...asked, regenerate: true }]));
  });

  it("has nothing to press while another window writes the same notes", async () => {
    await openSheet({ jobs: [stoppedJob(stop("already_running", "wait", "free"))] });
    expect(await screen.findByText("These notes are already being written. Wait for them to finish.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Resume|Try again|Write from scratch/ })).toBeNull();
  });

  it("shows the engine's own sentence in Italian", async () => {
    await openSheet({ lang: "it", jobs: [stoppedJob(stop("sign_in_needed", "resume", "one_request", "L’agente non è collegato al tuo account."))] });
    expect(await screen.findByText("L’agente non è collegato al tuo account.")).toBeTruthy();
    expect(await button("Accedi")).toBeTruthy();
  });
});

describe("stopping", () => {
  const running = (stage: string) => ({ id: "j7", method: "notes.run", params: asked, state: "RUNNING", startedAt: 1795684320, lastProgress: { jobId: "j7", stage, batch_id: "b7" } });

  it("asks first while the agent writes: what it wrote may be lost, and paid again", async () => {
    const { app, user } = await openSheet({ jobs: [running("GENERATING")] });
    const cancel = vi.spyOn(app.actions.jobs, "cancel");
    await user.click(await button("Stop"));
    await user.click(within(await question()).getByRole("button", { name: "Keep writing" }));
    expect(cancel).not.toHaveBeenCalled();
    await user.click(await button("Stop"));
    await user.click(within(await question()).getByRole("button", { name: "Stop" }));
    expect(cancel).toHaveBeenCalledWith("j7");
    // The engine says that the writing was lost: going on is a new one.
    expect(await button("Write from scratch…")).toBeTruthy();
  });

  it("just stops once the notes are written and only the Word is left", async () => {
    const { app, user } = await openSheet({ jobs: [running("BUILDING_WORD")] });
    const cancel = vi.spyOn(app.actions.jobs, "cancel");
    await user.click(await button("Stop"));
    expect(cancel).toHaveBeenCalledWith("j7");
    expect(await button("Resume")).toBeTruthy();
  });
});

describe("undoing the update", () => {
  it("says what happens, then what the Word has now, and puts the notes back for nothing", async () => {
    let undone = false;
    const { app, run, user } = await openSheet({
      jobs: [doneJob()],
      edit: ({ lesson }) => Object.assign(lesson("STAT", 7), inWord(7)),
      answers: {
        "notes.undo": () => {
          undone = true;
          return { exitCode: 0, data: { status: "UNDONE", course: "STAT", output_exists: false } };
        },
        "library.list": () => (undone ? { exitCode: 0, ...(libraryWith("generate", ({ lesson }) => Object.assign(lesson("STAT", 7), { in_course_word: false }))["library.list@generate"] as object) } : undefined),
      },
    });
    expect(await screen.findByText("Lesson 7 is in your course notes.")).toBeTruthy();
    await user.click(await button("Undo this update…"));
    const dialog = within(await question());
    expect(dialog.getByText(/before the last update \(Lesson 7\).+the file leaves the folder/)).toBeTruthy();
    expect(undone).toBe(false);
    await user.click(dialog.getByRole("button", { name: "Undo update" }));

    expect(await screen.findByText("The last update was undone: Lesson 7 is no longer in your course notes.")).toBeTruthy();
    expect(screen.queryByText("Lesson 7 is in your course notes.")).toBeNull();
    expect(app.store.getState().ui.toasts.map((toast) => toast.message)).toEqual([expect.stringMatching(/no longer in the folder: a copy is in History/)]);
    await user.click(await button("Put back in the Word"));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "7", resume: "b7" }]));
  });

  it("is offered only for the last update of the course", async () => {
    await openSheet({
      jobs: [doneJob()],
      edit: ({ lesson }) => {
        Object.assign(lesson("STAT", 6), inWord(6, { notes_updated_at: "2026-11-26T09:35:00Z" }));
        Object.assign(lesson("STAT", 7), inWord(7, { notes_updated_at: "2026-11-26T09:30:00Z" }));
      },
    });
    expect(await button("Open in Word")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo this update…" })).toBeNull();
  });

  it.each([
    ["Final Word changed since the last update; review it before undoing. No file was overwritten.", /perhaps because you edited it/],
    ["No completed update is available to undo for this course", /no MyNotes update left to undo/],
    ["Backup is missing or corrupted; undo was not performed", /saved copy is missing or damaged/],
  ])("gives the reason of a refusal, in words: %s", async (message, words) => {
    const { user } = await openSheet({
      jobs: [doneJob()],
      edit: ({ lesson }) => Object.assign(lesson("STAT", 7), inWord(7)),
      answers: { "notes.undo": () => ({ exitCode: 2, data: { status: "BLOCKED", message } }) },
    });
    await user.click(await button("Undo this update…"));
    await user.click(await button("Undo update"));
    expect(await screen.findByText(words)).toBeTruthy();
    expect(document.body.textContent).not.toContain(message);
    expect(screen.queryByRole("button", { name: "Undo update" })).toBeNull();
  });
});

describe("lessons that already have their notes", () => {
  const written = ({ lesson }: LibraryEdit) => Object.assign(lesson("STAT", 6), inWord(6));

  it("are left as they are when others are written with them", async () => {
    const { run, user } = await openSheet({ lessons: [6, 7], edit: written });
    expect(await screen.findByText("Lesson 6 already has its notes and stays as it is. MyNotes writes only Lesson 7.")).toBeTruthy();
    await user.click(await button("Generate notes"));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "7", quality: "standard" }]));
  });

  it("are written again only when asked for alone, after a yes", async () => {
    const { run, user } = await openSheet({ lessons: [6], edit: written });
    await user.click(await button("Write from scratch…"));
    const dialog = within(await question());
    expect(dialog.getByText(/The notes in your Word stay until the new ones are ready\./)).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: "Write from scratch" }));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "6", quality: "standard", regenerate: true }]));
  });
});
