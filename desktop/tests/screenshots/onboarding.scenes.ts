/**
 * Onboarding screenshot scenes. Each scene opens one step with a
 * fixture scenario, a seeded onboarding.json and, when needed, a few clicks. File names:
 * tests/shots/onboarding-<step>-<state>-<lang>-<theme>.png.
 */
import type { Page } from "@playwright/test";

import {
  DEFAULT_STYLE,
  EMPTY_RECORD,
  applySaved,
  defaultCourse,
  markStep,
  pendingOps,
  type OnboardingRecord,
  type StepId,
} from "../../src/features/onboarding/model";
import { en } from "../../src/i18n/en";
import { it } from "../../src/i18n/it";
import { WELCOME_STEPS } from "../../src/state/routes";
import type { Os } from "./scenes";

export type ShotLang = "en" | "it";

/** The keys that the page teaches, which are not the same on a Mac. */
export async function pressRecordShortcut(page: Page): Promise<void> {
  const mac = await page.evaluate(() => navigator.platform.startsWith("Mac"));
  await page.keyboard.press(mac ? "Alt+Shift+Meta+KeyR" : "Alt+Shift+KeyR");
}

export interface OnboardingScene {
  /** `<step>-<state>` */
  name: string;
  step: StepId;
  /** In the window of a course added later (`#/courses/new/<step>`), with its own draft. */
  later?: boolean;
  scenario: string;
  time: string;
  os?: Os;
  seed?: (lang: ShotLang) => OnboardingRecord;
  act?: (page: Page, lang: ShotLang) => Promise<void>;
}

const TIME = "2026-11-26T09:42:00Z";
const strings = { en, it } as const;
const labels = { goalLabel: (goal: string) => goal, goalsPrefix: "" };

function course(lang: ShotLang) {
  return {
    ...defaultCourse(lang),
    name: "Statistics",
    kind: "quantitative" as const,
    examFormat: lang === "it" ? "Scritto con esercizi" : "Written exam with exercises",
    hardTopics: lang === "it" ? ["Test d'ipotesi", "Regressione"] : ["Hypothesis tests", "Regression"],
    anythingElse: lang === "it" ? "Il professore parte sempre da un caso reale. All'esame contano gli esercizi, le dimostrazioni no." : "The lecturer always starts from a real case. The exam is about exercises, not proofs.",
  };
}

/** Every step before `step` done, answers filled in, and (by default) already saved. */
export function through(step: StepId, lang: ShotLang, patch: Partial<OnboardingRecord> = {}, saved = true): OnboardingRecord {
  let record: OnboardingRecord = { ...EMPTY_RECORD, language: lang, provider: "claude", course: course(lang), style: DEFAULT_STYLE, ...patch };
  for (const id of WELCOME_STEPS) {
    if (id === step) break;
    record = markStep(record, id, "done");
  }
  if (saved) for (const op of pendingOps(record, labels)) record = applySaved(record, op, "STAT");
  return record;
}

const early = (step: StepId) => (lang: ShotLang) => through(step, lang, { course: null, style: null });
const agy = (step: StepId) => (lang: ShotLang) => ({ ...early(step)(lang), provider: "agy" as const });
/** A calendar that is connected already, read from `scenario`. */
const connected = (lang: ShotLang) => through("schedule", lang, { calendar: { url: "https://calendar.example.org/my-calendar/basic.ics", sourceID: "personal" } });
const openSetup = async (page: Page) => {
  // Not the first button of the bar: while the setup status loads, that is the one of the reports.
  await page.locator("header button[aria-haspopup=dialog][aria-expanded]").click();
  await page.getByRole("dialog").waitFor();
};

export const ONBOARDING_SCENES: OnboardingScene[] = [
  { name: "language-default", step: "language", scenario: "first-run", time: TIME },
  { name: "assistant-default", step: "assistant", scenario: "first-run", time: TIME, seed: early("assistant") },
  {
    name: "assistant-setup-running",
    step: "assistant",
    scenario: "setup-running",
    time: TIME,
    seed: (lang) => ({ ...early("assistant")(lang), provider: "claude" }),
    act: openSetup,
  },
  { name: "assistant-setup-waiting", step: "assistant", scenario: "setup-waiting", time: TIME, seed: (lang) => ({ ...early("assistant")(lang), provider: "claude" }), act: openSetup },
  { name: "assistant-setup-failed", step: "assistant", scenario: "setup-failed", time: TIME, seed: (lang) => ({ ...early("assistant")(lang), provider: "claude" }), act: openSetup },
  { name: "sign-in-login", step: "sign-in", scenario: "signin-login", time: TIME, seed: early("sign-in") },
  { name: "sign-in-missing", step: "sign-in", scenario: "signin-missing", time: TIME, seed: early("sign-in") },
  { name: "sign-in-incompatible", step: "sign-in", scenario: "signin-incompatible", time: TIME, seed: early("sign-in") },
  { name: "sign-in-unverified", step: "sign-in", scenario: "signin-unverified", time: TIME, seed: (lang) => ({ ...early("sign-in")(lang), provider: "agy" }) },
  { name: "sign-in-missing-agy-windows", step: "sign-in", scenario: "agy-missing-windows", time: TIME, os: "windows", seed: agy("sign-in") },
  { name: "sign-in-missing-agy-mac", step: "sign-in", scenario: "agy-missing", time: TIME, os: "mac", seed: agy("sign-in") },
  { name: "sign-in-missing-agy-linux", step: "sign-in", scenario: "agy-missing", time: TIME, os: "linux", seed: agy("sign-in") },
  { name: "sign-in-missing-codex-windows", step: "sign-in", scenario: "codex-missing-windows", time: TIME, os: "windows", seed: (lang) => ({ ...early("sign-in")(lang), provider: "codex" }) },
  {
    // The smallest window: what is under the fold has to look like it goes on.
    name: "sign-in-missing-small",
    step: "sign-in",
    scenario: "agy-missing-windows",
    time: TIME,
    os: "windows",
    seed: agy("sign-in"),
    act: async (page) => {
      await page.setViewportSize({ width: 960, height: 640 });
    },
  },
  { name: "sign-in-by-hand-windows", step: "sign-in", scenario: "agy-unverified", time: TIME, os: "windows", seed: agy("sign-in") },
  { name: "sign-in-by-hand-mac", step: "sign-in", scenario: "agy-unverified", time: TIME, os: "mac", seed: agy("sign-in") },
  { name: "sign-in-by-hand-linux", step: "sign-in", scenario: "agy-unverified", time: TIME, os: "linux", seed: agy("sign-in") },
  { name: "sign-in-ready", step: "sign-in", scenario: "default", time: TIME, seed: early("sign-in") },
  { name: "privacy-default", step: "privacy", scenario: "setup-running", time: TIME, seed: early("privacy") },
  { name: "studies-default", step: "studies", scenario: "setup-running", time: TIME, seed: early("studies") },
  {
    name: "studies-filled",
    step: "studies",
    scenario: "setup-running",
    time: TIME,
    seed: (lang) => ({
      ...early("studies")(lang),
      studies: { background: lang === "it" ? "Economia, secondo anno. Lavoro part-time." : "Economics, second year. I work part-time.", goals: ["exam", "understanding"] },
    }),
  },
  { name: "course-default", step: "course", scenario: "first-run", time: TIME, seed: early("course") },
  {
    name: "course-error",
    step: "course",
    scenario: "first-run",
    time: TIME,
    seed: early("course"),
    act: async (page, lang) => {
      await page.getByRole("button", { name: strings[lang].common.continue, exact: true }).click();
      await page.getByRole("alert").waitFor();
    },
  },
  { name: "course-filled", step: "course", scenario: "first-run", time: TIME, seed: (lang) => through("course", lang, { style: null }, false) },
  { name: "style-default", step: "style", scenario: "setup-running", time: TIME, seed: (lang) => through("style", lang, {}, false) },
  {
    name: "style-lists",
    step: "style",
    scenario: "default",
    time: TIME,
    seed: (lang) => through("style", lang, { style: { ...DEFAULT_STYLE, detail: "detailed", layout: "lists", images: "explained", recapLanguage: "it", questions: 3 } }, false),
  },
  { name: "files-wait", step: "files", scenario: "setup-running", time: TIME, seed: (lang) => through("files", lang, {}, false) },
  { name: "files-empty", step: "files", scenario: "default", time: TIME, seed: (lang) => through("files", lang) },
  {
    name: "files-found",
    step: "files",
    scenario: "default",
    time: TIME,
    seed: (lang) => through("files", lang, { folder: { path: "~/Documents/University/Statistics", reviewFirst: false } }),
    act: async (page, lang) => {
      await page.getByRole("list", { name: strings[lang].onboarding.files.ownersLabel }).waitFor();
    },
  },
  {
    name: "files-notes",
    step: "files",
    scenario: "files-selection",
    time: TIME,
    seed: (lang) => through("files", lang, { folder: { path: "~/Documents/University/Statistics", reviewFirst: false } }),
    act: async (page) => {
      await page.getByRole("radio", { name: "Esercizi svolti.docx" }).click();
    },
  },
  { name: "word-new", step: "word", scenario: "default", time: TIME, seed: (lang) => through("word", lang, { folder: { path: "", reviewFirst: false, recordings: "" } }) },
  {
    name: "word-existing",
    step: "word",
    scenario: "files-selection",
    time: TIME,
    seed: (lang) => through("word", lang, { folder: { path: "~/Documents/University/Statistics", reviewFirst: true, recordings: "", word: "~/Documents/University/Statistics/Esercizi svolti.docx" } }),
    act: async (page) => {
      await page.getByRole("status").waitFor();
    },
  },
  { name: "schedule-default", step: "schedule", scenario: "default", time: TIME, seed: (lang) => through("schedule", lang) },
  {
    name: "schedule-google",
    step: "schedule",
    scenario: "default",
    time: TIME,
    seed: (lang) => through("schedule", lang),
    act: async (page, lang) => {
      await page.getByRole("radio", { name: strings[lang].onboarding.schedule.tabs.google }).click();
    },
  },
  {
    name: "schedule-error",
    step: "schedule",
    scenario: "schedule-error",
    time: TIME,
    seed: (lang) => through("schedule", lang),
    act: async (page, lang) => {
      await page.locator("#calendar-url").fill("https://calendar.google.com/calendar/embed?src=classes");
      await page.getByRole("button", { name: strings[lang].onboarding.schedule.connect, exact: true }).click();
      await page.getByRole("alert").waitFor();
    },
  },
  {
    name: "schedule-preview",
    step: "schedule",
    scenario: "default",
    time: TIME,
    seed: (lang) => through("schedule", lang),
    act: async (page, lang) => {
      await page.locator("#calendar-url").fill("https://timetable.example.org/statistics.ics");
      await page.getByRole("button", { name: strings[lang].onboarding.schedule.connect, exact: true }).click();
      await page.getByRole("button", { name: strings[lang].onboarding.schedule.looksRight }).waitFor();
    },
  },
  { name: "schedule-mixed", step: "schedule", scenario: "calendar-mixed", time: TIME, seed: connected },
  {
    name: "schedule-ask",
    step: "schedule",
    scenario: "calendar-nothing",
    time: TIME,
    seed: connected,
    act: async (page, lang) => {
      await page.getByRole("button", { name: new RegExp(`^${strings[lang].calendar.titles.isLesson}`) }).first().click();
    },
  },
  { name: "schedule-nothing", step: "schedule", scenario: "calendar-nothing", time: TIME, seed: connected },
  { name: "microphone-intro-windows", step: "microphone", scenario: "default", time: TIME, os: "windows", seed: (lang) => through("microphone", lang) },
  { name: "microphone-intro-mac", step: "microphone", scenario: "default", time: TIME, os: "mac", seed: (lang) => through("microphone", lang) },
  { name: "microphone-intro", step: "microphone", scenario: "default", time: TIME, seed: (lang) => through("microphone", lang) },
  { name: "microphone-recording", step: "microphone", scenario: "mic-recording", time: TIME, seed: (lang) => through("microphone", lang, { micTestAt: Date.parse("2026-11-26T09:41:40Z") }) },
  {
    name: "microphone-playback",
    step: "microphone",
    scenario: "mic-recorded",
    time: TIME,
    seed: (lang) => through("microphone", lang, { micTestAt: Date.parse("2026-11-26T09:40:20Z") }),
    act: async (page, lang) => {
      await page.getByRole("button", { name: strings[lang].onboarding.microphone.play }).click();
    },
  },
  { name: "microphone-denied", step: "microphone", scenario: "mic-denied", time: TIME, seed: (lang) => through("microphone", lang) },
  { name: "automatic-default", step: "automatic", scenario: "default", time: TIME, seed: (lang) => through("automatic", lang) },
  {
    name: "automatic-shortcut",
    step: "automatic",
    scenario: "default",
    time: TIME,
    seed: (lang) => through("automatic", lang, { calendar: { url: "https://timetable.example.org/statistics.ics", sourceID: "timetable" } }),
    act: pressRecordShortcut,
  },
  { name: "first-notes-default", step: "first-notes", scenario: "default", time: TIME, seed: (lang) => through("first-notes", lang) },
  {
    name: "first-notes-file",
    step: "first-notes",
    scenario: "default",
    time: TIME,
    seed: (lang) => through("first-notes", lang),
    act: async (page, lang) => {
      await page.getByRole("radio", { name: new RegExp(strings[lang].onboarding.firstNotes.have.title) }).click();
      await page.locator("input[type=file]").setInputFiles({ name: "Statistics lesson 1.m4a", mimeType: "audio/mp4", buffer: Buffer.from("mock") });
    },
  },
  {
    name: "feedback",
    step: "assistant",
    scenario: "first-run",
    time: TIME,
    seed: early("assistant"),
    act: async (page, lang) => {
      await page.getByRole("button", { name: strings[lang].feedback.label }).click();
      await page.getByRole("dialog").getByRole("textbox").first().waitFor();
    },
  },
  { name: "new-course", step: "course", later: true, scenario: "workspace", time: TIME },
  {
    name: "new-course-leave",
    step: "course",
    later: true,
    scenario: "workspace",
    time: TIME,
    act: async (page, lang) => {
      await page.getByRole("textbox", { name: new RegExp(`^${strings[lang].onboarding.course.name}`) }).fill(lang === "it" ? "Econometria" : "Econometrics");
      await page.getByRole("button", { name: strings[lang].common.cancel }).click();
      await page.getByRole("alertdialog").waitFor();
    },
  },
  {
    name: "new-course-files",
    step: "course",
    later: true,
    scenario: "workspace",
    time: TIME,
    act: async (page, lang) => {
      const t = strings[lang];
      await page.getByRole("textbox", { name: new RegExp(`^${t.onboarding.course.name}`) }).fill(lang === "it" ? "Econometria" : "Econometrics");
      await page.getByRole("button", { name: t.common.continue, exact: true }).click();
      await page.getByRole("button", { name: t.onboarding.style.use }).click();
      await page.getByRole("button", { name: t.onboarding.newCourse.later }).waitFor();
      await page.getByRole("radiogroup").first().waitFor();
    },
  },
  {
    name: "ready-default",
    step: "ready",
    scenario: "default",
    time: TIME,
    seed: (lang) => {
      let record = through("ready", lang, { calendar: { url: "https://timetable.example.org/statistics.ics", sourceID: "timetable" } });
      for (const step of ["studies", "automatic", "first-notes"] as const) record = markStep(record, step, "skipped");
      return record;
    },
  },
];
