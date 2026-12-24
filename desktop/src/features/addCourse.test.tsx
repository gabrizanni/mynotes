/** A course added after the first setup: what that setup left on this computer changes nothing. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import config from "../../tests/fixtures/rpc/config.get.json";
import { dashboardWith, loadAll, mockApp, type Answers } from "../../tests/unit/helpers";
import { App } from "../app/App";
import { RpcCode, RpcError } from "../rpc";
import type { Lang } from "../i18n";
import type { Route, WelcomeStep } from "../state/routes";
import { DEFAULT_STYLE, defaultCourse, EMPTY_RECORD, type OnboardingRecord } from "./onboarding/model";
import { browserStorage, loadRecord, saveRecord } from "./onboarding/storage";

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
}

/** The app as it opens on another day, on `route`. */
async function reopen(route: Route, { record = FINISHED, lang = "en", answers = {}, automatic = true, courses }: Options = {}) {
  saveRecord(browserStorage(), record);
  const saved = structuredClone(config) as { data: { personal: { background: string }; courses: unknown[]; providers: object } };
  // Changed in Settings since the setup.
  saved.data.personal.background = "Finance, second year";
  saved.data.providers = { ...saved.data.providers, default: "claude" };
  if (courses) saved.data.courses = courses;
  const { app, rpc } = mockApp("default", { now: NOW, answers, fixtures: { "config.get": saved, ...dashboardWith((dashboard) => Object.assign(dashboard, { paused: !automatic })) } });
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
    writes: () => call.mock.calls.filter(([method]) => WRITES.test(method)).map(([method, params]) => [method, params]),
    route: () => app.store.getState().ui.route,
    go: (step: WelcomeStep) => act(() => app.actions.ui.navigate({ name: "welcome", step })),
  };
}

describe("Add course", () => {
  const openDialog = async (page: Awaited<ReturnType<typeof reopen>>) => {
    await page.user.click(await screen.findByRole("button", { name: /^(Add course|Aggiungi corso)$/ }));
    return screen.getByRole("dialog");
  };

  it("adds the course after a finished setup, and changes no other", async () => {
    const page = await reopen({ name: "courses" });
    const dialog = await openDialog(page);
    await page.user.type(within(dialog).getByRole("textbox", { name: /^Course name/ }), "Econometrics");
    await page.user.selectOptions(within(dialog).getByRole("combobox", { name: "Lecture language" }), "Italian");
    await page.user.click(within(dialog).getByRole("button", { name: "Add course" }));
    await waitFor(() => expect(page.route()).toMatchObject({ name: "course", tab: "lessons" }));
    expect(page.writes()).toEqual([["course.add", { name: "Econometrics", notesLanguage: "en", settings: { languages: { lesson: "it", notes: "en" }, style: { recap_language: "same_as_notes" } } }]]);
    const courses = await page.all();
    expect(courses.slice(0, -1)).toEqual(page.before);
    expect(courses.at(-1)).toMatchObject({ name: "Econometrics", code: (page.route() as { code: string }).code });
    expect(await screen.findByRole("heading", { level: 1, name: "Econometrics" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("starts from the language of the app, and takes the folder of the materials", async () => {
    const page = await reopen({ name: "courses" }, { lang: "it" });
    const dialog = await openDialog(page);
    await page.user.type(within(dialog).getByRole("textbox", { name: /^Nome del corso/ }), "Econometria");
    await page.user.click(within(dialog).getByRole("button", { name: "Scegli cartella" }));
    await within(dialog).findByRole("button", { name: "Togli la cartella" });
    await page.user.click(within(dialog).getByRole("button", { name: "Aggiungi corso" }));
    await waitFor(() => expect(page.writes()).toEqual([["course.add", expect.objectContaining({ settings: { languages: { lesson: "it", notes: "it" } }, materials: "~/Documents/University/Statistics" })]]));
  });

  it("leads to a course added in the meantime with the same name, and never says it was added now", async () => {
    const page = await reopen({ name: "courses" }, { answers: { "course.add": () => ({ exitCode: 0, data: { status: "EXISTS", created: false, code: "ECON", name: "Econometrics", course: { code: "ECON", name: "Econometrics" }, message: "Hai già il corso «Econometrics» (ECON)." } }) } });
    const dialog = await openDialog(page);
    await page.user.type(within(dialog).getByRole("textbox", { name: /^Course name/ }), "econometrics");
    await page.user.click(within(dialog).getByRole("button", { name: "Add course" }));
    await page.user.click(await within(dialog).findByRole("button", { name: "Open it" }));
    expect(page.route()).toMatchObject({ name: "course", code: "ECON" });
    expect(page.app.store.getState().ui.toasts).toEqual([]);
  });

  it("can be called off, and leaves nothing behind", async () => {
    const page = await reopen({ name: "courses" });
    const dialog = await openDialog(page);
    await page.user.type(within(dialog).getByRole("textbox", { name: /^Course name/ }), "Econometrics");
    await page.user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect([page.route(), page.writes()]).toEqual([{ name: "courses" }, []]);
    expect(within(await openDialog(page)).getByRole<HTMLInputElement>("textbox", { name: /^Course name/ }).value).toBe("");
  });

  it("never writes over a course with the same name, and offers to open it", async () => {
    const page = await reopen({ name: "courses" });
    const dialog = await openDialog(page);
    await page.user.type(within(dialog).getByRole("textbox", { name: /^Course name/ }), " statistics ");
    await page.user.click(within(dialog).getByRole("button", { name: "Add course" }));
    expect(await within(dialog).findByText("You already have a course with this name.")).toBeTruthy();
    expect(page.writes()).toEqual([]);
    await page.user.click(within(dialog).getByRole("button", { name: "Open it" }));
    expect(page.route()).toEqual({ name: "course", code: "STAT", tab: "lessons" });
  });

  it("keeps what was typed when the engine refuses", async () => {
    const refuse = () => {
      throw new RpcError("course.add", RpcCode.CliError, "No space left");
    };
    const page = await reopen({ name: "courses" }, { answers: { "course.add": refuse } });
    const dialog = await openDialog(page);
    const name = within(dialog).getByRole<HTMLInputElement>("textbox", { name: /^Course name/ });
    await page.user.type(name, "Econometrics");
    await page.user.click(within(dialog).getByRole("button", { name: "Add course" }));
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(/wasn't added, and nothing was changed/);
    expect([name.value, page.route()]).toEqual(["Econometrics", { name: "courses" }]);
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
