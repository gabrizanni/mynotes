/** A course added after the first setup: what that setup left on this computer changes nothing. */
import { act, render, screen, waitFor, within, type BoundFunctions, type queries } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import config from "../../tests/fixtures/rpc/config.get.json";
import { dashboardWith, loadAll, mockApp, type Answers } from "../../tests/unit/helpers";
import { App } from "../app/App";
import { RpcCode, RpcError } from "../rpc";
import type { Lang } from "../i18n";
import type { Route, WelcomeStep } from "../state/routes";
import { DEFAULT_STYLE, defaultCourse, EMPTY_RECORD, type OnboardingRecord } from "./onboarding/model";
import { browserStorage, loadRecord, NEW_COURSE_KEY, saveRecord, STORAGE_KEY } from "./onboarding/storage";

const NOW = new Date("2026-11-26T09:42:00Z");
const WRITES = /^(course\.(add|edit|link)|preferences\.save|profile\.save|setup\.run|capture\.(pause|resume|enable|disable|configure|connect|unsubscribe|test))/;

/** The first setup, finished: STAT was its course, with another name and style than it has today. */
const FINISHED: OnboardingRecord = {
  ...EMPTY_RECORD,
  language: "en",
  provider: "codex",
  studies: { background: "Economics, first year", goals: [] },
  course: { ...defaultCourse("en"), name: "Stats 101", examFormat: "Oral exam" },
  style: { ...DEFAULT_STYLE, detail: "concise" },
  marks: { language: "done", assistant: "done", "sign-in": "done", privacy: "done", studies: "done", course: "done", style: "done", files: "done", schedule: "skipped", microphone: "skipped", automatic: "skipped", "first-notes": "skipped", ready: "done" },
  saved: { language: "language:en", profile: 'profile:"Economics, first year"', course: "course:{}" },
  courseCode: "STAT",
  folder: { path: "/srv/Stats 101", reviewFirst: false },
  finished: true,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  window.location.hash = "";
});

interface Options {
  record?: OnboardingRecord;
  lang?: Lang;
  answers?: Answers;
  automatic?: boolean;
  courses?: unknown[];
  scenario?: string;
}

/** The app as it opens on another day, on `route`. */
async function reopen(route: Route, { record = FINISHED, lang = "en", answers = {}, automatic = true, courses, scenario = "default" }: Options = {}) {
  saveRecord(browserStorage(), record);
  const saved = structuredClone(config) as { data: { personal: { background: string }; courses: unknown[]; providers: object } };
  // Changed in Settings since the setup.
  saved.data.personal.background = "Finance, second year";
  saved.data.providers = { ...saved.data.providers, default: "claude" };
  if (courses) saved.data.courses = courses;
  const { app, rpc } = mockApp(scenario, { now: NOW, answers, fixtures: { "config.get": saved, ...dashboardWith((dashboard) => Object.assign(dashboard, { paused: !automatic })) } });
  app.actions.ui.setLang(lang);
  app.actions.ui.navigate(route);
  await loadAll(app);
  const before = structuredClone((await rpc.call("config.get")).data.courses);
  const call = vi.spyOn(rpc, "call");
  render(<App app={app} />);
  const all = async () => (await rpc.call("config.get")).data.courses ?? [];
  return {
    app,
    before: before ?? [],
    all,
    user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }),
    calls: () => call.mock.calls.map(([method, params]): [string, unknown] => [method, params]),
    writes: () => call.mock.calls.filter(([method]) => WRITES.test(method)).map(([method, params]) => [method, params]),
    route: () => app.store.getState().ui.route,
    go: (step: WelcomeStep) => act(() => app.actions.ui.navigate({ name: "welcome", step })),
  };
}

/** The pages of the first setup, one after the other, for a course added later. */
describe("Add course", () => {
  type Page = Awaited<ReturnType<typeof reopen>>;
  const press = async (page: Page, name: string | RegExp) => {
    const button = await screen.findByRole<HTMLButtonElement>("button", { name });
    await waitFor(() => expect(button.disabled).toBe(false));
    await page.user.click(button);
  };
  const field = (name: string | RegExp) => screen.getByRole<HTMLInputElement>("textbox", { name });
  const start = async (page: Page, name = "Econometrics") => {
    await press(page, /^(Add course|Aggiungi corso)$/);
    await screen.findByRole("heading", { level: 1, name: /^(Add a course|Aggiungi un corso)$/ });
    if (name) await page.user.type(field(/^(Course name|Nome del corso)/), name);
  };
  const draft = () => loadRecord(browserStorage(), NEW_COURSE_KEY);
  const toasts = (page: Page) => page.app.store.getState().ui.toasts.map((toast) => toast.message);

  it("asks what the first setup asks, adds the course once, and ends on its page", async () => {
    const page = await reopen({ name: "courses" });
    await start(page);
    // It starts from the course added last, and says so.
    const last = (page.before.at(-1) as { name: string }).name;
    expect(screen.getByText(new RegExp(`${last}`))).toBeTruthy();
    await page.user.type(field(/^What is the course like/), "Many proofs");
    await press(page, "Continue");
    await page.user.type(await screen.findByRole("textbox", { name: /^In your own words/ }), "Short sentences");
    expect(page.writes()).toEqual([]);
    await press(page, "Use this style");
    expect(await screen.findByRole("heading", { level: 1, name: "Where are your course files?" })).toBeTruthy();
    expect(page.writes()).toEqual([
      ["course.add", expect.objectContaining({ name: "Econometrics", contextAnswer: "Many proofs", settings: expect.objectContaining({ preferences: { note_instructions: { "style-in-my-words": "Short sentences" } } }) as object })],
    ]);

    // Back and forth: nothing is added again, and only a real change is saved.
    await press(page, "Back");
    await press(page, "Back");
    expect(field(/^Course name/).value).toBe("Econometrics");
    await press(page, "Continue");
    await press(page, "Use this style");
    await press(page, "Continue");
    await screen.findByRole("heading", { name: "Where do the notes go?" });
    expect(page.writes()).toHaveLength(1);
    await press(page, "Done");
    const code = (await page.all()).at(-1)?.code;
    await waitFor(() => expect(page.route()).toEqual({ name: "course", code, tab: "lessons" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Econometrics" })).toBeTruthy();
    expect(toasts(page)).toEqual(["Econometrics added."]);
    expect((await page.all()).slice(0, -1)).toEqual(page.before);
    // The first setup is as it was, and the next course starts from an empty page.
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(JSON.stringify(FINISHED));
    expect(draft()).toEqual(EMPTY_RECORD);
  });

  it("can be called off, after asking when something is written, and leaves nothing behind", async () => {
    const page = await reopen({ name: "courses" });
    await start(page, "");
    await press(page, "Cancel");
    expect(page.route()).toEqual({ name: "courses" });

    await start(page);
    await press(page, "Cancel");
    const dialog = screen.getByRole("alertdialog", { name: "Leave this course?" });
    await page.user.click(within(dialog).getByRole("button", { name: "Stay here" }));
    expect(field(/^Course name/).value).toBe("Econometrics");
    await press(page, "Cancel");
    await press(page, "Leave");
    expect([page.route(), page.writes()]).toEqual([{ name: "courses" }, []]);
    await start(page, "");
    expect(field(/^Course name/).value).toBe("");
  });

  it("goes on from what was half-written when the window was closed, and adds nothing until it is confirmed", async () => {
    saveRecord(browserStorage(), { ...EMPTY_RECORD, course: { ...defaultCourse("en"), name: "Econometrics" }, style: DEFAULT_STYLE, marks: { course: "done", style: "done" } }, NEW_COURSE_KEY);
    const page = await reopen({ name: "courses" });
    await start(page, "");
    expect(field(/^Course name/).value).toBe("Econometrics");
    expect(page.writes()).toEqual([]);
  });

  it("does not take up again a course that was added: its files are on its own page", async () => {
    const page = await reopen({ name: "courses" });
    await start(page);
    await press(page, "Continue");
    await press(page, "Use this style");
    await screen.findByRole("heading", { name: "Where are your course files?" });
    // Closed there, without a word.
    act(() => page.app.actions.ui.navigate({ name: "courses" }));
    expect(draft().courseCode).toBe((await page.all()).at(-1)?.code);
    await start(page, "");
    expect(field(/^Course name/).value).toBe("");
    expect(page.writes()).toHaveLength(1);
  });

  it("can put off the files, and says where they are chosen", async () => {
    const page = await reopen({ name: "courses" });
    await start(page);
    await press(page, "Continue");
    await press(page, "Use this style");
    await screen.findByRole("heading", { name: "Where are your course files?" });
    await press(page, "Finish later");
    expect(page.route()).toMatchObject({ name: "course" });
    expect(toasts(page)[0]).toMatch(/^Econometrics added\. .*Files tab/);
  });

  it("never writes over a course with the same name, and offers to use it", async () => {
    const page = await reopen({ name: "courses" });
    await start(page, " statistics ");
    await press(page, "Continue");
    expect(await screen.findByText("You already have a course with this name.")).toBeTruthy();
    await press(page, "Use that one");
    expect([page.route(), page.writes()]).toEqual([{ name: "course", code: "STAT", tab: "lessons" }, []]);
  });

  it("leads to a course added in the meantime with the same name, and never says it was added now", async () => {
    const page = await reopen({ name: "courses" }, { answers: { "course.add": () => ({ exitCode: 0, data: { status: "EXISTS", created: false, code: "ECON", name: "Econometrics", course: { code: "ECON", name: "Econometrics" } } }) } });
    await start(page);
    await press(page, "Continue");
    await press(page, "Use this style");
    await waitFor(() => expect(page.route()).toEqual({ name: "course", code: "ECON", tab: "lessons" }));
    expect(toasts(page)).toEqual([expect.stringMatching(/^Econometrics was there already/)]);
  });

  it("keeps what was typed when the engine refuses, and tries again", async () => {
    let refuse = true;
    const page = await reopen({ name: "courses" }, {
      answers: {
        "course.add": () => {
          if (refuse) throw new RpcError("course.add", RpcCode.CliError, "No space left");
          return undefined;
        },
      },
    });
    await start(page);
    await press(page, "Continue");
    await press(page, "Use this style");
    expect((await screen.findByRole("alert")).textContent).toMatch(/wasn't added, and nothing was changed/);
    await press(page, "Back");
    await press(page, "Back");
    expect(field(/^Course name/).value).toBe("Econometrics");
    await press(page, "Continue");
    await press(page, "Use this style");
    refuse = false;
    await press(page, "Try again");
    expect(await screen.findByText("Drop the course folder here")).toBeTruthy();
  });
});

/** Whoever asks for a new course finds everything as it was left, with that course chosen, and saves it there. */
describe("Add course, asked for by what has none", () => {
  type Page = Awaited<ReturnType<typeof reopen>>;
  type Scope = BoundFunctions<typeof queries>;
  const press = async (page: Page, name: string | RegExp) => page.user.click(await screen.findByRole("button", { name }));
  /** Its pages, up to its files. `name`: null keeps the one proposed. */
  const addCourse = async (page: Page, name: string | null) => {
    const field = await screen.findByRole("textbox", { name: /^Nome del corso/ });
    if (name) await page.user.type(field, name);
    await press(page, "Continua");
    await press(page, "Usa questo stile");
    await screen.findByRole("heading", { name: "Dove sono i file del corso?" });
    await press(page, "Finisci dopo");
    return (await page.all()).at(-1)?.code;
  };
  const called = (page: Page, method: string) => page.calls().filter(([name]) => name === method).map(([, params]) => params);
  const course = (scope: Scope) => scope.getByRole<HTMLSelectElement>("combobox", { name: "Corso" });

  it("the recording open in Library, with the number typed", async () => {
    const page = await reopen({ name: "library", course: null, q: "", unassigned: true }, { lang: "it", scenario: "workspace" });
    const form = async () => within(await screen.findByRole("region", { name: "Scegli un corso" }));
    await page.user.type((await form()).getByRole("textbox", { name: /Numero lezione/ }), "7");
    const title = screen.getByRole("article").querySelector("h2")?.textContent;
    await page.user.click((await form()).getByRole("button", { name: "Aggiungi corso" }));
    const code = await addCourse(page, "Econometria");
    expect(page.route()).toMatchObject({ name: "library", unassigned: true });
    const back = await form();
    await waitFor(() => expect(course(back).value).toBe(code));
    expect(back.getByRole<HTMLInputElement>("textbox", { name: /Numero lezione/ }).value).toBe("7");
    expect(screen.getByRole("article").querySelector("h2")?.textContent).toBe(title);

    // Called off, all is as it was.
    await page.user.click(back.getByRole("button", { name: "Aggiungi corso" }));
    await press(page, "Annulla");
    expect(course(await form()).value).toBe(code);
    await page.user.click((await form()).getByRole("button", { name: "Aggiungi al corso" }));
    await waitFor(() => expect(called(page, "capture.assign")).toEqual([{ assignments: { assignments: [expect.objectContaining({ courseCode: code, lessonNumber: 7 })] } }]));
  });

  it("the files being sorted, with their ticks, numbers and switch", async () => {
    const page = await reopen({ name: "library", course: null, q: "", unassigned: false }, { lang: "it", scenario: "unsorted" });
    await press(page, "Assegna ai corsi");
    const dialog = async () => within(await screen.findByRole("dialog", { name: "Assegna ai corsi" }));
    const box = (scope: Scope, on: boolean) => scope.queryAllByRole<HTMLInputElement>("checkbox", { checked: on });
    // In what order they are listed depends on the course.
    const names = (scope: Scope) => box(scope, true).map((input) => input.closest("label")?.querySelector("span > span")?.textContent).sort();
    let scope = await dialog();
    await waitFor(() => expect(box(scope, true).length).toBeGreaterThan(1));
    // One less of the course proposed, and one of nobody's.
    await page.user.click(box(scope, true)[0] as HTMLElement);
    await page.user.click(box(scope, false).at(-1) as HTMLElement);
    const [first] = scope.getAllByRole<HTMLInputElement>("textbox", { name: /^Numero di lezione di / });
    if (!first) throw new Error("no number to type");
    await page.user.clear(first);
    await page.user.type(first, "41");
    await page.user.click(scope.getByRole("switch", { name: "Trascrivi subito" }));
    const [ticked, typed] = [names(scope), first.getAttribute("aria-label") ?? first.labels?.[0]?.textContent];
    await page.user.click(scope.getByRole("button", { name: "Aggiungi corso" }));
    const code = await addCourse(page, "Econometria");
    expect(page.route()).toMatchObject({ name: "library" });
    scope = await dialog();
    await waitFor(() => expect(course(scope).value).toBe(code));
    expect(names(scope)).toEqual(ticked);
    expect(scope.getByRole<HTMLInputElement>("textbox", { name: typed ?? "" }).value).toBe("41");
    expect(scope.getByRole("switch", { name: "Trascrivi subito" }).getAttribute("aria-checked")).toBe("true");
    await page.user.click(scope.getByRole("button", { name: `Aggiungi ${ticked.length} a Econometria` }));
    await waitFor(() => expect(called(page, "capture.assign")).toHaveLength(1));
    const [sent] = called(page, "capture.assign") as Array<{ assignments: { assignments: Array<{ courseCode: string; lessonNumber: number | null }> } }>;
    expect(new Set(sent?.assignments.assignments.map((row) => row.courseCode))).toEqual(new Set([code]));
    expect(sent?.assignments.assignments.map((row) => row.lessonNumber)).toContain(41);

    // Closed and opened again, it starts anew.
    await page.user.click((await dialog()).getAllByRole("button", { name: "Chiudi" })[0] as HTMLElement);
    await press(page, "Assegna ai corsi");
    expect(course(await dialog()).value).not.toBe(code);
  });

  it.each([
    ["all those with its name", true],
    ["it alone", false],
  ])("a lesson in Calendar, for %s, with its name proposed", async (_name, all) => {
    saveRecord(browserStorage(), { ...EMPTY_RECORD, course: { ...defaultCourse("it"), name: "Something else" } }, NEW_COURSE_KEY);
    const page = await reopen({ name: "calendar", view: "week", date: null }, { lang: "it", scenario: "workspace" });
    const title = page.app.store.getState().capture.dashboard?.events.find((event) => event.courseCode === null)?.title ?? "";
    await press(page, /Senza corso/);
    const panel = async () => within(await screen.findByRole("dialog", { name: `${title}, dettagli` }));
    const every = { name: "Vale per tutte le 2 con questo nome" };
    if (!all) await page.user.click((await panel()).getByRole("switch", every));
    await page.user.click((await panel()).getByRole("button", { name: "Aggiungi corso" }));
    expect((await screen.findByRole<HTMLInputElement>("textbox", { name: /^Nome del corso/ })).value).toBe(title);
    const code = await addCourse(page, null);
    expect(page.route()).toMatchObject({ name: "calendar", view: "week" });
    expect(page.writes()).toEqual([["course.add", expect.objectContaining({ name: title })]]);

    const back = await panel();
    await waitFor(() => expect(course(back).value).toBe(code));
    expect(back.getByRole("switch", every).getAttribute("aria-checked")).toBe(String(all));
    await page.user.click(back.getByRole("button", { name: "Assegna il corso" }));
    const row = expect.objectContaining({ courseCode: code, ...(all ? { rule: { match: title } } : {}) }) as object;
    await waitFor(() => expect(called(page, "capture.assign")).toEqual([{ assignments: { assignments: all ? [row, row] : [row] } }]));
    if (!all) expect(JSON.stringify(called(page, "capture.assign"))).not.toContain("rule");
  });

  it("nothing waits on another page", async () => {
    const page = await reopen({ name: "calendar", view: "week", date: null }, { lang: "it", scenario: "workspace" });
    await press(page, /Senza corso/);
    await press(page, "Aggiungi corso");
    await screen.findByRole("textbox", { name: /^Nome del corso/ });
    await press(page, "Annulla");
    expect(await screen.findByRole("dialog", { name: /dettagli$/ })).toBeTruthy();
    act(() => page.app.actions.ui.navigate({ name: "today" }));
    act(() => page.app.actions.ui.navigate({ name: "calendar", view: "week", date: null }));
    expect(await screen.findByRole("heading", { level: 1, name: "Calendario" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("the first setup, opened again later", () => {
  const next = async (page: Awaited<ReturnType<typeof reopen>>, name = "Continue") => page.user.click(await screen.findByRole("button", { name }));

  it("asks which course to go on with, and writes nothing about it", async () => {
    const page = await reopen({ name: "welcome", step: "course" });
    expect(await screen.findByRole("heading", { name: "Which course do we go on with?" })).toBeTruthy();
    expect(screen.queryByText("Add your first course")).toBeNull();
    expect(screen.getByRole("radio", { name: "Statistics" }).getAttribute("aria-checked")).toBe("true");
    await page.user.click(screen.getByRole("radio", { name: "Microeconomics" }));
    await next(page);
    // Its style is its own: straight to the files, and none is chosen from another course.
    await waitFor(() => expect(page.route()).toEqual({ name: "welcome", step: "files" }));
    expect(await screen.findByText("Drop the course folder here")).toBeTruthy();
    expect(screen.queryByText("/srv/Stats 101")).toBeNull();
    await next(page, "Back");
    expect(page.route()).toEqual({ name: "welcome", step: "course" });
    expect(page.writes()).toEqual([]);
    expect(await page.all()).toEqual(page.before);
  });

  it("adds another course, and changes it only while the window that added it is open", async () => {
    const page = await reopen({ name: "welcome", step: "course" });
    await page.user.click(await screen.findByRole("button", { name: "Add another course" }));
    const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: /^Course name/ });
    expect(field().value).toBe("");
    await page.user.type(field(), "Statistics");
    await next(page);
    expect(await screen.findByText("You already have a course with this name.")).toBeTruthy();
    await page.user.type(field(), " II");
    await next(page);
    await next(page, "Use this style");
    await waitFor(() => expect(page.writes()).toHaveLength(1));
    expect(page.writes()[0]).toEqual(["course.add", expect.objectContaining({ name: "Statistics II" })]);
    const added = loadRecord(browserStorage()).courseCode;
    expect(page.before.map((course) => course.code)).not.toContain(added);

    // Back on what was just added: the same course is corrected, and only when confirmed.
    page.go("course");
    await page.user.type(field(), "I");
    expect(page.writes()).toHaveLength(1);
    await next(page);
    await waitFor(() => expect(page.writes()).toHaveLength(2));
    expect(page.writes()[1]).toEqual(["course.edit", expect.objectContaining({ code: added, course: expect.objectContaining({ name: "Statistics III" }) as object })]);
    expect((await page.all()).slice(0, -1)).toEqual(page.before);
  });

  it("does not bring back the language, the studies or the assistant of that day", async () => {
    const page = await reopen({ name: "welcome", step: "language" }, { lang: "it" });
    await next(page, "Inizia");
    // The language in use is confirmed, not the one of the setup.
    expect(page.app.store.getState().ui.lang).toBe("it");
    await waitFor(() => expect(page.route()).toEqual({ name: "welcome", step: "assistant" }));
    expect(screen.getByRole("radio", { name: /Claude Code/ }).getAttribute("aria-checked")).toBe("true");
    await next(page, "Continua");
    page.go("studies");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "I tuoi studi" }).value).toBe("Finance, second year");
    await next(page, "Continua");
    await waitFor(() => expect(page.route()).toEqual({ name: "welcome", step: "course" }));
    const written = page.writes().filter(([method]) => method !== "preferences.saveModels");
    expect(written).toEqual([]);
    for (const [, params] of page.writes()) expect(params).toMatchObject({ models: { language: "it", default: { provider: "claude" } } });
  });

  it("tests the microphone without turning off the lessons that record by themselves", async () => {
    const page = await reopen({ name: "welcome", step: "microphone" });
    await next(page, "Test microphone");
    await waitFor(() => expect(page.writes().map(([method]) => method)).toEqual(["capture.test"]));
    page.go("automatic");
    expect(screen.getByText("On")).toBeTruthy();
    await next(page);
    expect(page.writes().map(([method]) => method)).toEqual(["capture.test"]);
  });

  it("can be left from any step", async () => {
    const page = await reopen({ name: "welcome", step: "schedule" });
    await page.user.click(await screen.findByRole("button", { name: "Back to MyNotes" }));
    expect(page.route()).toEqual({ name: "today" });
  });

  it("asks for the first course only when there is none", async () => {
    await reopen({ name: "welcome", step: "course" }, { record: EMPTY_RECORD, courses: [] });
    expect(await screen.findByRole("heading", { name: "Add your first course" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use a course I already have" })).toBeNull();
  });
});
