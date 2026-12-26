import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import config from "../../../tests/fixtures/rpc/config.get.json";
import { dashboardWith, libraryWith, loadAll, mockApp, writtenFromText, type MockAppOptions } from "../../../tests/unit/helpers";
import { I18nProvider } from "../../i18n";
import { en } from "../../i18n/en";
import { RpcCode, RpcError } from "../../rpc/errors";
import { COURSE_PAGE_TABS, COURSE_TABS, StoreProvider, type CourseTab } from "../../state";
import { LessonPage } from "../lesson";
import { consumeImportRequest } from "../library/importRequest";
import { CoursePage } from "./CoursePage";
import { CoursesPage } from "./CoursesPage";

const NOW = "2026-11-26T09:42:00Z";
let errors: unknown[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function renderWith(node: ReactNode, scenario = "course", lang: "en" | "it" = "en", options: MockAppOptions = {}) {
  const { app, rpc } = mockApp(scenario, { now: new Date(NOW), ...options });
  await loadAll(app);
  const call = vi.spyOn(rpc, "call");
  render(
    <StoreProvider value={app}>
      <I18nProvider lang={lang}>{node}</I18nProvider>
    </StoreProvider>,
  );
  return {
    app,
    user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }),
    sent: (method: string) => call.mock.calls.filter(([name]) => name === method).map(([, params]) => params),
    toasts: () => app.store.getState().ui.toasts.map((toast) => toast.message),
  };
}

/** Primary buttons carry the `primary` variant class from Button.module.css. */
const primaries = () => document.querySelectorAll('button[class*="primary"]').length;

describe("course screens", () => {
  it("lists every course as one link card", async () => {
    await renderWith(<CoursesPage />);
    expect(await screen.findByRole("link", { name: /Statistics.*7 lessons/s })).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it.each(COURSE_TABS)("renders the %s tab with one h1, at most one primary, no React errors", async (tab: CourseTab) => {
    await renderWith(<CoursePage route={{ name: "course", code: "STAT", tab }} />);
    const onPage = COURSE_PAGE_TABS.some((page) => page === tab);
    expect(await screen.findByRole("heading", { level: 1, name: onPage ? "Statistics" : "Course settings" })).toBeTruthy();
    expect(screen.getByRole("link", { name: { lessons: "Lessons", notes: "Notes", general: "General", style: "Style", profile: "Profile", files: "Files" }[tab] }).getAttribute("aria-current")).toBe("page");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(primaries()).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });

  it("says where the course notes stand when another app wrote them, or their Word is away", async () => {
    const written = (word: string | null, date: string | null) => ({
      fixtures: libraryWith("course", ({ lessons }) => {
        for (const lesson of lessons) if (lesson.course === "STAT") Object.assign(lesson, { in_course_word: lesson.number === 2, notes_updated_at: lesson.number === 2 ? date : null, course_word: lesson.number === 2 ? word : null });
      }),
    });
    const { user, toasts } = await renderWith(<CoursePage route={{ name: "course", code: "STAT", tab: "notes" }} />, "course", "en", written("/srv/Words/Stat.docx", "2026-11-26T07:42:00Z"));
    expect(await screen.findByText(/^Updated .* · Lesson 2$/)).toBeTruthy();
    // The course is linked to no Word: the engine knows the one it made.
    expect(screen.queryByText(/has no notes file yet/)).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Show in folder" }).disabled).toBe(false);
    await user.click(screen.getByRole("button", { name: "Open in Word" }));
    await waitFor(() => expect(toasts()).toEqual([expect.stringContaining("Stat.docx")]));
    cleanup();
    await renderWith(<CoursePage route={{ name: "course", code: "STAT", tab: "notes" }} />, "course", "en", written(null, null));
    expect(await screen.findByText(/put the file back in its place/)).toBeTruthy();
    expect(screen.queryByText("No lessons added yet.")).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Open in Word" }).disabled).toBe(true);
    cleanup();
    await renderWith(<CoursesPage />, "course", "en", written(null, null));
    expect(await screen.findByRole("link", { name: /Statistics.*is not where it was/s })).toBeTruthy();
  });

  it("lists a lesson written from a text file with its notes, and nothing missing", async () => {
    const fixtures = libraryWith("course", ({ lessons }) => lessons.push(writtenFromText("STAT", 12)));
    const { user } = await renderWith(<CoursePage route={{ name: "course", code: "STAT", tab: "lessons" }} />, "course", "en", { fixtures });
    const row = (await screen.findAllByRole("link", { name: "Lesson 12" }))[0]?.closest("tr");
    expect([...(row?.querySelectorAll("td, th") ?? [])].slice(-3).map((cell) => cell.textContent)).toEqual(["—", "—", "Notes ready"]);
    await user.click(screen.getAllByRole("checkbox", { name: "Select lesson 12" })[0] as HTMLElement);
    expect(screen.getByText(/already has its notes, and no transcript to write them again from/)).toBeTruthy();
    expect(screen.queryByText(/has no transcript yet/)).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Generate/ }).disabled).toBe(true);
  });

  it("shows the copy of an update that came while the page was open", async () => {
    const copy = { backup_id: "b1", course: "STAT", reason: "before STAT-L02 publication", created_at: "20261126T093000000000Z", path: "/srv/b1.docx", source: "/srv/Stat.docx", sha256: "0", publication_state: { lessons: [] } };
    let copies: unknown[] = [];
    const { app, user } = await renderWith(<CoursePage route={{ name: "course", code: "STAT", tab: "notes" }} />, "course", "en", { answers: { "notes.history": () => ({ exitCode: 0, data: copies }) } });
    await user.click(await screen.findByRole("button", { name: /History/ }));
    expect(await screen.findByText(/^No saved copies yet/)).toBeTruthy();
    copies = [copy];
    const library = app.store.getState().library.library;
    if (!library) throw new Error("no library");
    act(() => app.actions.library.apply({ ...library, lessons: (library.lessons ?? []).map((lesson) => (lesson.course === "STAT" && lesson.number === 2 ? { ...lesson, in_course_word: true, notes_updated_at: "2026-11-26T09:30:00Z" } : lesson)) }));
    await waitFor(() => expect(screen.queryByText(/^No saved copies yet/)).toBeNull());
    expect(errors).toEqual([]);
  });

  it("opens a saved copy to read it, without restoring it", async () => {
    const copy = { backup_id: "b1", course: "STAT", reason: "before STAT-L02 publication", created_at: "20261126T093000000000Z", path: "/srv/b1.docx", source: "/srv/Stat.docx", sha256: "0", publication_state: { lessons: [] } };
    let gone = false;
    const answer = () => {
      if (gone) throw new RpcError("notes.restore", RpcCode.CliError, "Questa copia non c’è più", { exitCode: 2, code: "BACKUP_GONE" });
      return { exitCode: 0, data: { status: "COPIED", backup_id: "b1", output: "/srv/previews/STAT 2026-11-26 10.30.00.docx" } };
    };
    const { user, sent, toasts } = await renderWith(<CoursePage route={{ name: "course", code: "STAT", tab: "notes" }} />, "course", "en", { answers: { "notes.history": () => ({ exitCode: 0, data: [copy] }), "notes.restore": answer } });
    await user.click(await screen.findByRole("button", { name: /History/ }));
    await user.click(await screen.findByRole("button", { name: /^Open the copy from .+ to read it$/ }));
    await waitFor(() => expect(toasts().join()).toContain("STAT 2026-11-26 10.30.00.docx"));
    expect(sent("notes.restore")).toEqual([{ backupId: "b1", copy: true }]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    gone = true;
    await user.click(screen.getByRole("button", { name: /^Open the copy from/ }));
    await waitFor(() => expect(toasts().at(-1)).toMatch(/saved copy isn.t there any more/));
  });

  it("leads to the saved copies when the student has edited the Word since", async () => {
    const message = "Il Word del corso è cambiato dopo l’ultimo aggiornamento: non l’ho sostituito.";
    const refuse = () => {
      throw new RpcError("notes.undo", RpcCode.CliError, message, { exitCode: 2, code: "WORD_CHANGED" });
    };
    const { user } = await renderWith(<CoursePage route={{ name: "course", code: "STAT", tab: "notes" }} />, "course", "it", { answers: { "notes.undo": refuse } });
    await user.click(await screen.findByRole("button", { name: /^Annulla l'ultimo aggiornamento/ }));
    const dialog = within(await screen.findByRole("alertdialog"));
    await user.click(dialog.getByRole("button", { name: "Ripristina la versione precedente" }));
    expect(await dialog.findByText(message)).toBeTruthy();
    expect(screen.queryByText(/Chiudi il file in Word|è aperto, chiudilo/)).toBeNull();
    await user.click(dialog.getByRole("button", { name: "Apri la Cronologia" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(await screen.findByRole("dialog", { name: /^Cronologia/ })).toBeTruthy();
  });

  it("speaks Italian on the Notes tab", async () => {
    await renderWith(<CoursePage route={{ name: "course", code: "STAT", tab: "notes" }} />, "course", "it");
    expect(await screen.findByRole("button", { name: "Apri in Word" })).toBeTruthy();
    expect(screen.getByText("I tuoi appunti presi a lezione")).toBeTruthy();
  });
});

describe("Profile tab", () => {
  it("asks first how the course is, and for the exam last", async () => {
    await renderWith(<CoursePage route={{ name: "course", code: "STAT", tab: "profile" }} />, "course", "it");
    const fields = [/^Lingua delle lezioni/, /^Tipo di corso/, /^Com'è il corso\?/, /^Argomenti difficili/, /^Tipo di esame/].map((label) => screen.getByLabelText(label));
    fields.slice(1).forEach((field, index) => expect((fields[index] as HTMLElement).compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy());
  });
});

describe("notes that wait for the student", () => {
  it("are said on the Notes tab, with the way to them", async () => {
    const { app, user } = await renderWith(<CoursePage route={{ name: "course", code: "STAT", tab: "notes" }} />, "approval", "it");
    expect(await screen.findByText("1 lezione aspetta che tu la legga e la approvi. Il Word cambia solo dopo.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Vai a Oggi" }));
    expect(app.store.getState().ui.route.name).toBe("today");
  });
});

describe("a course with nothing to show yet", () => {
  const page = (tab: CourseTab) => <CoursePage route={{ name: "course", code: "STAT", tab }} />;

  it("says that it couldn't load, and loads again", async () => {
    let broken = true;
    const options: MockAppOptions = {
      fixtures: dashboardWith((dashboard) => (dashboard.courses = [])),
      answers: { "config.get": () => (broken ? Promise.reject(new RpcError("config.get", RpcCode.CliError, "down")) : undefined) },
    };
    const { user } = await renderWith(page("files"), "course", "en", options);
    expect(screen.queryByText("This course isn't set up yet.")).toBeNull();
    broken = false;
    await user.click(within(screen.getByRole("alert")).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Course settings" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Statistics settings" })).toBeTruthy();
  });

  it("offers to import when there are no lessons", async () => {
    const fixtures = { ...libraryWith("course", (library) => (library.lessons.length = 0)), ...dashboardWith((dashboard) => (dashboard.events = [])) };
    const { app, user } = await renderWith(page("lessons"), "course", "en", { fixtures });
    await user.click(screen.getByRole("button", { name: "Import a recording" }));
    expect(app.store.getState().ui.route.name).toBe("library");
    expect(consumeImportRequest()).toBe(true);
  });

  it("offers no command that cannot run on the Notes tab", async () => {
    const own = structuredClone(config) as unknown as { data: { courses: Array<{ code: string; files?: Record<string, unknown> }> } };
    delete own.data.courses.find((course) => course.code === "STAT")?.files?.personal_notes;
    const nothing = libraryWith("course", ({ lessons }) => lessons.forEach((lesson) => Object.assign(lesson, { in_course_word: false, notes_updated_at: null, course_word: null })));
    const { app, user } = await renderWith(page("notes"), "course", "en", { fixtures: { ...nothing, "config.get": own } });
    expect(screen.queryByRole("button", { name: "Undo last update" })).toBeNull();
    expect(screen.getByText("No file chosen. If you take notes in class, say where you write them.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Choose the file" }));
    expect(app.store.getState().ui.route).toMatchObject({ name: "course", code: "STAT", tab: "files" });
  });
});

describe("a course Word that is gone", () => {
  const gone = (can: boolean) =>
    libraryWith("course", ({ lessons, lesson }) => {
      for (const row of lessons) if (row.course === "STAT") Object.assign(row, { in_course_word: false, course_word: null });
      Object.assign(lesson("STAT", 6), { in_course_word: true, notes_updated_at: "2026-11-24T10:00:00Z", course_word: null, can_restore_word: can });
    });
  const notes = <CoursePage route={{ name: "course", code: "STAT", tab: "notes" }} />;

  it("is put back after a yes, and says what the engine did", async () => {
    const { user, sent } = await renderWith(notes, "course", "it", { simulate: true, fixtures: gone(true) });
    expect(await screen.findByText(/se non c'è più, MyNotes può ripristinarlo/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Ripristina il Word…" }));
    const dialog = within(await screen.findByRole("alertdialog"));
    expect(dialog.getByText(/Non costa nulla/)).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "Annulla" }));
    expect(sent("course.restoreWord")).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Ripristina il Word…" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Ripristina il Word" }));
    expect(await screen.findByText("Il Word è di nuovo al suo posto, dalla copia del 25 novembre.")).toBeTruthy();
    expect(sent("course.restoreWord")).toEqual([{ code: "STAT" }]);
  });

  it("offers nothing to put back when there is no copy", async () => {
    await renderWith(notes, "course", "en", { fixtures: gone(false) });
    expect(await screen.findByText(/put the file back in its place/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Put the Word back…" })).toBeNull();
  });

  it.each([
    ["the engine's reason", { exitCode: 2, data: { status: "NOTHING_TO_RESTORE", message: "Il Word di questo corso è in un’altra cartella." } }, "Il Word di questo corso è in un’altra cartella."],
    ["no code when there is no reason", { exitCode: 2, data: { status: "NOTHING_TO_RESTORE" } }, "Il Word non è stato ripristinato. Puoi riprovare: un file che è già al suo posto non viene mai toccato."],
  ])("shows %s when it cannot", async (_name, answer, words) => {
    const { app, rpc } = mockApp("course", { now: new Date(NOW), fixtures: gone(true), answers: { "course.restoreWord": () => ({ jobId: "r1", job: { id: "r1", method: "course.restoreWord", params: { code: "STAT" }, state: "FAILED", startedAt: 1, exitCode: 2, result: answer } }) } });
    await loadAll(app);
    vi.spyOn(rpc, "on").mockImplementation((name, listener) => {
      if (name === "job.finished") setTimeout(() => (listener as (event: unknown) => void)({ jobId: "r1", method: "course.restoreWord", state: "FAILED", exitCode: 2, result: answer }), 5);
      return () => undefined;
    });
    render(
      <StoreProvider value={app}>
        <I18nProvider lang="it">{notes}</I18nProvider>
      </StoreProvider>,
    );
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(await screen.findByRole("button", { name: "Ripristina il Word…" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Ripristina il Word" }));
    expect(await screen.findByText(words)).toBeTruthy();
    expect(document.body.textContent).not.toContain("NOTHING_TO_RESTORE");
  });
});

describe("Lessons tab", () => {
  const lessons = <CoursePage route={{ name: "course", code: "STAT", tab: "lessons" }} />;
  const hrefs = () => within(screen.getByRole("table")).getAllByRole("link").map((link) => link.getAttribute("href"));
  const pick = (user: ReturnType<typeof userEvent.setup>, number: number) => user.click(screen.getByRole("checkbox", { name: `Select lesson ${number}` }));

  it("gives each row its own lesson, even with the same number twice", async () => {
    const fixtures = libraryWith("course", ({ lessons, lesson }) => lessons.push({ ...lesson("STAT", 5), id: "lesson-twin", title: "Extra session", recording_ids: [], transcript_ids: [], event_ids: [] }));
    const { app } = await renderWith(lessons, "course", "en", { fixtures });
    const ids = (app.store.getState().library.library?.lessons ?? []).filter((lesson) => lesson.course === "STAT").map((lesson) => `#/lessons/${lesson.id}`);
    expect(ids).toContain("#/lessons/lesson-twin");
    expect(hrefs().toSorted()).toEqual(ids.toSorted());
  });

  it("knows a transcribed lesson when no library folder is set", async () => {
    // What the engine answers then: the recording is done, and no transcript is listed anywhere.
    const fixtures = libraryWith("course", (library) => {
      library.transcripts.length = 0;
      for (const lesson of library.lessons) lesson.transcript_ids = [];
    });
    const { user } = await renderWith(lessons, "course", "en", { fixtures });
    await pick(user, 5);
    expect(screen.queryByText(/no transcript yet/)).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Generate notes for 1 lesson" }).disabled).toBe(false);
  });

  it("leaves out the lessons the engine would refuse, and says why", async () => {
    const fixtures = libraryWith("course", ({ lesson }) => {
      lesson("STAT", 5).revision_required = true;
      lesson("STAT", 4).number = null;
    });
    const { user } = await renderWith(lessons, "course", "en", { fixtures });
    await pick(user, 5);
    const generate = () => screen.getByRole<HTMLButtonElement>("button", { name: /^Generate notes for/ });
    expect(generate().disabled).toBe(true);
    await pick(user, 6);
    expect([generate().disabled, generate().textContent]).toEqual([false, "Generate notes for 1 lesson"]);
    expect(screen.getByText("1 selected lesson needs you to confirm its files: open it first. It's left out.")).toBeTruthy();
    await user.click(generate());
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("heading", { level: 2 }).textContent).toMatch(/Lesson 6/);
  });
});

describe("the lessons without notes", () => {
  const lessons = <CoursePage route={{ name: "course", code: "STAT", tab: "lessons" }} />;
  const button = () => screen.queryByRole("button", { name: /^Crea gli appunti che mancano/ });
  /** STAT 1 to 6 are transcribed, 7 is only recorded; the notes of 1, 2 and 3 are in the Word. */
  const some = (edit: (lesson: (number: number) => Record<string, unknown>) => void = () => undefined) =>
    libraryWith("course", ({ lessons: rows, lesson }) => {
      for (const row of rows) if (row.course === "STAT") Object.assign(row, { in_course_word: (row.number ?? 0) <= 3, notes_updated_at: null, course_word: (row.number ?? 0) <= 3 ? "/srv/Words/Stat.docx" : null });
      edit((number) => lesson("STAT", number));
    });
  const noJobs = { "job.list": { jobs: [] } };

  it("opens the sheet with those lessons chosen, and starts nothing", async () => {
    const { user, sent } = await renderWith(lessons, "course", "it", { fixtures: { ...some(), ...noJobs } });
    await user.click(await screen.findByRole("button", { name: "Crea gli appunti che mancano (3)" }));
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("heading", { level: 2 }).textContent).toMatch(/4.*6/);
    await waitFor(() => expect(sent("notes.plan")).toEqual([{ course: "STAT", lessons: "4,5,6" }]));
    expect(sent("notes.publish")).toEqual([]);
    expect(sent("lesson.process")).toEqual([]);
  });

  it("leaves out what is hidden, has to be confirmed or has no transcript", async () => {
    await renderWith(lessons, "course", "it", {
      fixtures: {
        ...some((lesson) => {
          lesson(4).hidden = true;
          lesson(5).revision_required = true;
        }),
        ...noJobs,
      },
    });
    expect((await screen.findByRole("button", { name: /^Crea gli appunti che mancano/ })).textContent).toBe("Crea gli appunti che mancano (1)");
  });

  it("is not there when nothing is missing, and gives way to the lessons picked by hand", async () => {
    const all = some((lesson) => [4, 5, 6].forEach((number) => Object.assign(lesson(number), { in_course_word: true, course_word: "/srv/Words/Stat.docx" })));
    await renderWith(lessons, "course", "it", { fixtures: { ...all, ...noJobs } });
    expect(await screen.findByRole("table")).toBeTruthy();
    expect(button()).toBeNull();
    cleanup();

    const { user } = await renderWith(lessons, "course", "it", { fixtures: { ...some(), ...noJobs } });
    await user.click(await screen.findByRole("checkbox", { name: "Seleziona la lezione 5" }));
    expect(button()).toBeNull();
    expect(primaries()).toBe(1);
  });
});

describe("Files tab", () => {
  const files = <CoursePage route={{ name: "course", code: "STAT", tab: "files" }} />;
  const PATH = "~/Documents/University/Statistics";
  const notebook = (name: string) => `${PATH}/${name}.docx`;

  it("sends the notebook the student chose, and only then says connected", async () => {
    const { user, sent, toasts } = await renderWith(files, "files-selection");
    await user.click(await screen.findByRole("button", { name: "Change the course folder" }));
    await user.click(await screen.findByRole("radio", { name: /Esercizi svolti/ }));
    await user.click(screen.getByRole("button", { name: "Use this folder" }));
    await waitFor(() => expect(toasts()).toEqual(["Course folder connected."]));
    expect(sent("course.link")).toEqual([
      { code: "STAT", path: PATH, dryRun: true },
      { code: "STAT", path: PATH, notesFile: notebook("Esercizi svolti") },
    ]);
  });

  it("asks the next question instead of saying connected", async () => {
    const asks = (ambiguities: Record<string, string[]>) => ({ exitCode: 1, data: { status: "NEEDS_SELECTION", course: "STAT", saved: false, ambiguities } });
    const answers = {
      "course.link": (params: unknown) => {
        const { notes, notesFile } = params as { notes?: string; notesFile?: string };
        if (!notes) return asks({ personal_notes: [`${PATH}/Notes`, `${PATH}/Old notes`] });
        if (!notesFile) return asks({ notes_file: [notebook("Notes/a"), notebook("Notes/b")] });
        return { exitCode: 0, data: { status: "LINKED", course: "STAT", saved: true } };
      },
    };
    const { user, sent, toasts } = await renderWith(files, "course", "en", { answers });
    await user.click(await screen.findByRole("button", { name: "Change the course folder" }));
    await user.click(await screen.findByRole("button", { name: "Use this folder" }));
    expect(await screen.findByRole("radio", { name: /^b\.docx/ })).toBeTruthy();
    expect(toasts()).toEqual([]);
    await user.click(screen.getByRole("radio", { name: /^b\.docx/ }));
    await user.click(screen.getByRole("button", { name: "Use this folder" }));
    await waitFor(() => expect(toasts()).toEqual(["Course folder connected."]));
    expect(sent("course.link").at(-1)).toEqual({ code: "STAT", path: PATH, notes: `${PATH}/Notes`, notesFile: notebook("Notes/b") });
  });

  it("lets the student say which copy of the course Word is the right one, and picks none", async () => {
    const copies = [`${PATH}/Handouts/STAT.docx`, `${PATH}/Old/STAT.docx`];
    const said = `Il Word del corso è in questa posizione: ${copies[1]}. MyNotes usa questo.`;
    const answers = {
      "course.link": (params: unknown) =>
        (params as { handoutFile?: string }).handoutFile
          ? { exitCode: 0, data: { status: "LINKED", saved: true, course_word: { status: "RELINKED", path: copies[1], edited_since: false, also_here: [], message: said } } }
          : { exitCode: 1, data: { status: "NEEDS_SELECTION", saved: false, ambiguities: { handout_file: copies }, course_word: { status: "NEEDS_SELECTION", path: null, message: "In questa cartella ci sono più copie del Word del corso: scegli quale usare." } } },
    };
    const { user, sent, toasts } = await renderWith(files, "course", "it", { answers });
    await user.click(await screen.findByRole("button", { name: "Cambia la cartella del corso" }));
    expect(await screen.findByText("In questa cartella ci sono più copie del Word del corso: scegli quale usare.")).toBeTruthy();
    const connect = screen.getByRole<HTMLButtonElement>("button", { name: "Usa questa cartella" });
    expect(connect.disabled).toBe(true);
    await user.click(screen.getByRole("radio", { name: /Old/ }));
    await user.click(connect);
    await waitFor(() => expect(toasts()).toEqual([`Cartella del corso collegata. ${said}`]));
    expect(sent("course.link").at(-1)).toEqual({ code: "STAT", path: PATH, handoutFile: copies[1] });
  });

  it("says that the course Word is not there, and offers to put it back", async () => {
    const data = { saved: true, course_word: { status: "MISSING", path: `${PATH}/STAT.docx`, previous: "/old/STAT.docx", message: "In questa cartella non trovo il Word del corso." } };
    const answers = { "course.link": (params: unknown) => ({ exitCode: 0, data: { ...data, status: (params as { dryRun?: boolean }).dryRun ? "READY" : "LINKED" } }) };
    const fixtures = libraryWith("course", ({ lesson }) => Object.assign(lesson("STAT", 6), { in_course_word: true, notes_updated_at: "2026-11-24T10:00:00Z", course_word: null, can_restore_word: true }));
    const { user } = await renderWith(files, "course", "en", { answers, fixtures });
    await user.click(await screen.findByRole("button", { name: "Change the course folder" }));
    expect(await screen.findByText("The course Word isn't in this folder.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Use this folder" }));
    await user.click(await screen.findByRole("button", { name: "Put the Word back…" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
  });

  const MINE = { materials: "~/Documents/MyNotes/Statistics/Slides" };

  it("changes the recordings alone, and says whose they are", async () => {
    const { app, user, sent, toasts } = await renderWith(files, "course", "it");
    await user.click(await screen.findByRole("button", { name: "Cambia la cartella delle registrazioni" }));
    expect(await screen.findByText(/^12 registrazioni: 5 di questo corso, 6 di altri corsi, 1 da assegnare in Raccolta\. .*«Statistics 3\.m4a»/)).toBeTruthy();
    expect(screen.getByText("Il resto non cambia.")).toBeTruthy();
    // Only what changes is listed: the Word and the notes stay as they are.
    expect(screen.queryByText(/^Word del corso: /)).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    const folder = "~/Documents/University/Recordings";
    expect(sent("course.link")).toEqual([{ code: "STAT", path: MINE.materials, dryRun: true, recordings: folder }]);
    await user.click(screen.getByRole("button", { name: "Usa questa cartella" }));
    await waitFor(() => expect(toasts()).toEqual(["Cartella delle registrazioni collegata."]));
    expect(sent("course.link").at(-1)).toEqual({ code: "STAT", path: MINE.materials, recordings: folder });
    expect(await screen.findByText(folder)).toBeTruthy();
    act(() => app.store.getState().ui.toasts[0]?.action?.run());
    expect(app.store.getState().ui.route).toMatchObject({ name: "library", unassigned: true });
  });

  it("takes the student's word that a folder is all of this course", async () => {
    const answers = {
      "course.link": (params: unknown) => {
        const { recordingsOf, dryRun } = params as { recordingsOf?: string; dryRun?: boolean };
        const whole = recordingsOf === "course";
        const recordings_found = { folder: "~/Audio", total: 4, by_course: { STAT: whole ? 4 : 1 }, unknown: whole ? 0 : 3, whole };
        return { exitCode: 0, data: { status: dryRun ? "READY" : "LINKED", saved: !dryRun, recordings_found, connections: { materials: MINE.materials, recordings: "~/Audio" } } };
      },
    };
    const { user, sent } = await renderWith(files, "course", "it", { answers });
    await user.click(await screen.findByRole("button", { name: "Cambia la cartella delle registrazioni" }));
    const all = () => screen.findByRole("switch", { name: "Sono tutte di Statistics" });
    expect((await all()).getAttribute("aria-checked")).toBe("false");
    await user.click(await all());
    expect(await screen.findByText(/^4 registrazioni: 4 di questo corso/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Usa questa cartella" }));
    await waitFor(() => expect(sent("course.link").at(-1)).toMatchObject({ code: "STAT", recordingsOf: "course" }));
    expect(sent("course.link").at(-1)).not.toHaveProperty("dryRun");
  });

  it("never says that a folder of files it cannot read is empty", async () => {
    const recordings_found = { folder: "~/Audio", total: 0, by_course: {}, unknown: 0, unsupported: { ".dss": 2, ".dvf": 1 } };
    const answers = { "course.link": () => ({ exitCode: 0, data: { status: "READY", saved: false, recordings_found, connections: { materials: MINE.materials, recordings: "~/Audio" } } }) };
    const { user } = await renderWith(files, "course", "it", { answers });
    await user.click(await screen.findByRole("button", { name: "Cambia la cartella delle registrazioni" }));
    expect(await screen.findByText("MyNotes non legge 3 file audio di questa cartella (.dss, .dvf): convertili in M4A o MP3.")).toBeTruthy();
    expect(screen.queryByText(/non ci sono ancora registrazioni/)).toBeNull();
  });

  it("goes on in a Word the student has, and says where the lessons written so far stay", async () => {
    const { user, sent, toasts } = await renderWith(files, "course", "it");
    await user.click(await screen.findByRole("button", { name: "Cambia il Word del corso" }));
    expect(await screen.findByText(/^Le nuove lezioni si aggiungono in fondo a «Dispensa di Statistica\.docx»/)).toBeTruthy();
    expect(screen.getByText("Le lezioni già scritte restano nel Word di prima, «STAT_COURSE_NOTES.docx»: non vengono copiate in questo.")).toBeTruthy();
    expect(sent("course.link").every((params) => (params as { dryRun?: boolean }).dryRun)).toBe(true);
    await user.click(screen.getByRole("button", { name: "Annulla" }));
    expect(screen.queryByText("Controlla prima di salvare")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Cambia il Word del corso" }));
    await user.click(await screen.findByRole("button", { name: "Continua in questo Word" }));
    await waitFor(() => expect(toasts()).toEqual(["Fatto: le prossime lezioni vanno in questo Word."]));
    expect(sent("course.link").at(-1)).toEqual({ code: "STAT", path: MINE.materials, handoutFile: "~/Documents/University/Dispensa di Statistica.docx" });
  });

  it.each([
    ["en", "Change the course Word", "Go on in this Word", "“Dispensa di Statistica.docx” seems open: close it before MyNotes adds notes to it."],
    ["it", "Cambia il Word del corso", "Continua in questo Word", "«Dispensa di Statistica.docx» sembra aperto: chiudilo prima che MyNotes ci aggiunga gli appunti."],
  ] as const)("links a Word that is open, and says to close it until it is closed (%s)", async (lang, change, go, words) => {
    let open = false;
    const { app, rpc } = mockApp("course", { now: new Date(NOW) });
    const call = rpc.call.bind(rpc);
    vi.spyOn(rpc, "call").mockImplementation((async (method: "config.get", params: undefined) => {
      const answer = await call(method, params);
      return method === "config.get" ? { ...answer, data: { ...answer.data, courseWordOpen: { STAT: open } } } : answer;
    }) as typeof rpc.call);
    await loadAll(app);
    render(
      <StoreProvider value={app}>
        <I18nProvider lang={lang}>{files}</I18nProvider>
      </StoreProvider>,
    );
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(await screen.findByRole("button", { name: change }));
    expect(screen.queryByText(words)).toBeNull();
    open = true;
    await user.click(await screen.findByRole("button", { name: go }));
    expect(await screen.findByText(words)).toBeTruthy();
    expect(app.store.getState().ui.toasts).toHaveLength(1); // Linked as always.
    open = false;
    act(() => void window.dispatchEvent(new Event("focus"))); // Back from Word, where it was closed.
    await waitFor(() => expect(screen.queryByText(words)).toBeNull());
  });

  it("changes the file of the student's own notes alone", async () => {
    const { user, sent, toasts } = await renderWith(files, "course", "en");
    await user.click(await screen.findByRole("button", { name: "Change the file of your notes" }));
    expect(await screen.findByText("Your own class notes: Appunti a mano.docx")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Use this file" }));
    await waitFor(() => expect(toasts()).toEqual(["File of your notes connected."]));
    expect(sent("course.link").at(-1)).toEqual({ code: "STAT", path: MINE.materials, notesFile: "~/Documents/University/Statistics/Appunti a mano.docx" });
  });

  it("asks for the course folder first when there is none", async () => {
    const own = structuredClone(config) as unknown as { data: { courses: Array<{ code: string; folders?: unknown; files?: unknown }> } };
    Object.assign(own.data.courses.find((course) => course.code === "STAT") ?? {}, { folders: {}, files: {} });
    await renderWith(files, "course", "en", { fixtures: { "config.get": own } });
    expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Choose the course folder" })).disabled).toBe(false);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Choose the recordings folder" }).disabled).toBe(true);
    expect(screen.getAllByText("Choose the course folder first.")).toHaveLength(3);
  });

  it("offers no link when the engine has nothing to ask", async () => {
    const answers = { "course.link": () => ({ exitCode: 1, data: { status: "NEEDS_SELECTION", saved: false, ambiguities: {}, inventory: { warnings: ["too many files"] } } }) };
    const { user } = await renderWith(files, "course", "en", { answers });
    await user.click(await screen.findByRole("button", { name: "Change the course folder" }));
    expect(await screen.findByText(/^MyNotes can't link this folder/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Use this folder" }).disabled).toBe(true);
  });
});

describe("lesson screen", () => {
  it.each([
    ["generate", "STAT-L07", "Generate notes"],
    ["default", "STAT-L07", null],
    ["default", "STAT-L08", null],
    ["course", "MICRO-L03", "Open in Word"],
    ["course", "CORPFIN-L02", "Use this recording"],
  ])("%s %s shows its one primary action", async (scenario, id, primary) => {
    await renderWith(<LessonPage route={{ name: "lesson", id }} />, scenario);
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (primary) expect(screen.getByRole("button", { name: primary })).toBeTruthy();
    expect(primaries()).toBe(primary ? 1 : 0);
    expect(errors).toEqual([]);
  });
});

describe("the sample of the style", () => {
  it("says that it saves the changes first, and keeps them when the sample does not come out", async () => {
    const { user, sent, toasts } = await renderWith(<CoursePage route={{ name: "course", code: "STAT", tab: "style" }} />, "course", "en", {
      answers: {
        "style.preview": () => {
          throw new Error("no sample");
        },
      },
    });
    expect(await screen.findByRole("button", { name: "Open sample in Word" })).toBeTruthy();
    await user.click(screen.getAllByRole("radio").find((radio) => radio.getAttribute("aria-checked") === "false") as HTMLElement);
    expect(sent("course.edit")).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Save and open sample in Word" }));
    // Beside the button, until the next try: a notice would go away by itself.
    expect((await screen.findByRole("alert")).textContent).toBe(en.courses.style.sampleError);
    expect(toasts()).toEqual([]);
    expect(sent("course.edit")).toHaveLength(1);
    expect(await screen.findByRole("button", { name: "Open sample in Word" })).toBeTruthy();
  });
});

describe("a save that failed", () => {
  const down = () => {
    throw new Error("connection closed");
  };

  it("stays over the button of the profile, with what was written, until the next try", async () => {
    let works = false;
    const { user, toasts } = await renderWith(<CoursePage route={{ name: "course", code: "STAT", tab: "profile" }} />, "course", "en", {
      answers: { "course.edit": () => (works ? undefined : down()) },
    });
    const context = await screen.findByRole("textbox", { name: /What is the course like/ });
    await user.clear(context);
    await user.type(context, "Tables.");
    await user.click(screen.getByRole("button", { name: en.courses.profile.save }));
    expect((await screen.findByRole("alert")).textContent).toBe(en.courses.profile.saveError);
    expect((context as HTMLTextAreaElement).value).toBe("Tables.");
    expect(toasts()).toEqual([]);
    works = true;
    await user.click(screen.getByRole("button", { name: en.courses.profile.save }));
    await waitFor(() => expect(toasts()).toEqual([en.courses.profile.saved]));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is said with the proposal of the Files tab, which stays to be tried again", async () => {
    const { user, toasts } = await renderWith(<CoursePage route={{ name: "course", code: "STAT", tab: "files" }} />, "course", "en", {
      answers: { "course.link": (params) => ((params as { dryRun?: boolean }).dryRun ? undefined : down()) },
    });
    await user.click(await screen.findByRole("button", { name: "Change the file of your notes" }));
    await user.click(await screen.findByRole("button", { name: "Use this file" }));
    expect((await screen.findByRole("alert")).textContent).toBe(en.courses.files.connectError);
    expect(screen.getByRole("button", { name: "Use this file" })).toBeTruthy();
    expect(toasts()).toEqual([]);
  });
});

describe("the settings of a course", () => {
  const page = (tab: CourseTab) => <CoursePage route={{ name: "course", code: "STAT", tab }} />;
  const more = () => screen.findByRole("button", { name: "More for Statistics" });
  const offered = () => within(screen.getByRole("menu")).getAllByRole("menuitem").map((item) => item.textContent);
  const stored = async (app: Awaited<ReturnType<typeof renderWith>>["app"]) => {
    await act(() => app.actions.config.refresh());
    return app.store.getState().config.config?.courses?.find((course) => course.code === "STAT");
  };

  it("are behind the ⋯ next to the title: the page itself has Lessons and Notes", async () => {
    const { app, user, toasts } = await renderWith(page("lessons"));
    const tabs = within(await screen.findByRole("navigation", { name: "Statistics sections" }));
    expect(tabs.getAllByRole("link").map((link) => link.textContent)).toEqual(["Lessons", "Notes"]);

    await user.click(await more());
    expect(offered()).toEqual(["Course settings", "Open the Word", "Open the folder"]);
    await user.click(screen.getByRole("menuitem", { name: "Open the folder" }));
    await waitFor(() => expect(toasts()).toEqual([expect.stringContaining("Slides")]));

    await user.click(await more());
    await user.click(screen.getByRole("menuitem", { name: "Course settings" }));
    expect(app.store.getState().ui.route).toEqual({ name: "course", code: "STAT", tab: "general" });
  });

  it("does not offer a Word or a folder that are not there", async () => {
    const gone = { ...config.data, courseWordExists: { STAT: false }, courseFolderExists: { STAT: false } };
    const fixtures = libraryWith("course", ({ lessons }) => {
      for (const lesson of lessons) if (lesson.course === "STAT") Object.assign(lesson, { in_course_word: false, course_word: null });
    });
    const { user } = await renderWith(page("lessons"), "course", "en", { fixtures, answers: { "config.get": () => ({ exitCode: 0, data: gone }) } });
    await user.click(await more());
    expect(offered()).toEqual(["Course settings"]);
  });

  it("are a section of their own, with a way back to the course", async () => {
    await renderWith(page("general"));
    expect((await screen.findByRole("link", { name: "Back to the course" })).getAttribute("href")).toBe("#/courses/STAT/lessons");
    const tabs = within(screen.getByRole("navigation", { name: "Statistics settings" }));
    expect(tabs.getAllByRole("link").map((link) => link.textContent)).toEqual(["General", "Style", "Profile", "Files"]);
    expect(screen.queryByRole("button", { name: "More for Statistics" })).toBeNull();
  });

  it("saves only what changed, keeps the old name as a word of the calendar, and reads the calendar again", async () => {
    const { app, user, sent, toasts } = await renderWith(page("general"));
    const name = await screen.findByRole<HTMLInputElement>("textbox", { name: /^Course name/ });
    expect(screen.getByText(/the code \(STAT\), the folders and the Word stay the same/)).toBeTruthy();
    const words = screen.getByRole("textbox", { name: /^Words that recognize it/ });
    await user.type(words, "stat{Enter}"); // The code counts already: it is not added.
    await user.type(words, "Stats 1{Enter}");
    await user.clear(name);
    await user.type(name, "Probability");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toasts()).toContain("Course saved."));
    expect(sent("course.edit")).toEqual([{ code: "STAT", course: { name: "Probability", aliases: ["Stats 1"] }, expectedRevision: expect.stringMatching(/./) as string }]);
    await waitFor(() => expect(sent("capture.sync")).toHaveLength(1));
    // What the engine added with the new name shows at once.
    expect(await screen.findByRole("button", { name: en.common.removeTag("Statistics") })).toBeTruthy();
    expect(await stored(app)).toMatchObject({ name: "Probability", aliases: ["Stats 1", "Statistics"] });
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
    expect(errors).toEqual([]);
  });

  it("does not save a course without a name", async () => {
    const { user, sent } = await renderWith(page("general"));
    await user.clear(await screen.findByRole("textbox", { name: /^Course name/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe(en.courses.general.nameError);
    expect(sent("course.edit")).toEqual([]);
  });
});
