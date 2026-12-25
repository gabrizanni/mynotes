/** The two pages about files in the first setup: every answer reaches the engine, which remembers none, in one call. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadAll, mockApp, type Answers } from "../../../../tests/unit/helpers";
import { I18nProvider, type Lang } from "../../../i18n";
import { RpcCode, RpcError } from "../../../rpc/errors";
import { StoreProvider, useAppState } from "../../../state";
import type { FilesDraft } from "../files";
import { DEFAULT_STYLE, defaultCourse, EMPTY_RECORD, type OnboardingRecord } from "../model";
import { OnboardingWindow } from "../OnboardingWindow";
import { browserStorage, loadRecord, saveRecord } from "../storage";

const PATH = "/srv/courses/Statistics";
const OWN = "~/Documents/MyNotes/ECONO";
/** Answered up to the files: the window adds the course as soon as it opens. */
const NEW: OnboardingRecord = { ...EMPTY_RECORD, language: null, provider: "claude", course: { ...defaultCourse("en"), name: "Econometrics" }, style: DEFAULT_STYLE, marks: { course: "done", style: "done" } };
/** A course of before: its notes and its Word are the ones in its settings. */
const THERE: OnboardingRecord = { ...EMPTY_RECORD, provider: "claude", courseCode: "STAT", marks: { course: "done", style: "done" } };

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function Window() {
  const route = useAppState((state) => state.ui.route);
  return route.name === "welcome" ? <OnboardingWindow route={route} /> : null;
}

async function open(record: OnboardingRecord, { lang = "en", answers = {}, folder = null }: { lang?: Lang; answers?: Answers; folder?: FilesDraft | null } = {}) {
  saveRecord(window.localStorage, { ...record, folder });
  const { app, rpc } = mockApp("generate", { answers });
  app.actions.ui.setLang(lang);
  app.actions.ui.navigate({ name: "welcome", step: "files" });
  await loadAll(app);
  const call = vi.spyOn(rpc, "call");
  render(
    <StoreProvider value={app}>
      <I18nProvider lang={lang}>
        <Window />
      </I18nProvider>
    </StoreProvider>,
  );
  await screen.findByRole("heading", { level: 1, name: lang === "it" ? "Dove sono i file del corso?" : "Where are your course files?" });
  const links = () => call.mock.calls.filter(([method]) => method === "course.link").map(([, params]) => params as { dryRun?: boolean });
  const user = userEvent.setup();
  const next = async () => {
    const button = () => screen.getByRole<HTMLButtonElement>("button", { name: lang === "it" ? "Continua" : "Continue" });
    await waitFor(() => expect(button().disabled).toBe(false));
    await user.click(button());
  };
  return {
    user,
    next,
    asked: () => links().at(-1),
    linked: () => links().filter((params) => !params.dryRun),
    pick: async (name: string | RegExp) => user.click(await screen.findByRole("radio", { name })),
    step: () => {
      const route = app.store.getState().ui.route;
      return route.name === "welcome" ? route.step : null;
    },
  };
}

const checked = (name: string | RegExp) => screen.getByRole("radio", { name }).getAttribute("aria-checked");

/** What the engine answers about a folder, with `files` in it. */
const folderWith = (files: Record<string, string[]>, more: object = {}) => (params: unknown) => ({
  exitCode: 0,
  data: { status: (params as { dryRun?: boolean }).dryRun ? "READY" : "LINKED", inventory: { file_counts: { materials: 2 }, files }, ...more },
});

describe("a new course", () => {
  it("goes on with nothing chosen, and links nothing", async () => {
    const page = await open(NEW);
    expect(checked(/^MyNotes records them/)).toBe("true");
    expect(checked(/^None for now/)).toBe("true");
    await page.next();
    expect(await screen.findByRole("heading", { name: "Where do the notes go?" })).toBeTruthy();
    expect(checked(/^A new Word.*ECONO_COURSE_NOTES\.docx/)).toBe("true");
    expect(checked(/^Add them to the Word right away/)).toBe("true");
    await page.next();
    expect([page.step(), page.asked()]).toEqual(["schedule", undefined]);
    expect(loadRecord(browserStorage()).marks).toMatchObject({ files: "done", word: "done" });
  });

  it("without a folder, still takes the recordings from another one and goes on in a Word of before", async () => {
    const page = await open(NEW);
    await page.pick(/^I already have them/);
    await page.next();
    expect((await screen.findByRole("alert")).textContent).toContain("Choose the recordings folder");
    await page.user.click(screen.getByRole("button", { name: "Choose the recordings folder" }));
    const owners = await screen.findByRole("list", { name: "Whose the recordings are" });
    expect(within(owners).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["5 of Econometrics", "6 of other courses", "1 to assign"]);
    await page.next();

    await page.pick(/^A Word I already have/);
    await page.next();
    expect((await screen.findByRole("alert")).textContent).toContain("Choose the Word to go on with");
    await page.user.click(screen.getByRole("button", { name: "Choose the Word" }));
    expect(await screen.findByText(/^New lessons are added at the end of “My notes\.docx”/)).toBeTruthy();
    await page.pick(/^Let me read them first/);
    expect(page.linked()).toEqual([]);
    await page.next();
    await waitFor(() => expect(page.step()).toBe("schedule"));
    expect(page.linked()).toEqual([
      { code: "ECONO", path: `${OWN}/Materials`, recordings: "~/Documents/University/Recordings", notesFile: `${OWN}/Personal Notes/Appunti personali.docx`, handoutFile: "~/Documents/University/My notes.docx", publicationMode: "review" },
    ]);
  });

  it("uses what is in the folder: recordings, own notes and the Word each have their place", async () => {
    const files = { recordings: [`${PATH}/Audio/1.m4a`], personal_notes: ["a", "b", "c", "d", "e", "f"].map((name) => `${PATH}/${name}.docx`) };
    const page = await open(NEW, { folder: { path: PATH, reviewFirst: false }, answers: { "course.link": folderWith(files) } });
    expect(await screen.findByText("2 slides and PDFs found.")).toBeTruthy();
    expect(checked(/^I already have them/)).toBe("true");
    // A long list does not fill the page, and the file is one key away.
    expect(screen.queryByRole("radio", { name: "f.docx" })).toBeNull();
    await page.user.click(screen.getByRole("button", { name: "Show 2 more files" }));
    await page.pick("f.docx");
    await page.next();
    await page.pick(/^A Word I already have/);
    expect(screen.queryByRole("radio", { name: "f.docx" })).toBeNull();
    await page.pick("b.docx");
    await page.next();
    await waitFor(() => expect(page.linked()).toEqual([{ code: "ECONO", path: PATH, recordings: `${PATH}/Audio`, notesFile: `${PATH}/f.docx`, handoutFile: `${PATH}/b.docx`, publicationMode: "automatic" }]));
  });

  it("never says of a folder whose recordings are in the one before", async () => {
    let answer = () => {};
    const page = await open(NEW, {
      folder: { path: "", reviewFirst: false, recordings: "/srv/All" },
      answers: {
        "course.link": (params) => {
          const { recordings: folder } = params as { recordings: string };
          const found = folderWith({}, { recordings_found: { folder, total: 2, by_course: { ECONO: folder === "/srv/All" ? 1 : 2 }, unknown: folder === "/srv/All" ? 1 : 0 } })(params);
          return folder === "/srv/All" ? found : new Promise((resolve) => (answer = () => resolve(found)));
        },
      },
    });
    expect(await screen.findByText("1 to assign")).toBeTruthy();
    const row = screen.getByText("srv/All").closest("div");
    await page.user.click(within(row as HTMLElement).getByRole("button", { name: "Change folder" }));
    await waitFor(() => expect(screen.queryByText("1 to assign")).toBeNull());
    answer();
    expect(await screen.findByText("2 of Econometrics")).toBeTruthy();
  });

  it("lets the student say that a folder is all of this course, and forgets it with another folder", async () => {
    const page = await open(NEW, {
      folder: { path: "", reviewFirst: false, recordings: "/srv/All" },
      answers: {
        "course.link": (params) => {
          const { recordings: folder, recordingsOf } = params as { recordings: string; recordingsOf?: string };
          const whole = recordingsOf === "course";
          return folderWith({}, { recordings_found: { folder, total: 4, by_course: { ECONO: whole ? 3 : 0, STAT: 1 }, unknown: whole ? 0 : 3, whole } })(params);
        },
      },
    });
    const all = () => screen.findByRole("switch", { name: "They are all of Econometrics" });
    expect((await all()).getAttribute("aria-checked")).toBe("false");
    await page.user.click(await all());
    expect(await screen.findByText("3 of Econometrics")).toBeTruthy();
    expect(screen.queryByText("3 to assign")).toBeNull();
    expect((await all()).getAttribute("aria-checked")).toBe("true");
    await page.user.click(within(screen.getByText("srv/All").closest("div") as HTMLElement).getByRole("button", { name: "Change folder" }));
    expect(await screen.findByText("3 to assign")).toBeTruthy();
    expect((await all()).getAttribute("aria-checked")).toBe("false");
    await page.user.click(await all());
    await screen.findByText("3 of Econometrics");
    await page.next();
    await page.next();
    await waitFor(() => expect(page.linked()).toEqual([expect.objectContaining({ recordingsOf: "course" })]));
  });

  it("does not offer it where every recording has its course, or where other courses keep theirs", async () => {
    const found = (more: object) => ({ "course.link": folderWith({}, { recordings_found: { folder: "/srv/All", total: 4, by_course: { STAT: 1 }, unknown: 3, ...more } }) });
    await open(NEW, { folder: { path: "", reviewFirst: false, recordings: "/srv/All" }, answers: found({ shared: true }) });
    expect(await screen.findByText("3 to assign")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: /^They are all of/ })).toBeNull();
  });

  it("asks again about a folder that was put right, and until then counts nothing in it", async () => {
    let closed = true;
    const page = await open(NEW, {
      folder: { path: "", reviewFirst: false, recordings: "/srv/All" },
      answers: {
        "course.link": (params) => {
          const { recordings: folder } = params as { recordings: string };
          if (folder !== "/srv/All" && closed) return Promise.reject(new RpcError("course.link", RpcCode.CliError, "Non posso leggere.", { exitCode: 2, code: "NO_PERMISSION" }));
          return folderWith({}, { recordings_found: { folder, total: 1, by_course: {}, unknown: folder === "/srv/All" ? 1 : 3 } })(params);
        },
      },
    });
    expect(await screen.findByText("1 to assign")).toBeTruthy();
    await page.user.click(within(screen.getByText("srv/All").closest("div") as HTMLElement).getByRole("button", { name: "Change folder" }));
    expect(await screen.findByText(/^MyNotes can't read or write/)).toBeTruthy();
    expect(screen.queryByText("1 to assign")).toBeNull();
    closed = false;
    await page.next();
    expect(await screen.findByText("3 to assign")).toBeTruthy();
    expect(page.step()).toBe("files");
    await page.next();
    await waitFor(() => expect(page.step()).toBe("word"));
  });

  it("proposes the only Word there is, and can go back to a new one", async () => {
    const page = await open(NEW, { folder: { path: PATH, reviewFirst: false }, answers: { "course.link": folderWith({ personal_notes: [`${PATH}/Old.docx`] }) } });
    await page.next();
    await page.pick(/^A Word I already have/);
    await waitFor(() => expect(checked("Old.docx")).toBe("true"));
    await page.pick(/^A new Word/);
    expect(screen.queryByRole("radio", { name: "Old.docx" })).toBeNull();
    await page.next();
    await waitFor(() => expect(page.linked()).toEqual([{ code: "ECONO", path: PATH, notesFile: `${PATH}/Appunti personali.docx`, publicationMode: "automatic" }]));
  });

  it("says that the chosen Word is open until it is closed, and goes on all the same", async () => {
    let closed = false;
    const page = await open(NEW, {
      folder: { path: PATH, reviewFirst: false },
      answers: {
        "course.link": (params) => {
          const { handoutFile } = params as { handoutFile?: string };
          return folderWith({ personal_notes: [`${PATH}/Old.docx`] }, handoutFile ? { course_word: { status: "CONTINUES", path: handoutFile, open: !closed } } : {})(params);
        },
      },
    });
    const words = "“Old.docx” seems open: close it before MyNotes adds notes to it.";
    await page.next();
    expect(screen.queryByText(words)).toBeNull();
    await page.pick(/^A Word I already have/);
    expect(await screen.findByText(words)).toBeTruthy();
    closed = true;
    act(() => void window.dispatchEvent(new Event("focus"))); // Back from Word.
    await waitFor(() => expect(screen.queryByText(words)).toBeNull());
    closed = false;
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(screen.queryByText(words)).toBeNull(); // Nothing is asked again and again once it was closed.
    await page.next();
    await waitFor(() => expect(page.linked()).toMatchObject([{ handoutFile: `${PATH}/Old.docx` }]));
    expect(page.step()).toBe("schedule");
  });

  it("proposes that only Word also when the folder is still being read", async () => {
    const found = folderWith({ personal_notes: [`${PATH}/Old.docx`] });
    let late = false;
    let answer = () => {};
    const page = await open(NEW, {
      folder: { path: PATH, reviewFirst: false },
      answers: { "course.link": (params) => (late ? new Promise((resolve) => (answer = () => resolve(found(params)))) : found(params)) },
    });
    await screen.findByText("2 slides and PDFs found.");
    late = true;
    await page.next();
    await page.pick(/^A Word I already have/);
    expect(screen.queryByRole("radio", { name: "Old.docx" })).toBeNull();
    late = false;
    answer();
    await waitFor(() => expect(checked("Old.docx")).toBe("true"));
    await page.next();
    await waitFor(() => expect(page.linked()).toMatchObject([{ handoutFile: `${PATH}/Old.docx` }]));
  });

  it("says why a folder or a Word cannot be used, and leaves a way on", async () => {
    const theirs = "Questa è la cartella del corso «Algebra». Scegli quella di «Econometrics»: non ho cambiato nulla.";
    const locked = "«My notes.docx» non si apre come Word: forse è protetto da una password o non è completo. Scegline un altro.";
    const page = await open(NEW, {
      lang: "it",
      folder: { path: PATH, reviewFirst: false },
      answers: {
        "course.link": (params) => {
          const { path, handoutFile } = params as { path: string; handoutFile?: string };
          if (path === PATH) throw new RpcError("course.link", RpcCode.CliError, theirs, { exitCode: 2, code: "COURSE_FOLDER_TAKEN" });
          if (handoutFile) throw new RpcError("course.link", RpcCode.CliError, locked, { exitCode: 2, code: "REFUSED" });
          return undefined;
        },
      },
    });
    expect(await screen.findByText(theirs)).toBeTruthy();
    await page.next();
    expect(page.step()).toBe("files");
    await page.user.click(screen.getByRole("button", { name: "Togli" }));
    expect(screen.queryByText(theirs)).toBeNull();
    await page.next();
    await page.pick(/^Un Word che ho già/);
    await page.user.click(screen.getByRole("button", { name: "Scegli il Word" }));
    expect(await screen.findByText(locked)).toBeTruthy();
    await page.next();
    expect(page.step()).toBe("word");
    await page.pick(/^Un Word nuovo/);
    expect(screen.queryByText(locked)).toBeNull();
    await page.next();
    expect(page.step()).toBe("schedule");
  });

  it("does not go on with a folder the engine will not link", async () => {
    const page = await open(NEW, { folder: { path: PATH, reviewFirst: false }, answers: { "course.link": () => ({ exitCode: 1, data: { status: "NEEDS_SELECTION", saved: false, ambiguities: {}, inventory: { warnings: ["too many files"] } } }) } });
    expect(await screen.findByText(/^MyNotes can't link this folder/)).toBeTruthy();
    await page.next();
    expect(page.step()).toBe("files");
  });
});

describe("a course that was there", () => {
  it("keeps its notes and its Word, and is not linked again when nothing changes", async () => {
    const page = await open(THERE);
    expect(checked(/^Appunti personali\.docx/)).toBe("true");
    await page.next();
    await screen.findByRole("heading", { name: "Where do the notes go?" });
    await page.next();
    await waitFor(() => expect(page.step()).toBe("schedule"));
    expect(page.linked()).toEqual([]);
  });

  it("asks which copy of its Word is the right one", async () => {
    const copies = [`${PATH}/Handouts/STAT.docx`, `${PATH}/Old/STAT.docx`];
    const page = await open(THERE, {
      lang: "it",
      folder: { path: PATH, reviewFirst: false },
      answers: {
        "course.link": (params) =>
          (params as { handoutFile?: string }).handoutFile ? folderWith({}, { course_word: { status: "RELINKED", path: copies[1], message: "Il Word del corso è in questa posizione." } })(params) : { exitCode: 1, data: { status: "NEEDS_SELECTION", saved: false, ambiguities: { handout_file: copies } } },
      },
    });
    await page.next();
    expect(await screen.findByText("Qui ci sono più copie del Word del corso. Quale usiamo?")).toBeTruthy();
    await page.next();
    expect(await screen.findByText("Scegli quale copia usare.")).toBeTruthy();
    await page.pick(/Old/);
    expect(await screen.findByText("Il Word del corso è in questa posizione.")).toBeTruthy();
    await page.next();
    await waitFor(() => expect(page.linked()).toEqual([{ code: "STAT", path: PATH, handoutFile: copies[1], publicationMode: "automatic" }]));
  });

  it("asks for other notes when the ones it used are gone", async () => {
    const page = await open(THERE, {
      folder: { path: PATH, reviewFirst: false },
      answers: {
        "course.link": (params) =>
          (params as { notesFile?: string }).notesFile ? folderWith({})(params) : { exitCode: 1, data: { status: "NEEDS_SELECTION", saved: false, ambiguities: { notes_file: ["~/Documents/MyNotes/Statistics/Appunti personali.docx"] } } },
      },
    });
    await page.next();
    expect((await screen.findByRole("alert")).textContent).toContain("“Appunti personali.docx” is no longer there");
    await page.pick(/^None for now/);
    await page.next();
    await screen.findByRole("heading", { name: "Where do the notes go?" });
    await page.next();
    await waitFor(() => expect(page.linked()).toEqual([expect.objectContaining({ path: PATH, notesFile: `${PATH}/Appunti personali.docx` })]));
  });
});
