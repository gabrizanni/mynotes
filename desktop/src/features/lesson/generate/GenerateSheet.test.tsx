/** The Generate notes sheet: nothing is paid without a yes, and it always says what the Word has now. */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { libraryWith, loadAll, mockApp, writtenFromText, type LibraryEdit, type MockAppOptions } from "../../../../tests/unit/helpers";
import { I18nProvider, type Lang } from "../../../i18n";
import { RpcCode, RpcError } from "../../../rpc/errors";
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

  it("says why a run of an earlier version stopped, and asks first: what it costs is not known", async () => {
    const { stop: _none, ...old } = stoppedJob(stop("quota_exhausted", "resume", "one_request"));
    const { run, user } = await openSheet({ jobs: [{ ...old, result: { exitCode: 2, data: { status: "PAUSED_QUOTA", batch_id: "b7" } } }] });
    expect(await screen.findByText(/usage limit is reached/)).toBeTruthy();
    await user.click(await button("Resume"));
    expect(run).not.toHaveBeenCalled();
    await user.click(within(await question()).getByRole("button", { name: "Resume" }));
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
    await openSheet({ lang: "it", jobs: [stoppedJob(stop("sign_in_needed", "resume", "one_request", "L’assistente AI non è collegato al tuo account."))] });
    expect(await screen.findByText("L’assistente AI non è collegato al tuo account.")).toBeTruthy();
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
    expect(await screen.findByText("Lesson 7 is in the course Word.")).toBeTruthy();
    await user.click(await button("Undo this update…"));
    const dialog = within(await question());
    expect(dialog.getByText(/before the last update \(Lesson 7\).+the file leaves the folder/)).toBeTruthy();
    expect(undone).toBe(false);
    await user.click(dialog.getByRole("button", { name: "Undo update" }));

    expect(await screen.findByText("The last update was undone: Lesson 7 is no longer in the course Word.")).toBeTruthy();
    expect(screen.queryByText("Lesson 7 is in the course Word.")).toBeNull();
    expect(app.store.getState().ui.toasts.map((toast) => toast.message)).toEqual([expect.stringMatching(/no longer in the folder: a copy is in History/)]);
    await user.click(await button("Put back in the Word"));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "7", resume: "b7" }]));
  });

  const short = { lecture_id: "STAT-L07", code: "lesson_incomplete", reason: "Si fermano al minuto 9 di 80.", next: "regenerate", cost: "one_request" };
  it.each([
    ["with things to look at", { status: "COMPLETED_WITH_WARNINGS", batch_id: "b7", warnings: ["Una formula è da controllare."] }, true],
    ["in part", { status: "COMPLETED_WITH_WARNINGS", batch_id: "b7", incomplete: [short] }, true],
    // The Word kept the fuller notes of before: the last update is not of this run.
    ["in part, and not used", { status: "PARTIALLY_PUBLISHED", batch_id: "b7", incomplete: [{ ...short, kept: true }], publication: { conflicts: { "STAT-L07": [{ code: "lesson_incomplete" }] } } }, false],
  ])("is offered for notes that came out %s", async (_name, data, offered) => {
    const { user } = await openSheet({ jobs: [{ ...doneJob(), result: { exitCode: 0, data } }], edit: ({ lesson }) => Object.assign(lesson("STAT", 7), inWord(7)) });
    expect(await button("Open in Word")).toBeTruthy();
    if (!offered) return expect(screen.queryByRole("button", { name: "Undo this update…" })).toBeNull();
    await user.click(await button("Undo this update…"));
    expect(within(await question()).getByText(/before the last update \(Lesson 7\)/)).toBeTruthy();
  });

  describe("of several lessons, each its own update", () => {
    const three = { ...asked, lessons: "6,7,8" };
    const record = { ...doneJob("6,7,8"), startedAt: Date.parse("2026-11-26T09:10:00Z") / 1000, finishedAt: Date.parse("2026-11-26T09:35:00Z") / 1000, lastProgress: { stage: "COMPLETED", batch_id: "b8", lecture_id: "STAT-L08", position: 3, total: 3 } };
    const at = (number: number) => ({ notes_updated_at: `2026-11-26T09:${number === 6 ? "15" : number === 7 ? "24" : "34"}:00Z` });
    const written = (missing: readonly number[]) => ({ lessons }: LibraryEdit) => lessons.splice(0, lessons.length, ...[6, 7, 8].map((number) => writtenFromText("STAT", number, missing.includes(number) ? { in_course_word: false, notes_updated_at: null } : at(number))));

    it("takes back the last one, and names it", async () => {
      const { user } = await openSheet({ lessons: [6, 7, 8], jobs: [record], edit: written([]) });
      expect(await screen.findByText(/^Lessons 6–8 are in the course Word\./)).toBeTruthy();
      await user.click(await button("Undo this update…"));
      expect(within(await question()).getByText(/before the last update \(Lesson 8\)/)).toBeTruthy();
    });

    it("says which lesson is out of the Word, and puts back that one at once", async () => {
      const { run, user } = await openSheet({ lessons: [6, 7, 8], jobs: [record], edit: written([8]) });
      expect(await screen.findByText("The last update was undone: Lesson 8 is no longer in the course Word.")).toBeTruthy();
      expect(screen.queryByText(/are in the course Word/)).toBeNull();
      expect(await button("Open in Word")).toBeTruthy();
      await user.click(await button("Put back in the Word"));
      await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "8", resume: "b8" }]));
    });

    it("lets the plan say the cost of putting back more than one", async () => {
      const { run, user } = await openSheet({ lessons: [6, 7, 8], jobs: [record], edit: written([7, 8]), answers: { "notes.plan": planOf({ requests: 0 }) } });
      expect(await screen.findByText("The last update was undone: Lessons 7 and 8 are no longer in the course Word.")).toBeTruthy();
      await user.click(await button("Put back in the Word"));
      const dialog = within(await question());
      expect(dialog.getByText(/Resuming uses no requests/)).toBeTruthy();
      expect(run).not.toHaveBeenCalled();
      await user.click(await dialog.findByRole("button", { name: "Resume" }));
      // As they were asked: other choices would be another writing.
      await waitFor(() => expect(started(run)).toEqual([{ ...three, lessons: "7,8" }]));
    });

    it("does not call added a lesson that went back to its earlier version", async () => {
      const data = { status: "COMPLETED", batch_id: "b8", publication: { status: "PUBLISHED", lectures: ["STAT-L08"] } };
      const before = (library: LibraryEdit) => { written([])(library); Object.assign(library.lesson("STAT", 8), { notes_updated_at: "2026-11-20T09:00:00Z" }); };
      const { run, user } = await openSheet({ lang: "it", lessons: [6, 7, 8], jobs: [{ ...record, result: { exitCode: 0, data } }], edit: before });
      expect(await screen.findByText("L'ultimo aggiornamento è stato annullato: nel Word del corso Lezione 8 è tornata alla versione di prima.")).toBeTruthy();
      await user.click(await button("Rimetti nel Word"));
      await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "8", resume: "b8" }]));
    });

    it("is not offered when the last update is of a later run", async () => {
      await openSheet({ lessons: [6, 7, 8], jobs: [record], edit: (library) => { written([])(library); Object.assign(library.lesson("STAT", 7), { notes_updated_at: "2026-11-26T09:40:00Z" }); } });
      expect(await button("Open in Word")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Undo this update…" })).toBeNull();
    });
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
    ["WORD_CHANGED", /perhaps because you edited it/],
    ["NOTHING_TO_UNDO", /no MyNotes update left to undo/],
    ["BACKUP_GONE", /saved copy is missing or damaged/],
  ])("gives the reason of a refusal, in words: %s", async (code, words) => {
    const message = "La frase del motore, in italiano.";
    const { user } = await openSheet({
      jobs: [doneJob()],
      edit: ({ lesson }) => Object.assign(lesson("STAT", 7), inWord(7)),
      answers: {
        "notes.undo": () => {
          throw new RpcError("notes.undo", RpcCode.CliError, message, { exitCode: 2, code });
        },
      },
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

/** `notes.plan` as the engine answers it for these lessons, with `change`. */
const planOf = (change: Record<string, unknown>) => (raw: unknown) => {
  const { course, lessons } = raw as { course: string; lessons: string };
  const requested = lessons.split(",").map((number) => `${course}-L${number.padStart(2, "0")}`);
  return { exitCode: 0, data: { status: "PLANNED", course_code: course, lectures: requested, requested_lectures: requested, already_in_word: [], rewritten: [], requested_model: { provider: "codex", model: "gpt-x", effort: "high" }, ...change } };
};
/** A run that ended with `data`; a job without `stop`. */
const endedJob = (data: Record<string, unknown>, params: Record<string, unknown> = asked, state = "COMPLETED") => ({ ...doneJob(), params, state, exitCode: state === "COMPLETED" ? 0 : 2, result: { exitCode: state === "COMPLETED" ? 0 : 2, data } });

describe("what the engine leaves out, or has ready", () => {
  it("asks the plan again each time it opens to write: a run may have ended since", async () => {
    let written = false;
    const { app } = mockApp("generate", { now: new Date(NOW), fixtures: { ...libraryWith("generate", () => undefined), "job.list@generate": { jobs: [doneJob()] } }, answers: { "notes.plan": (raw) => planOf(written ? { already_in_word: ["STAT-L07"], lectures: ["STAT-L07"] } : {})(raw) } });
    await loadAll(app);
    const sheet = (open: boolean, jobId: string | null) => (
      <StoreProvider value={app}>
        <I18nProvider lang="en">
          <GenerateSheet open={open} onClose={vi.fn()} courseCode="STAT" lectureIds={["STAT-L07"]} initialJobId={jobId} />
        </I18nProvider>
      </StoreProvider>
    );
    const { rerender } = render(sheet(true, null));
    expect(await button("Generate notes")).toBeTruthy();
    rerender(sheet(false, null));
    rerender(sheet(true, "j7"));
    expect(await button("Open in Word")).toBeTruthy();
    written = true;
    rerender(sheet(false, "j7"));
    rerender(sheet(true, null));
    expect(await screen.findByText(/^Lesson 7 already has its notes in your Word/)).toBeTruthy();
    expect(await button("Write from scratch…")).toBeTruthy();
  });

  it("believes the plan over what the library last said", async () => {
    const { run, user } = await openSheet({ lessons: [6, 7], answers: { "notes.plan": planOf({ already_in_word: ["STAT-L06"], lectures: ["STAT-L07"] }) } });
    expect(await screen.findByText("Lesson 6 already has its notes and stays as it is. MyNotes writes only Lesson 7.")).toBeTruthy();
    await user.click(await button("Generate notes"));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "7", quality: "standard" }]));
  });

  it("says why a lesson in the Word is written again, and asks before paying for it", async () => {
    const why = "I file di questa lezione sono cambiati da quando è nel Word: viene riscritta con quelli di adesso.";
    const rewritten = [{ lecture_id: "STAT-L07", code: "sources_changed", reason: why }];
    const { run, user } = await openSheet({ lang: "it", answers: { "notes.plan": planOf({ rewritten }) } });
    expect(await screen.findByText(why)).toBeTruthy();
    await user.click(await button("Genera da capo…"));
    const dialog = within(await question());
    expect(dialog.getByText(new RegExp(why))).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
    await user.click(await within(await question()).findByRole("button", { name: "Genera da capo" }));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "7", quality: "standard" }]));
  });

  it("puts notes that are written already in the Word at once, for nothing and as they were asked for", async () => {
    const { run, user } = await openSheet({ answers: { "notes.plan": planOf({ saved_work: [{ batch_id: "b3", lectures: ["STAT-L07"], answer_saved: true }] }) } });
    expect(await screen.findByText("It costs nothing: the notes are already written.")).toBeTruthy();
    await user.click(await button("Put in the Word"));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "7" }]));
  });

  it("stops calling it free once other choices are made", async () => {
    const { run, user } = await openSheet({ answers: { "notes.plan": planOf({ saved_work: [{ batch_id: "b3", lectures: ["STAT-L07"], answer_saved: true }] }) } });
    await button("Put in the Word");
    await user.click(screen.getByRole("radio", { name: /Thorough/ }));
    expect(screen.queryByText("It costs nothing: the notes are already written.")).toBeNull();
    await user.click(await button("Generate notes"));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "7", quality: "approfondito" }]));
  });

  it("does not claim to have written what was in the Word already", async () => {
    const { run, user } = await openSheet({ jobs: [endedJob({ status: "COMPLETED", batch_id: "b7", reused: true, already_in_word: ["STAT-L07"], requested_lectures: ["STAT-L07"], lectures: ["STAT-L07"] })], edit: ({ lesson }) => Object.assign(lesson("STAT", 7), inWord(7)) });
    expect(await screen.findByText("Lesson 7 was already in the Word: nothing changed.")).toBeTruthy();
    expect(screen.queryByText("Lesson 7 is in the course Word.")).toBeNull();
    expect(await button("Open in Word")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo this update…" })).toBeNull();
    await user.click(await button("Write from scratch…"));
    await user.click(await within(await question()).findByRole("button", { name: "Write from scratch" }));
    await waitFor(() => expect(started(run)).toEqual([{ ...asked, regenerate: true }]));
  });

  it("tells the lessons it wrote from the ones it left", async () => {
    await openSheet({ lessons: [6, 7], jobs: [endedJob({ status: "COMPLETED", batch_id: "b7", already_in_word: ["STAT-L06"], requested_lectures: ["STAT-L06", "STAT-L07"], lectures: ["STAT-L07"] }, { ...asked, lessons: "6,7" })], edit: ({ lesson }) => Object.assign(lesson("STAT", 7), inWord(7)) });
    expect(await screen.findByText("Lesson 7 is in the course Word.")).toBeTruthy();
    expect(screen.getByText("Lesson 6 was already in the Word and stays as it was.")).toBeTruthy();
  });

  it("offers the answer that is ready for nothing, and the new choices for a request", async () => {
    const ready = stop("earlier_answer", "resume", "free");
    const { run, user } = await openSheet({ jobs: [stoppedJob(ready)] });
    await user.click(await button("Write from scratch…"));
    await user.click(await within(await question()).findByRole("button", { name: "Cancel" }));
    expect(run).not.toHaveBeenCalled();
    await user.click(await button("Use the one that's ready"));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "7", resume: "b7" }]));
  });

  it("resumes a batch with the batch's own lessons, not with all that were asked", async () => {
    const reason = { ...stop("word_failed", "resume", "free"), batch_id: "b3", lectures: ["STAT-L06"] };
    const { run, user } = await openSheet({ lessons: [6, 7], jobs: [{ ...stoppedJob(reason), params: { ...asked, lessons: "6,7" } }] });
    await user.click(await button("Resume"));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "6", resume: "b3" }]));
  });
});

describe("who writes", () => {
  const catalog = (params: unknown) => ({ exitCode: 0, data: { provider: (params as { provider: string }).provider, status: "stale", schema_version: 2, message: null, fetched_at: null, source: "codex", choices: [{ id: "gpt-x", model: "gpt-x", provider: "codex", label: "GPT X", default_effort: "high", supported_efforts: ["high"], availability: "listed", selectable: true }] } });

  it("is the agent and model the engine would start now, not the ones this screen knew", async () => {
    const { user } = await openSheet({ jobs: [stoppedJob(stop("offline", "resume", "one_request"))], answers: { "notes.plan": planOf({}), "models.catalog": catalog } });
    await user.click(await button("Resume"));
    expect(await within(await question()).findByText(/Resuming uses one request of your Codex subscription.+Codex writes them with GPT X \(Deep\)\./)).toBeTruthy();
  });

  it("is read again at each question, with the very request that would start", async () => {
    const plan = vi.fn(planOf({}));
    const { user } = await openSheet({ jobs: [stoppedJob(stop("interrupted", "regenerate", "one_request"))], answers: { "notes.plan": plan, "models.catalog": catalog } });
    for (const times of [1, 2]) {
      await user.click(await button("Write from scratch…"));
      await within(await question()).findByText(/GPT X/);
      expect(plan).toHaveBeenCalledTimes(times);
      expect(plan).toHaveBeenLastCalledWith({ ...asked, regenerate: true });
      await user.click(within(await question()).getByRole("button", { name: "Cancel" }));
    }
  });

  it("is named where the notes start, too", async () => {
    await openSheet({ answers: { "notes.plan": planOf({}), "models.catalog": catalog } });
    expect(await screen.findByText("Sends the transcript and selected slides to Codex, model GPT X (Deep). It uses one request of your subscription.")).toBeTruthy();
  });

  it("can still be confirmed when the engine does not answer", async () => {
    const { run, user } = await openSheet({
      jobs: [stoppedJob(stop("offline", "resume", "one_request"))],
      answers: {
        "notes.plan": () => {
          throw new Error("busy");
        },
      },
    });
    await user.click(await button("Resume"));
    await user.click(await within(await question()).findByRole("button", { name: "Resume" }));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  });
});

describe("a lesson that cannot be written yet", () => {
  const row = (number: number, code: string, reason: string) => ({ lecture_id: `STAT-L0${number}`, code, reason });

  it("does not stop for files that are only still to be read", async () => {
    await openSheet({ answers: { "notes.plan": planOf({ status: "NEEDS_PREPARATION", lessons_needing_preparation: [row(7, "NOT_READ_YET", "Le fonti della lezione 7 saranno lette quando scrivi gli appunti.")] }) } });
    expect(await button("Generate notes")).toBeTruthy();
  });

  const partly = (...rows: Array<ReturnType<typeof row>>) => ({ "notes.plan": planOf({ status: "NEEDS_PREPARATION", lessons_needing_preparation: rows }) });

  it("does not hold back the ones that are ready, and says which are missing", async () => {
    const { run, user } = await openSheet({ lang: "it", lessons: [4, 5, 6, 7], answers: partly(row(6, "NOT_READ_YET", "…"), row(4, "MISSING_TRANSCRIPT", "…"), row(7, "MISSING_TRANSCRIPT", "…"), row(5, "NOT_READ_YET", "…")) });
    expect(await screen.findByText("2 lezioni pronte, 2 senza trascrizione: 4, 7.")).toBeTruthy();
    expect(screen.getByText(/Usa una richiesta del tuo abbonamento/)).toBeTruthy();
    await user.click(await button("Scrivi le 2 pronte"));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "5,6", quality: "standard" }]));
  });

  it("transcribes a lesson that misses it from there, and only that one", async () => {
    const { app, user } = await openSheet({ simulate: true, lessons: [6, 7], answers: partly(row(6, "NOT_READ_YET", "…"), row(7, "MISSING_TRANSCRIPT", "…")) });
    const call = vi.spyOn(app.rpc, "call");
    await user.click(await button("Transcribe · Lesson 7"));
    await waitFor(() => expect(call.mock.calls.filter(([method]) => method === "transcription.run").map(([, params]) => params)).toEqual([{ lectureId: "STAT-L07" }]));
  });

  it("does not offer to transcribe one that is being heard already", async () => {
    const hearing = { id: "t1", method: "transcription.run", params: { lectureId: "STAT-L07" }, state: "RUNNING", startedAt: Date.now() / 1000 };
    await openSheet({ lessons: [6, 7], fixtures: { "job.list@generate": { jobs: [hearing] } }, answers: partly(row(6, "NOT_READ_YET", "…"), row(7, "MISSING_TRANSCRIPT", "…")) });
    expect(await screen.findByText("Transcribing")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Transcribe/ })).toBeNull();
  });

  it("never starts the notes by itself when the transcript comes: it says they can be created", async () => {
    let heard = false;
    const { run, user } = await openSheet({ simulate: true, answers: { "notes.plan": (raw) => planOf(heard ? {} : { status: "NEEDS_PREPARATION", lessons_needing_preparation: [row(7, "MISSING_TRANSCRIPT", "…")] })(raw), "transcription.run": () => { heard = true; return undefined; } }, edit: ({ lesson }) => Object.assign(lesson("STAT", 7), { transcript_ids: [] }) });
    await user.click(await button("Transcribe now"));
    expect(await screen.findByText("Transcribing. When it's done you can create the notes.")).toBeTruthy();
    // The library has the transcript now: the plan is read again, and only then can they start.
    expect(await button("Generate notes")).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });

  it("asks for a file when there is no audio to transcribe", async () => {
    const { app, user } = await openSheet({
      edit: ({ lesson }) => Object.assign(lesson("STAT", 7), { recording_ids: [], transcript_ids: [] }),
      answers: { "notes.plan": planOf({ status: "NEEDS_PREPARATION", lessons_needing_preparation: [row(7, "MISSING_TRANSCRIPT", "…")] }) },
    });
    expect(screen.queryByRole("button", { name: "Transcribe now" })).toBeNull();
    await user.click(await button("Add audio or text"));
    expect(app.store.getState().ui.route).toMatchObject({ name: "lesson", id: "STAT-L07" });
  });

  it("sends the student to choose between two texts, never to transcribe a third", async () => {
    const why = "La lezione 7 ha più trascrizioni: «A», «B». Apri la lezione e scegli quale usare per gli appunti.";
    const { app, user } = await openSheet({
      lang: "it",
      jobs: [endedJob({ status: "NEEDS_TRANSCRIPT", message: why, lessons_needing_preparation: [{ lecture_id: "STAT-L07", reason: "AMBIGUOUS_TRANSCRIPT", message: why }] }, asked, "FAILED")],
      edit: ({ lesson }) => Object.assign(lesson("STAT", 7), { revision_required: true }),
    });
    expect(await screen.findByText(why)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Trascrivi ora" })).toBeNull();
    await user.click(await button("Scegli la trascrizione"));
    expect(app.store.getState().ui.route).toMatchObject({ name: "lesson", id: "STAT-L07" });
  });

  const taken = () => ({
    id: "j7", method: "lesson.process", params: { lectureId: "STAT-L07", audio: "/srv/new.m4a" }, state: "FAILED", startedAt: 1795684320, finishedAt: 1795684897, exitCode: 2,
    result: { exitCode: 2, data: { status: "FAILED", message: "La lezione 7 ha già un altro testo.", transcription: { status: "CONFLICT", code: "LESSON_HAS_TRANSCRIPT" } } },
  });

  it("never replaces the text of a lesson without a yes, nor calls it a breakdown", async () => {
    const { app, user } = await openSheet({ lang: "it", jobs: [taken()] });
    const process = vi.spyOn(app.actions.jobs, "processLesson");
    expect(await screen.findByText("La lezione 7 ha già un altro testo.")).toBeTruthy();
    await user.click(await button("Usa il file nuovo…"));
    expect(within(await question()).getByText(/prende il posto del testo di questa lezione, che MyNotes conserva/)).toBeTruthy();
    expect(process).not.toHaveBeenCalled();
    await user.click(await within(await question()).findByRole("button", { name: "Genera da capo" }));
    await waitFor(() => expect(process).toHaveBeenCalledWith({ lectureId: "STAT-L07", audio: "/srv/new.m4a", regenerate: true }));
  });

  it("can go on with the text the lesson has", async () => {
    const { user } = await openSheet({ jobs: [taken()] });
    await user.click(await button("Use the text it has"));
    expect(await button("Generate notes")).toBeTruthy();
  });
});

describe("a course Word that is gone", () => {
  const missing = (can: boolean) => ({ ...stop("course_word_missing", "resume", "free", "Non trovo più il Word del corso."), can_restore: can });

  it("can be put back when the engine kept a copy, and then has the notes", async () => {
    let back = false;
    const gone = { in_course_word: true, notes_updated_at: "2026-11-26T09:30:12Z", course_word: null, can_restore_word: true };
    const { user } = await openSheet({
      simulate: true,
      jobs: [stoppedJob(missing(true))],
      edit: ({ lesson }) => Object.assign(lesson("STAT", 7), gone),
      answers: { "library.list": () => (back ? { exitCode: 0, ...(libraryWith("generate", ({ lesson }) => Object.assign(lesson("STAT", 7), gone, { course_word: "/srv/STAT.docx", can_restore_word: false }))["library.list@generate"] as object) } : undefined), "course.restoreWord": () => { back = true; return undefined; } },
    });
    await user.click(await button("Put the Word back…"));
    await user.click(within(await question()).getByRole("button", { name: "Put the Word back" }));
    expect(await screen.findByText("The Word is back in its place, from the last copy MyNotes kept.")).toBeTruthy();
    await user.click(within(await question()).getAllByRole("button", { name: "Close" }).at(-1) ?? document.body);
    expect(await screen.findByText("Lesson 7 is in the course Word.")).toBeTruthy();
  });

  it("only goes on when there is no copy", async () => {
    await openSheet({ jobs: [stoppedJob(missing(false))] });
    expect(await button("Resume")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Put the Word back…" })).toBeNull();
  });
});

describe("an answer that ended before the last lessons", () => {
  const left = (number: number) => ({ lecture_id: `STAT-L0${number}`, code: "lesson_not_written", reason: "Il modello non ha scritto questa lezione." });
  const short = { status: "COMPLETED_WITH_WARNINGS", batch_id: "b7", requested_lectures: ["STAT-L06", "STAT-L07", "STAT-L08"], lectures: ["STAT-L06", "STAT-L07", "STAT-L08"], unwritten: { "STAT-L07": "…", "STAT-L08": "…" }, warnings: [left(7), left(8)] };
  const written = ({ lesson }: LibraryEdit) => Object.assign(lesson("STAT", 6), inWord(6));

  it("says how many are written of how many, and writes the others after a yes that names the price", async () => {
    const { run, user } = await openSheet({ lang: "it", lessons: [6, 7, 8], jobs: [endedJob(short, { ...asked, lessons: "6,7,8" })], edit: written });
    expect(await screen.findByText("Scritta 1 lezione su 3.")).toBeTruthy();
    expect(screen.getByText(/Mancano Lezioni 7 e 8: il modello si è fermato prima/)).toBeTruthy();
    await user.click(await button("Scrivi le altre 2…"));
    expect(within(await question()).getByText(/È una richiesta al tuo abbonamento/)).toBeTruthy();
    // Lesson 6 is in the Word, and this request leaves it alone.
    expect(within(await question()).queryByText(/Gli appunti che hai nel Word restano/)).toBeNull();
    expect(run).not.toHaveBeenCalled();
    await user.click(await within(await question()).findByRole("button", { name: "Crea gli appunti" }));
    await waitFor(() => expect(started(run)).toEqual([{ ...asked, lessons: "7,8" }]));
  });

  it("counts only what is still missing", async () => {
    await openSheet({
      lessons: [6, 7, 8],
      jobs: [endedJob(short, { ...asked, lessons: "6,7,8" })],
      edit: (library) => {
        written(library);
        Object.assign(library.lesson("STAT", 7), inWord(7));
      },
    });
    expect(await button("Write the one that's missing…")).toBeTruthy();
  });
});

describe("notes that stop before the end of the lesson", () => {
  const WHY = "Questi appunti sono incompleti: si fermano al minuto 9 di 80 e mancano le domande di ripasso. Per averne una versione completa serve «Genera da capo», che costa una richiesta all’assistente AI.";
  const row = (kept = false) => ({ lecture_id: "STAT-L07", code: "lesson_incomplete", reason: WHY, next: "regenerate", cost: "one_request", ...(kept ? { kept } : {}) });
  const half = (data: Record<string, unknown>) => ({ ...doneJob(), result: { exitCode: 0, data: { batch_id: "b7", warnings: [{ lecture_id: "STAT-L07", code: "lesson_incomplete", reason: WHY }], ...data } } });

  it("say so once, and are written again only after a yes", async () => {
    const { run, user } = await openSheet({ lang: "it", jobs: [half({ status: "COMPLETED_WITH_WARNINGS", incomplete: [row()] })], edit: ({ lesson }) => Object.assign(lesson("STAT", 7), inWord(7)) });
    expect(await screen.findAllByText(WHY)).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/pronti|è nel Word del corso/i);
    expect(await button("Apri in Word")).toBeTruthy();
    await user.click(await button("Genera da capo…"));
    expect(run).not.toHaveBeenCalled();
    await user.click(await within(await question()).findByRole("button", { name: "Genera da capo" }));
    await waitFor(() => expect(started(run)).toEqual([{ ...asked, regenerate: true }]));
  });

  it("leave the fuller notes of before in the Word, and the part in one of its own", async () => {
    const data = { status: "INCOMPLETE_ANSWER", delivery: { files: [{ kind: "standalone", lecture_id: "STAT-L07", path: "/srv/STAT_L07.docx" }] }, publication: { conflicts: { "STAT-L07": [{ code: "lesson_incomplete" }] } } };
    const why = stop("lesson_incomplete", "regenerate", "one_request");
    await openSheet({ jobs: [{ ...stoppedJob(why), result: { exitCode: 2, data: { ...data, stop: why } } }], edit: ({ lesson }) => Object.assign(lesson("STAT", 7), inWord(7)) });
    expect(await screen.findByText(/wrote only a part of the lesson\. The course Word keeps the earlier, fuller version\./)).toBeTruthy();
    expect(await button(/^Open the new notes: Lesson 7/)).toBeTruthy();
    expect(await button("Write from scratch…")).toBeTruthy();
  });

  it("are told apart also when the run that wrote them is long gone", async () => {
    await openSheet({ edit: ({ lesson }) => Object.assign(lesson("STAT", 7), inWord(7)), answers: { "notes.plan": planOf({ already_in_word: ["STAT-L07"], lectures: [], incomplete: [row()] }) } });
    expect(await screen.findByText(/^The notes of Lesson 7 are incomplete: the model stopped before the end\. The part that was written is in the Word\. A complete version takes a new request/)).toBeTruthy();
    expect(screen.queryByText(/already has its notes/)).toBeNull();
  });
});

describe("three lessons asked for together", () => {
  const three = { ...asked, lessons: "6,7,8" };
  const all = ["STAT-L06", "STAT-L07", "STAT-L08"];
  const halfway = (change: Record<string, unknown> = {}, data: Record<string, unknown> = {}) => {
    const reason = { ...stop("offline", "resume", "several_requests"), lecture_id: "STAT-L07", lectures: ["STAT-L07", "STAT-L08"], written: ["STAT-L06"], requests: 2, ...change };
    return { ...stoppedJob(reason), params: three, result: { exitCode: 2, data: { status: "FAILED", batch_id: "b7", requested_lectures: all, lectures: all, stop: reason, ...data } } };
  };
  const firstInWord = ({ lesson }: LibraryEdit) => Object.assign(lesson("STAT", 6), inWord(6));
  /** The engine counts what is left of the run that is resumed. */
  const counts = (requests: number) => ({ "notes.plan": planOf({ requests }) });

  it("says in one line what is in the Word, where it stopped and what is left, and goes on with one button", async () => {
    const { run, user } = await openSheet({ lessons: [6, 7, 8], jobs: [halfway()], edit: firstInWord, answers: counts(2) });
    expect(await screen.findByText("Already in the Word: Lesson 6. Stopped at Lesson 7. Still to write: Lessons 7 and 8, with 2 requests.")).toBeTruthy();
    await user.click(await button("Resume"));
    const dialog = within(await question());
    expect(await dialog.findByText(/Resuming uses 2 requests/)).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
    await user.click(await dialog.findByRole("button", { name: "Resume" }));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "7,8", resume: "b7" }]));
  });

  it("does not say that a lesson is in the Word when the engine does not have it there", async () => {
    await openSheet({ lessons: [6, 7, 8], jobs: [halfway()] });
    expect(await screen.findByText(/^Already written: Lesson 6\. Stopped at Lesson 7\./)).toBeTruthy();
  });

  it("does not repeat what the engine says in Italian, but for what waits for a yes", async () => {
    await openSheet({ lang: "it", lessons: [6, 7, 8], jobs: [halfway()], edit: firstInWord });
    expect(await screen.findByText("Il motore spiega.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Già nel Word|Ferma alla|Da scrivere/);
    cleanup();
    await openSheet({ lang: "it", lessons: [6, 7, 8], jobs: [halfway({}, { publication: { status: "AWAITING_APPROVAL", candidate: "/srv/c.docx" } })] });
    expect(await screen.findByText("Pronte da approvare: Lezione 6.")).toBeTruthy();
    expect(await button("Apri l'anteprima")).toBeTruthy();
  });

  it("writes from scratch only the lessons that are missing", async () => {
    const { run, user } = await openSheet({ lessons: [6, 7, 8], jobs: [halfway({ code: "no_answer", next: "regenerate" })], edit: firstInWord, answers: counts(2) });
    await user.click(await button("Write from scratch…"));
    const dialog = within(await question());
    expect(await dialog.findByText(/it uses 2 requests of your/)).toBeTruthy();
    await user.click(await dialog.findByRole("button", { name: "Write from scratch" }));
    await waitFor(() => expect(started(run)).toEqual([{ ...three, lessons: "7,8", regenerate: true }]));
  });

  const short = () => halfway({ code: "lesson_incomplete", next: "regenerate" }, { status: "INCOMPLETE_ANSWER" });

  it("lets a lesson that came out short be written again before the others, at its own cost", async () => {
    const { run, user } = await openSheet({ lang: "it", lessons: [6, 7, 8], jobs: [short()], edit: firstInWord, answers: counts(2) });
    await user.click(await button("Riscrivi questa e continua…"));
    const dialog = within(await question());
    expect(await dialog.findByText(/usa 2 richieste/)).toBeTruthy();
    await user.click(await dialog.findByRole("button", { name: "Genera da capo" }));
    await waitFor(() => expect(started(run)).toEqual([{ ...three, lessons: "7,8", regenerate: true }]));
  });

  it("or be kept as it is, paying only for the others", async () => {
    const { run, user } = await openSheet({ lang: "it", lessons: [6, 7, 8], jobs: [short()], edit: firstInWord, answers: counts(1) });
    await user.click(await button("Tieni com'è e continua…"));
    const dialog = within(await question());
    expect(await dialog.findByText(/^MyNotes scrive solo quello che manca \(Lezione 8\): usa una richiesta/)).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
    await user.click(await dialog.findByRole("button", { name: "Tieni e continua" }));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "7,8", resume: "b7" }]));
  });

  it("says before it starts how many requests they take", async () => {
    await openSheet({ lang: "it", lessons: [6, 7, 8], answers: counts(3) });
    expect(await screen.findByText(/Usa 3 richieste del tuo abbonamento, una per lezione/)).toBeTruthy();
  });

  it("says that a paid answer is of before the files changed", async () => {
    const WHY = "Questi appunti sono già pagati, ma scritti prima che cambiasse «slide.pdf».";
    const saved = [{ batch_id: "b", lectures: ["STAT-L07"], answer_saved: true, outdated: [{ lecture_id: "STAT-L07", code: "notes_outdated", reason: WHY, files: [{ path: "/x/slide.pdf", name: "slide.pdf", change: "changed" }] }] }];
    await openSheet({ lang: "it", answers: { "notes.plan": planOf({ saved_work: saved, requests: 0 }) } });
    expect(await screen.findByText(WHY)).toBeTruthy();
    expect(screen.queryByText(/sono già scritti: MyNotes li mette/)).toBeNull();
  });

  it("shows which lesson is being written, and is never done before the end", async () => {
    const running = { id: "j7", method: "notes.run", params: three, state: "RUNNING", startedAt: 1795684320, lastProgress: { stage: "GENERATING", batch_id: "b7", lecture_id: "STAT-L07", position: 2, total: 3 } };
    const { app } = await openSheet({ lang: "it", lessons: [6, 7, 8], jobs: [running] });
    expect(await screen.findByText("Lezione 7, 2 di 3. Il Word si aggiorna dopo ogni lezione.")).toBeTruthy();
    act(() => app.actions.jobs.progress({ jobId: "j7", stage: "COMPLETED", batch_id: "b7", lecture_id: "STAT-L07", position: 2, total: 3 }));
    expect(app.store.getState().jobs.byId.j7?.state).toBe("running");
    expect(screen.queryByText(/pronti|Apri in Word/)).toBeNull();
    act(() => app.actions.jobs.progress({ jobId: "j7", stage: "GENERATING", batch_id: "b8", lecture_id: "STAT-L08", position: 3, total: 3 }));
    expect(await screen.findByText("Lezione 8, 3 di 3. Il Word si aggiorna dopo ogni lezione.")).toBeTruthy();
    // The stages start over with each lesson.
    expect(app.store.getState().jobs.stages.j7?.map((timing) => timing.stage)).toEqual(["GENERATING"]);
  });
});

describe("a run that went on without a lesson", () => {
  const WHY = "La lezione 6 non ha ancora una trascrizione.";
  const without6 = {
    status: "COMPLETED_WITH_WARNINGS", batch_id: "b9", requested_lectures: ["STAT-L06", "STAT-L07"], lectures: ["STAT-L07"],
    lessons_needing_preparation: [{ lecture_id: "STAT-L06", reason: "MISSING_TRANSCRIPT", message: WHY }],
    warnings: [{ lecture_id: "STAT-L06", code: "not_ready", reason: WHY }],
  };

  it.each([
    ["it", "Crea gli appunti", "Lezione 7 è nel Word del corso. Lezione 6 non è stata scritta: manca la sua trascrizione, oppure va scelta quella giusta."],
    ["en", "Generate notes", "Lesson 7 is in the course Word. Lesson 6 wasn't written: its transcript is missing, or the right one has to be chosen."],
  ] as const)("names in the last notice only the lessons it wrote, and those it did not (%s)", async (lang, start, words) => {
    const { app, run, user } = await openSheet({ lang, lessons: [6, 7] });
    const listen = vi.spyOn(app.rpc, "on");
    await user.click(await button(start));
    await waitFor(() => expect(run).toHaveBeenCalled());
    const jobId: unknown = await run.mock.results[0]?.value;
    cleanup(); // The student goes on with something else.
    act(() => {
      for (const [name, listener] of listen.mock.calls) if (name === "job.finished") (listener as (event: unknown) => void)({ jobId, state: "COMPLETED", exitCode: 0, result: { exitCode: 0, data: without6 } });
    });
    await waitFor(() => expect(app.store.getState().ui.toasts.map((toast) => toast.message)).toEqual([words]));
  });

  it("says how many it wrote and why, not that the model stopped", async () => {
    const job = { ...doneJob("6,7"), result: { exitCode: 0, data: without6 } };
    await openSheet({ lang: "it", lessons: [6, 7], jobs: [job] });
    expect(await screen.findByText("Scritta 1 lezione su 2.")).toBeTruthy();
    expect(screen.getByText("Lezione 7 è nel Word del corso.")).toBeTruthy();
    expect(screen.getByText(WHY)).toBeTruthy();
    expect(document.body.textContent).not.toContain("il modello si è fermato");
  });

  it("counts it with those the model never got to", async () => {
    const data = { ...without6, requested_lectures: ["STAT-L05", ...without6.requested_lectures], lectures: ["STAT-L05", "STAT-L07"], unwritten: { "STAT-L07": "…" }, warnings: [...without6.warnings, { lecture_id: "STAT-L07", code: "lesson_not_written", reason: "…" }] };
    await openSheet({ lang: "it", lessons: [5, 6, 7], jobs: [{ ...doneJob("5,6,7"), result: { exitCode: 0, data } }] });
    expect(await screen.findByText("Scritta 1 lezione su 3.")).toBeTruthy();
    expect(screen.getByText(/^Manca Lezione 7: il modello si è fermato prima\./)).toBeTruthy();
  });
});

describe("what the plan warns of", () => {
  const SAME = "Le lezioni 6 e 7 contengono la stessa lezione: controlla il testo della 6.";
  const MISSING = "Non trovo la cartella delle slide: può essere su un disco scollegato.";
  const warnings = [
    { lecture_id: "STAT-L06", code: "same_lecture", same_as: "STAT-L07", reason: SAME },
    { lecture_id: "STAT-L07", code: "same_lecture", same_as: "STAT-L06", reason: "Le lezioni 6 e 7 contengono la stessa lezione: controlla il testo della 7." },
    { lecture_id: "STAT-L07", code: "file_missing", reason: MISSING },
    { lecture_id: "STAT-L06", code: "file_missing", reason: MISSING },
    { lecture_id: "STAT-L07", code: "never_seen_before", reason: "Una cosa nuova." },
    { lecture_id: "STAT-L07", code: "code_only" },
    { lecture_id: "STAT-L06", code: "not_ready", reason: "Manca la trascrizione." },
  ];

  it("is read before paying, whatever its code, once for all the lessons it is about", async () => {
    await openSheet({ lang: "it", lessons: [6, 7], answers: { "notes.plan": planOf({ warnings }) } });
    expect(await screen.findByText(SAME)).toBeTruthy();
    expect(screen.getAllByText(/contengono la stessa lezione/)).toHaveLength(1);
    expect(screen.getByText(`Lezioni 6 e 7: ${MISSING}`)).toBeTruthy();
    expect(screen.getByText("Lezione 7: Una cosa nuova.")).toBeTruthy();
    // It has its own place, and a code is never shown.
    expect(document.body.textContent).not.toMatch(/Manca la trascrizione\.|code_only|guardata da vicino/);
  });

  it("is in the question too, in the words of the app where the engine has only Italian", async () => {
    const { user } = await openSheet({ jobs: [stoppedJob(stop("no_answer", "regenerate", "one_request"))], answers: { "notes.plan": planOf({ warnings }) } });
    await user.click(await button("Write from scratch…"));
    const dialog = within(await question());
    expect(await dialog.findByText(/Lessons 6 and 7 contain the same lecture/)).toBeTruthy();
    // An older engine does not say which file; a code this app does not know has only a sentence in Italian.
    expect(dialog.getByText(/A file or folder the course remembers can't be found/).textContent).toContain("This needs a closer look.");
    expect(document.body.textContent).not.toMatch(/Una cosa nuova|Non trovo/);
  });

  it("names the files in English too, and what is wrong with them", async () => {
    const row = (code: string, names: string[], why?: string) => ({ lecture_id: "STAT-L07", code, names, ...(why ? { why } : {}), reason: `In italiano: ${names.join(", ")}.` });
    const files = [row("file_missing", ["slides.pdf"]), row("file_unreadable", ["a.pdf", "b.pdf"], "damaged"), row("file_unreadable", ["c.pdf"], "closed"), row("file_unreadable", ["d.ppt"], "old_format"), row("file_unreadable", ["e.key"], "other_format"), row("part_left_out", ["Second half"])];
    const { user } = await openSheet({ jobs: [stoppedJob(stop("no_answer", "regenerate", "one_request"))], answers: { "notes.plan": planOf({ warnings: files }) } });
    await user.click(await button("Write from scratch…"));
    const said = (await within(await question()).findByText(/can't find or open “slides\.pdf”/)).textContent;
    expect(said).toContain("“a.pdf”, “b.pdf” can't be opened: damaged");
    expect(said).toContain("doesn't let MyNotes open “c.pdf”");
    expect(said).toContain("“d.ppt”: this is the old PowerPoint format");
    expect(said).toContain("“e.key”: MyNotes doesn't open this format");
    expect(said).toContain("“Second half” stays out of the notes");
    expect(said).not.toContain("italiano");
  });

  it("is not said twice when the row of the lesson says it already", async () => {
    const WHY = "Questi appunti sono già pagati, ma scritti prima che cambiasse «slide.pdf».";
    const saved = [{ batch_id: "b", lectures: ["STAT-L07"], answer_saved: true, outdated: [{ lecture_id: "STAT-L07", code: "notes_outdated", reason: WHY, files: [] }] }];
    await openSheet({ lang: "it", answers: { "notes.plan": planOf({ saved_work: saved, warnings: [{ lecture_id: "STAT-L07", code: "notes_outdated", reason: WHY }] }) } });
    expect(await screen.findAllByText(WHY)).toHaveLength(1);
  });
});

describe("a lesson in several pieces", () => {
  const LEFT = "Gli appunti della lezione 7 usano solo «Prima parte»: resta fuori «Seconda parte».";
  const left = [{ lecture_id: "STAT-L07", code: "part_left_out", reason: LEFT, recordings: ["r2"] }];

  it("says which part stays out before the notes start", async () => {
    const { run } = await openSheet({ lang: "it", answers: { "notes.plan": planOf({ warnings: left }) } });
    expect(await screen.findByText(LEFT)).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });

  it("says it in the question too, when the sheet behind did not", async () => {
    const { user } = await openSheet({ jobs: [stoppedJob(stop("no_answer", "regenerate", "one_request"))], answers: { "notes.plan": planOf({ warnings: left }) } });
    await user.click(await button("Write from scratch…"));
    expect(await within(await question()).findByText(/A recording or a text of this lesson stays out of the notes/)).toBeTruthy();
  });

  it("is written again under its new number only after a yes", async () => {
    const row = { lecture_id: "STAT-L07", code: "renumbered", was: "STAT-L05", reason: "…" };
    const { run, user } = await openSheet({ answers: { "notes.plan": planOf({ rewritten: [row] }) } });
    expect(await screen.findByText("The notes of this lesson are in the Word as Lesson 5: they are written again for the new number.")).toBeTruthy();
    await user.click(await button(/^(Generate notes|Write from scratch…)$/));
    expect(await question()).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });

  it("leads to the lesson the engine waits for, instead of a dead end", async () => {
    const said = "La lezione 7 è cambiata dopo gli ultimi appunti. Aprila e conferma da quale trascrizione scrivere.";
    const refuse = () => {
      throw new RpcError("notes.plan", RpcCode.CliError, said, { exitCode: 2, code: "LESSON_NEEDS_REVIEW" });
    };
    const { app, user } = await openSheet({ lang: "it", answers: { "notes.plan": refuse } });
    expect(await screen.findByText(said)).toBeTruthy();
    await user.click(await button("Apri la lezione"));
    await waitFor(() => expect(app.store.getState().ui.route).toMatchObject({ name: "lesson", id: "STAT-L07" }));
  });
});

describe("a run the engine refused", () => {
  const SAID = "Non hai ancora scelto l’assistente AI che scrive gli appunti: sceglilo nelle Impostazioni, poi riprova.";
  const failed = (code: string, message: string) => ({ id: "j7", method: "notes.run", params: asked, state: "FAILED", startedAt: 1795684320, finishedAt: 1795684322, exitCode: 2, error: { code: -32001, message, data: { exitCode: 2, code } } });

  it("says why, and leads to what is missing", async () => {
    const { app, user } = await openSheet({ lang: "it", jobs: [failed("AGENT_NOT_CHOSEN", SAID)] });
    expect(await screen.findByText(SAID)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeTruthy();
    await user.click(await button("Apri le Impostazioni"));
    expect(app.store.getState().ui.route).toMatchObject({ name: "settings", section: "assistant" });
  });

  it("has the engine's words also for a cause without a button of its own", async () => {
    const full = "Non c’è più spazio sul disco: libera qualche GB e riprova. Quello che era già salvato è intatto.";
    await openSheet({ lang: "it", jobs: [failed("DISK_FULL", full)] });
    expect(await screen.findByText(full)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeTruthy();
  });

  it("is known already when the setup opens without an agent", async () => {
    const refuse = () => {
      throw new RpcError("notes.plan", RpcCode.CliError, SAID, { exitCode: 2, code: "AGENT_NOT_CHOSEN" });
    };
    const { app, user } = await openSheet({ answers: { "notes.plan": refuse } });
    expect(await screen.findByText(/^You haven't chosen the AI assistant that writes the notes yet/)).toBeTruthy();
    await user.click(await button("Open Settings"));
    expect(app.store.getState().ui.route).toMatchObject({ name: "settings", section: "assistant" });
  });
});

describe("a text that may be the student's", () => {
  it("stays in the Word, and that is said before paying", async () => {
    const written = ({ lesson }: LibraryEdit) => Object.assign(lesson("STAT", 7), inWord(7));
    const plan = (raw: unknown) => planOf((raw as { regenerate?: boolean }).regenerate ? { rewritten: [{ lecture_id: "STAT-L07", code: "sources_unknown", reason: "…" }] } : { already_in_word: ["STAT-L07"], lectures: [] })(raw);
    const { user } = await openSheet({ edit: written, answers: { "notes.plan": plan } });
    await user.click(await button("Write from scratch…"));
    const dialog = within(await question());
    expect(await dialog.findByText(/can't tell its text from yours in Lesson 7: the course Word keeps it as it is/)).toBeTruthy();
    expect(dialog.queryByText(/stay until the new ones/)).toBeNull();
  });

  it("is not called an edit when the run ends", async () => {
    const data = { status: "PERSONAL_CONTENT_CONFLICT", publication: { conflicts: { "STAT-L07": [{ code: "not_ours" }] } } };
    await openSheet({ jobs: [endedJob(data)], edit: ({ lesson }) => Object.assign(lesson("STAT", 7), inWord(7)) });
    expect(await screen.findByText(/can't tell its text from yours in Lesson 7/)).toBeTruthy();
    expect(screen.queryByText(/Your edits overlap/)).toBeNull();
  });

  it("says the way out when its hidden marks are gone", async () => {
    const data = { status: "PERSONAL_CONTENT_CONFLICT", publication: { conflicts: { "STAT-L07": [{ code: "marks" }] } } };
    await openSheet({ jobs: [endedJob(data)], edit: ({ lesson }) => Object.assign(lesson("STAT", 7), inWord(7)) });
    expect(await screen.findByText(/keep one copy only, or delete it, and ask for the notes again: it's free/)).toBeTruthy();
  });
});

describe("a course Word in the way", () => {
  it("that was moved is found from the course's files", async () => {
    const { app, user } = await openSheet({ lang: "it", jobs: [stoppedJob({ ...stop("course_word_missing", "resume", "free"), ...{ can_restore: true } })] });
    expect(await button("Ripristina il Word…")).toBeTruthy();
    await user.click(await button("L'ho spostato…"));
    expect(app.store.getState().ui.route).toMatchObject({ name: "course", code: "STAT", tab: "files" });
  });

  it("that does not open can be put back from its copy, once the student has moved it", async () => {
    await openSheet({ jobs: [stoppedJob({ ...stop("course_word_unreadable", "resume", "free"), ...{ can_restore: true } })] });
    expect(await screen.findByText(/^If you can't repair it, move it away/)).toBeTruthy();
    expect(await button("Put the Word back…")).toBeTruthy();
    expect(await button("Resume")).toBeTruthy();
  });

  it("says when the allowance is back", async () => {
    await openSheet({ jobs: [stoppedJob({ ...stop("quota_exhausted", "resume", "one_request"), ...{ retry_at: "2026-11-26T15:30:00Z" } })] });
    expect(await screen.findByText(/usage limit is reached\. It comes back on .*26.*, \d\d:30\./)).toBeTruthy();
  });
});

describe("slides", () => {
  it("that changed, or that cannot be compared, are told apart: only the first are written again", async () => {
    const words = "«scansione.pdf»: il file è diverso, ma ha pagine senza testo.";
    const { run, user } = await openSheet({
      lang: "it",
      lessons: [6, 7],
      edit: ({ lesson }) => Object.assign(lesson("STAT", 6), inWord(6)),
      answers: { "notes.plan": planOf({ already_in_word: ["STAT-L06"], lectures: ["STAT-L07"], not_compared: [{ lecture_id: "STAT-L06", reason: words, files: [{ name: "scansione.pdf", change: "unsure" }] }] }) },
    });
    expect(await screen.findByText(`Lezione 6: ${words}`)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(await button("Genera da capo…"));
    expect(within(await question()).getByText(/Gli appunti che hai nel Word restano finché non arrivano i nuovi/)).toBeTruthy();
    await user.click(await within(await question()).findByRole("button", { name: "Genera da capo" }));
    await waitFor(() => expect(started(run)).toEqual([{ course: "STAT", lessons: "6", quality: "standard", regenerate: true }]));
  });

  it("are named in any language when they are why the lesson is written again", async () => {
    await openSheet({ answers: { "notes.plan": planOf({ rewritten: [{ lecture_id: "STAT-L07", code: "sources_changed", reason: "…", files: [{ name: "Lezione 7.pdf", change: "new" }] }] }) } });
    expect(await screen.findByText(/it is written again with the ones it has now\. \(Lezione 7\.pdf\)/)).toBeTruthy();
  });

  it("are added in the course's folder, and the list is read again on the way back", async () => {
    const materials: string[] = [];
    const plan = vi.fn((raw: unknown) => planOf({ status: "NEEDS_PREPARATION", lessons_needing_preparation: [{ lecture_id: "STAT-L07", code: "NOT_READ_YET", reason: "…", materials: [...materials], personal_notes: null }] })(raw));
    const { app, user } = await openSheet({ lang: "it", answers: { "notes.plan": plan } });
    expect(await screen.findByText("Nessuno trovato")).toBeTruthy();
    await user.click(await button("Aggiungi file"));
    expect(await screen.findByText(/nella cartella «Slides».+«Lezione 7 - slide\.pdf»/)).toBeTruthy();
    expect(app.store.getState().ui.route.name).not.toBe("course");
    materials.push("/srv/STAT/Slides/Lezione 7 - scorte.pdf");
    window.dispatchEvent(new Event("focus"));
    expect(await screen.findByText("Lezione 7 - scorte.pdf")).toBeTruthy();
  });
});
