/**
 * Screenshot scenes. Each scene renders once per language and theme, saved as
 * tests/shots/<name>-<lang>-<theme>.png. To add a screen: add a scene here (route hash,
 * fixture scenario, fixed clock) and its fixture patches in tests/fixtures/rpc/.
 */
import type { Page } from "@playwright/test";

import type { Messages } from "../../src/i18n/en";

/** The system the page thinks it is on: its words, its keys and the way to install an assistant change with it. */
export type Os = "mac" | "windows" | "linux";

const SYSTEMS: Record<Os, { platform: string; userAgent: string }> = {
  mac: { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)" },
  windows: { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0" },
  linux: { platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15" },
};

/** Before the page is opened; without it the page is on the system that takes the picture. */
export async function onSystem(page: Page, os: Os | undefined): Promise<void> {
  if (!os) return;
  await page.addInitScript((system) => {
    Object.defineProperty(navigator, "platform", { get: () => system.platform });
    Object.defineProperty(navigator, "userAgent", { get: () => system.userAgent });
  }, SYSTEMS[os]);
}

export interface Scene {
  name: string;
  /** Path before the hash: "/" or "/__gallery". */
  path: string;
  hash: string;
  scenario: string;
  /** Fixed clock (UTC); fixtures describe Thursday 26 November 2026 in Europe/Rome. */
  time: string;
  os?: Os;
  fullPage?: boolean;
  /** Interaction before the shot (open a dialog, a popover, the palette). */
  act?: (page: Page) => Promise<void>;
}

export const SCENES: Scene[] = [
  { name: "gallery", path: "/__gallery", hash: "", scenario: "default", time: "2026-11-26T09:42:00Z", fullPage: true },
  { name: "today", path: "/", hash: "#/today", scenario: "default", time: "2026-11-26T09:42:00Z" },
  { name: "today-recording", path: "/", hash: "#/today", scenario: "recording", time: "2026-11-26T08:47:00Z" },
  { name: "today-error", path: "/", hash: "#/today", scenario: "error", time: "2026-11-26T07:51:00Z" },
  { name: "today-approval", path: "/", hash: "#/today", scenario: "approval", time: "2026-11-26T09:42:00Z" },
  { name: "today-generate", path: "/", hash: "#/today", scenario: "generate", time: "2026-11-26T09:42:00Z" },
  { name: "today-paused", path: "/", hash: "#/today", scenario: "paused", time: "2026-11-26T09:42:00Z" },
  { name: "today-to-transcribe", path: "/", hash: "#/today", scenario: "to-transcribe", time: "2026-11-26T09:42:00Z" },
  { name: "today-empty", path: "/", hash: "#/today", scenario: "empty", time: "2026-11-26T09:42:00Z" },
];

export const LANGS = [
  { lang: "en", locale: "en-GB" },
  { lang: "it", locale: "it-IT" },
] as const;

export const THEMES = ["light", "dark"] as const;

// Rendered by onboarding.shots.ts as tests/shots/onboarding-<step>-<state>-<lang>-<theme>.png.
// `seed` writes the app's onboarding.json (local storage) before load; `act` drives the page.
export { ONBOARDING_SCENES, type OnboardingScene } from "./onboarding.scenes";
/** The button of the sidebar that opens "Report a problem or an idea". */
const openFeedback = async (page: Page) => {
  await page.getByRole("button", { name: /^(Feedback|Segnala)$/ }).click();
  await page.getByRole("dialog").getByRole("textbox").first().waitFor();
};
const writeFeedback = async (page: Page) => {
  await openFeedback(page);
  await page.getByRole("dialog").getByRole("textbox").first().fill("La registrazione di Microeconomics si è fermata dopo dieci minuti.");
};
const send = (page: Page) => page.getByRole("dialog").getByRole("button", { name: /^(Send|Invia)$/ }).click();
const openAssistant = async (page: Page) => {
  await page.keyboard.press("ControlOrMeta+j");
  await page.getByRole("complementary").getByRole("textbox").waitFor();
};
/** The page scrolls inside the window: all of a long one is seen in a taller window. */
const tall = async (page: Page) => {
  await page.setViewportSize({ width: 1200, height: 1100 });
};
const ask = async (page: Page) => {
  await page.locator("main").getByRole("button", { name: /^(It's a lesson|È una lezione)/ }).first().click();
};

/** One search is saved, another is being written. */
const search = async (page: Page) => {
  await tall(page);
  const main = page.locator("main");
  await main.getByRole("searchbox").fill("statistics study");
  await main.getByRole("combobox", { name: /^(Course|Corso)/ }).selectOption({ label: "Statistics" });
  await main.getByRole("button", { name: /^(Record|Registra) 1 / }).click();
  await main.getByRole("button", { name: /^(Remove|Togli) .*statistics/ }).waitFor();
  await main.getByRole("searchbox").fill("stat");
};

const SETTINGS_SECTIONS = ["assistant", "transcription", "recording", "calendars", "general", "profile", "diagnostics"] as const;

export const WORKSPACE_SCENES: Scene[] = [
  { name: "calendar-week", path: "/", hash: "#/calendar", scenario: "workspace", time: "2026-11-26T09:42:00Z" },
  {
    name: "calendar-popover",
    path: "/",
    hash: "#/calendar",
    scenario: "workspace",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.getByRole("button", { name: /^Research methods seminar/ }).click();
      await page.getByRole("dialog").first().waitFor();
    },
  },
  {
    // The details as they come back from the pages of a new course, with it chosen.
    name: "calendar-course",
    path: "/",
    hash: "#/calendar",
    scenario: "workspace",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.getByRole("button", { name: /^Research methods seminar/ }).click();
      await page.getByRole("button", { name: /^(Add course|Aggiungi corso)$/ }).click();
      await page.getByRole("button", { name: /^(Continue|Continua)$/ }).click();
      await page.getByRole("button", { name: /^(Use this style|Usa questo stile)$/ }).click();
      await page.getByRole("button", { name: /^(Finish later|Finisci dopo)$/ }).click();
      await page.getByRole("dialog").getByRole("combobox").waitFor();
    },
  },
  {
    name: "calendar-clash",
    path: "/",
    hash: "#/calendar",
    scenario: "workspace",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.getByRole("button", { name: /^Diritto commerciale, .* 3, / }).click();
      await page.getByRole("dialog").first().waitFor();
    },
  },
  {
    name: "calendar-narrow",
    path: "/",
    hash: "#/calendar",
    scenario: "workspace",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.setViewportSize({ width: 900, height: 800 });
    },
  },
  { name: "calendar-paused", path: "/", hash: "#/calendar", scenario: "paused", time: "2026-11-26T09:42:00Z" },
  { name: "calendar-empty", path: "/", hash: "#/calendar", scenario: "no-calendar", time: "2026-11-26T09:42:00Z" },
  { name: "calendar-month", path: "/", hash: "#/calendar?view=month", scenario: "workspace", time: "2026-11-26T09:42:00Z" },
  { name: "library", path: "/", hash: "#/library", scenario: "workspace", time: "2026-11-26T09:42:00Z" },
  {
    name: "library-detail",
    path: "/",
    hash: "#/library",
    scenario: "workspace",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.getByRole("button", { name: /Recording 19 Nov 14:02/ }).first().click();
    },
  },
  {
    name: "library-next",
    path: "/",
    hash: "#/library",
    scenario: "workspace",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.getByRole("button", { name: /(Lesson|Lezione) 5/ }).first().click();
    },
  },
  {
    name: "library-process",
    path: "/",
    hash: "#/library",
    scenario: "workspace",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.getByRole("button", { name: /^Microeconomics · (Lesson|Lezione) 3/ }).click();
    },
  },
  {
    name: "library-taken",
    path: "/",
    hash: "#/library",
    scenario: "workspace",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.getByRole("button", { name: /^Recording 19 Nov/ }).click();
      const form = page.getByRole("region", { name: /^(Choose a course|Scegli un corso)$/ });
      await form.getByRole("combobox").selectOption("STAT");
      await form.getByRole("textbox").fill("7");
      await form.getByRole("button", { name: /^(Add to course|Aggiungi al corso)$/ }).click();
      await form.getByRole("alert").waitFor();
    },
  },
  { name: "library-unsorted", path: "/", hash: "#/library", scenario: "unsorted", time: "2026-11-26T09:42:00Z" },
  {
    name: "library-sort",
    path: "/",
    hash: "#/library",
    scenario: "unsorted",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.getByRole("button", { name: /^(Sort into courses|Assegna ai corsi)$/ }).click();
      await page.getByRole("checkbox", { checked: true }).first().waitFor();
    },
  },
  {
    name: "library-import",
    path: "/",
    hash: "#/library",
    scenario: "workspace",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: /^(Import audio or text|Importa audio o testi)$/ }).click();
      const files = ["Statistics 17 Nov.m4a", "Statistics review session.mp3", "STAT-L06 copy.m4a"];
      await (await chooser).setFiles(files.map((name) => ({ name, mimeType: "audio/mp4", buffer: Buffer.from("demo") })));
      await page.getByRole("dialog").getByRole("combobox").first().waitFor();
    },
  },
  { name: "activity", path: "/", hash: "#/activity", scenario: "workspace", time: "2026-11-26T09:42:00Z" },
  { name: "activity-transcribing", path: "/", hash: "#/activity", scenario: "transcribing", time: "2026-11-26T09:42:00Z" },
  { name: "activity-paused", path: "/", hash: "#/activity", scenario: "paused", time: "2026-11-26T09:42:00Z" },
  ...SETTINGS_SECTIONS.map((section) => ({
    name: `settings-${section}`,
    path: "/",
    hash: `#/settings/${section}`,
    scenario: "workspace",
    time: "2026-11-26T09:42:00Z",
  })),
  // The assistant's program is not there, or is signed in to by hand: the steps are not the same on every system.
  { name: "settings-assistant-missing-windows", path: "/", hash: "#/settings/assistant", scenario: "agy-missing-windows", time: "2026-11-26T09:42:00Z", os: "windows", act: tall },
  { name: "settings-assistant-missing-mac", path: "/", hash: "#/settings/assistant", scenario: "agy-missing", time: "2026-11-26T09:42:00Z", os: "mac", act: tall },
  { name: "settings-assistant-missing-linux", path: "/", hash: "#/settings/assistant", scenario: "agy-missing", time: "2026-11-26T09:42:00Z", os: "linux", act: tall },
  {
    name: "settings-assistant-by-hand",
    path: "/",
    hash: "#/settings/assistant",
    scenario: "agy-unverified",
    time: "2026-11-26T09:42:00Z",
    os: "windows",
    act: async (page) => {
      await page.getByRole("button", { name: /^(How to sign in|Come accedere)$/ }).click();
    },
  },
  { name: "settings-assistant-login", path: "/", hash: "#/settings/assistant", scenario: "signin-login", time: "2026-11-26T09:42:00Z", os: "windows" },
  // What each calendar records and what it does not, and the question for one connected before that was asked.
  {
    name: "settings-calendars-empty",
    path: "/",
    hash: "#/settings/calendars",
    scenario: "no-calendar",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.locator("main form button[aria-expanded]").click();
    },
  },
  { name: "settings-calendars-mixed", path: "/", hash: "#/settings/calendars", scenario: "calendar-mixed", time: "2026-11-26T09:42:00Z" },
  { name: "settings-calendars-search", path: "/", hash: "#/settings/calendars", scenario: "calendar-mixed", time: "2026-11-26T09:42:00Z", act: search },
  {
    // What the assistant proposes for the calendar, beside it.
    name: "settings-calendars-proposal",
    path: "/",
    hash: "#/settings/calendars",
    scenario: "calendar-mixed",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await openAssistant(page);
      await page.getByRole("complementary").getByRole("button", { name: /^(Record|Registra) 1 / }).click();
    },
  },
  { name: "settings-calendars-ask", path: "/", hash: "#/settings/calendars", scenario: "calendar-mixed", time: "2026-11-26T09:42:00Z", act: ask },
  { name: "settings-calendars-nothing", path: "/", hash: "#/settings/calendars", scenario: "calendar-nothing", time: "2026-11-26T09:42:00Z" },
  { name: "settings-calendars-old", path: "/", hash: "#/settings/calendars", scenario: "calendar-old", time: "2026-11-26T09:42:00Z" },
  {
    name: "settings-calendars-old-narrow",
    path: "/",
    hash: "#/settings/calendars",
    scenario: "calendar-old",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.setViewportSize({ width: 960, height: 640 });
      await openAssistant(page);
    },
  },
  { name: "today-calendar-old", path: "/", hash: "#/today", scenario: "calendar-old", time: "2026-11-26T09:42:00Z" },
  { name: "calendar-nothing", path: "/", hash: "#/calendar", scenario: "calendar-nothing", time: "2026-11-26T09:42:00Z" },
  // The ⋯ of a course, beside its title and in the sidebar.
  {
    name: "courses-menu",
    path: "/",
    hash: "#/courses/STAT/lessons",
    scenario: "course",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.locator("main").getByRole("button", { name: /Statistics$/ }).first().click();
      await page.getByRole("menu").waitFor();
    },
  },
  {
    name: "courses-menu-sidebar",
    path: "/",
    hash: "#/courses/STAT/lessons",
    scenario: "course",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.getByRole("navigation").first().getByRole("button", { name: /Microeconomics$/ }).click();
      await page.getByRole("menu").waitFor();
    },
  },
  {
    name: "courses-general-assistant",
    path: "/",
    hash: "#/courses/STAT/general",
    scenario: "course",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.setViewportSize({ width: 960, height: 640 });
      await openAssistant(page);
    },
  },
  { name: "feedback", path: "/", hash: "#/today", scenario: "default", time: "2026-11-26T09:42:00Z", act: openFeedback },
  {
    name: "feedback-preview",
    path: "/",
    hash: "#/today",
    scenario: "default",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await writeFeedback(page);
      await page.getByRole("dialog").getByRole("button", { name: /^(See exactly|Vedi esattamente)/ }).click();
    },
  },
  {
    name: "feedback-empty",
    path: "/",
    hash: "#/today",
    scenario: "default",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await openFeedback(page);
      await send(page);
    },
  },
  {
    name: "feedback-sent",
    path: "/",
    hash: "#/today",
    scenario: "default",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await writeFeedback(page);
      await send(page);
      await page.getByRole("dialog").getByRole("status").first().waitFor();
    },
  },
  {
    name: "feedback-saved",
    path: "/",
    hash: "#/today",
    scenario: "feedback-offline",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await writeFeedback(page);
      await send(page);
      await page.getByRole("dialog").getByRole("status").first().waitFor();
    },
  },
  {
    name: "feedback-narrow",
    path: "/",
    hash: "#/today",
    scenario: "default",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.setViewportSize({ width: 960, height: 640 });
      await openAssistant(page);
      await openFeedback(page);
    },
  },
  {
    // The narrowest window, with enlarged text: the button of the sidebar beside the assistant.
    name: "feedback-button-narrow",
    path: "/",
    hash: "#/today",
    scenario: "default",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.setViewportSize({ width: 768, height: 512 });
      await openAssistant(page);
    },
  },
  {
    name: "palette",
    path: "/",
    hash: "#/today",
    scenario: "default",
    time: "2026-11-26T09:42:00Z",
    act: async (page) => {
      await page.keyboard.press("ControlOrMeta+k");
      await page.getByRole("dialog").waitFor();
      await page.keyboard.type("stat");
    },
  },
];

SCENES.push(...WORKSPACE_SCENES);

// Course and lesson scenes, rendered by lessons.shots.ts.

/** One interaction before or between screenshots. Labels come from the catalog, so EN and IT share steps. */
export type SceneStep =
  | { click: (t: Messages) => string; role?: "button" | "link" | "checkbox" | "menuitem" | "radio"; inDialog?: boolean }
  | { fill: (t: Messages) => string; value: string }
  | { press: string }
  /** Advance the fake clock (flow scenes only): timers, job stages and elapsed times move. */
  | { advance: number }
  /** Another page of the app, while the job goes on. */
  | { go: string }
  | { shot: string };

export interface FlowScene {
  /** Used when the steps take no `shot`: one screenshot at the end. */
  name: string;
  hash: string;
  scenario: string;
  time: string;
  /** Run the mock's timers on a fake clock (`?simulate=1&stage=`), for live notes jobs. */
  live?: boolean;
  steps?: SceneStep[];
}

const T0 = "2026-11-26T09:42:00Z";
const outcome = (name: string, scenario: string, steps: SceneStep[] = [{ click: (t) => t.lesson.rail.seeDetails }]): FlowScene => ({
  name,
  hash: "#/lessons/STAT-L06",
  scenario,
  time: T0,
  // The page as the student finds it, then the sheet.
  steps: [{ shot: `${name}-page` }, ...steps, { shot: name }],
});

export const LESSON_SCENES: FlowScene[] = [
  { name: "courses", hash: "#/courses", scenario: "course", time: T0 },
  { name: "courses-lessons", hash: "#/courses/STAT/lessons", scenario: "course", time: T0 },
  { name: "courses-lessons-missing", hash: "#/courses/STAT/lessons", scenario: "generate", time: T0, steps: [{ shot: "courses-lessons-missing" }, { click: (t) => t.courses.lessons.missing(1) }, { shot: "courses-lessons-missing-sheet" }] },
  {
    name: "courses-lessons-selected",
    hash: "#/courses/STAT/lessons",
    scenario: "course",
    time: T0,
    steps: [
      { click: (t) => t.courses.lessons.selectRow(4), role: "checkbox" },
      { click: (t) => t.courses.lessons.selectRow(5), role: "checkbox" },
      { click: (t) => t.courses.lessons.selectRow(6), role: "checkbox" },
      { shot: "courses-lessons-selected" },
      { click: (t) => t.courses.lessons.generateFor(3) },
      { shot: "courses-generate-lessons" },
    ],
  },
  { name: "courses-notes", hash: "#/courses/STAT/notes", scenario: "course", time: T0 },
  { name: "courses-notes-history", hash: "#/courses/STAT/notes", scenario: "course", time: T0, steps: [{ click: (t) => t.courses.history }, { shot: "courses-notes-history" }] },
  { name: "courses-notes-undo", hash: "#/courses/STAT/notes", scenario: "course", time: T0, steps: [{ click: (t) => t.courses.undoLast }, { shot: "courses-notes-undo" }] },
  { name: "courses-general", hash: "#/courses/STAT/general", scenario: "course", time: T0 },
  { name: "courses-style", hash: "#/courses/STAT/style", scenario: "course", time: T0 },
  { name: "courses-profile", hash: "#/courses/STAT/profile", scenario: "course", time: T0 },
  { name: "courses-files", hash: "#/courses/STAT/files", scenario: "course", time: T0 },
  { name: "courses-files-preview", hash: "#/courses/STAT/files", scenario: "course", time: T0, steps: [{ click: (t) => t.courses.files.changeLabel.materials }, { shot: "courses-files-preview" }] },
  { name: "courses-files-recordings", hash: "#/courses/STAT/files", scenario: "course", time: T0, steps: [{ click: (t) => t.courses.files.changeLabel.recordings }, { shot: "courses-files-recordings" }] },
  { name: "courses-files-word", hash: "#/courses/STAT/files", scenario: "course", time: T0, steps: [{ click: (t) => t.courses.files.changeLabel.handout_file }, { shot: "courses-files-word" }] },

  { name: "lesson", hash: "#/lessons/STAT-L07", scenario: "generate", time: T0 },
  { name: "lesson-transcribing", hash: "#/lessons/STAT-L07", scenario: "default", time: T0 },
  { name: "lesson-no-audio", hash: "#/lessons/MICRO-L03", scenario: "course", time: T0 },
  { name: "lesson-sources", hash: "#/lessons/CORPFIN-L02", scenario: "course", time: T0 },
  {
    name: "lesson-search",
    hash: "#/lessons/STAT-L07",
    scenario: "generate",
    time: T0,
    steps: [{ press: "Control+f" }, { fill: (t) => t.lesson.search.label, value: "null" }, { press: "Enter" }, { shot: "lesson-search" }],
  },
  { name: "lesson-menu", hash: "#/lessons/STAT-L07", scenario: "generate", time: T0, steps: [{ click: (t) => t.lesson.menu.label }, { shot: "lesson-menu" }] },
  {
    name: "lesson-generate",
    hash: "#/lessons/STAT-L07",
    scenario: "generate",
    time: T0,
    steps: [{ click: (t) => t.lesson.generateNotes }, { shot: "lesson-generate" }, { click: (t) => t.lesson.generate.more, inDialog: true }, { shot: "lesson-generate-more" }],
  },
  {
    name: "lesson-stage",
    hash: "#/lessons/STAT-L07",
    scenario: "generate",
    time: T0,
    live: true,
    steps: [
      { click: (t) => t.lesson.generateNotes },
      { advance: 1_000 },
      { click: (t) => t.lesson.generate.start, inDialog: true },
      { advance: 30_000 },
      { shot: "lesson-stage-checking" },
      { advance: 218_000 },
      { shot: "lesson-stage-writing" },
      { click: (t) => t.lesson.generate.minimize, inDialog: true },
      { advance: 5_000 },
      { shot: "lesson-writing" },
      { click: (t) => t.lesson.rail.showProgress },
      { advance: 229_000 },
      { shot: "lesson-stage-formatting" },
      { advance: 66_000 },
      { shot: "lesson-stage-updating" },
      { advance: 22_000 },
      { shot: "lesson-outcome-completed" },
      { press: "Escape" },
      { advance: 10_000 },
      { shot: "lesson-ready" },
    ],
  },
  {
    name: "lesson-process",
    hash: "#/lessons/STAT-L07",
    scenario: "to-transcribe",
    time: T0,
    live: true,
    steps: [
      { shot: "lesson-to-transcribe" },
      { click: (t) => t.lesson.transcribeAndNotes },
      { advance: 1_000 },
      { shot: "lesson-process-sheet" },
      { click: (t) => t.lesson.transcribeAndNotes, inDialog: true },
      { advance: 60_000 },
      { shot: "lesson-process-running" },
      { click: (t) => t.lesson.generate.minimize, inDialog: true },
      { advance: 8_000 },
      { shot: "lesson-process-transcribing" },
      { go: "#/today" },
      { shot: "today-process-transcribing" },
    ],
  },
  outcome("lesson-outcome-warnings", "notes-warnings", [{ click: (t) => t.lesson.rail.seePoints }]),
  { name: "lesson-outcome-transcript", hash: "#/lessons/DIRCOM-L02", scenario: "notes-transcript", time: T0 },
  outcome("lesson-outcome-quota", "notes-quota"),
  outcome("lesson-outcome-auth", "notes-auth"),
  outcome("lesson-outcome-network", "notes-network"),
  outcome("lesson-outcome-sleep", "notes-sleep"),
  outcome("lesson-outcome-conflict", "notes-conflict"),
  outcome("lesson-outcome-review", "notes-review"),
  outcome("lesson-outcome-stopped", "notes-stopped"),
  {
    name: "lesson-outcome-approval",
    hash: "#/lessons/STAT-L06",
    scenario: "approval",
    time: T0,
    steps: [{ click: (t) => t.lesson.rail.reviewNotes }, { shot: "lesson-outcome-approval" }, { click: (t) => t.lesson.outcome.openPreview, inDialog: true }, { shot: "lesson-outcome-approve" }],
  },
  {
    name: "lesson-declined",
    hash: "#/lessons/STAT-L06",
    scenario: "approval",
    time: T0,
    steps: [
      { click: (t) => t.lesson.rail.reviewNotes },
      { click: (t) => t.lesson.outcome.decline, inDialog: true },
      { shot: "lesson-declined" },
      { click: (t) => t.lesson.rail.writeAgain },
      { shot: "lesson-declined-again" },
    ],
  },
];
