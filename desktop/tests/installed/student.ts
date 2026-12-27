/** What a student does in the installed app of Windows: the first launch and the ways to a lesson. Each walk starts from here. */
import { existsSync, readdirSync } from "node:fs";

import { expect, type Page } from "@playwright/test";

import { en, type Messages } from "../../src/i18n/en";
import { refusalInEnglish } from "../../src/i18n/engine.en";
import { desk, python, sleep, type Walk } from "./app";

/** Eleven seconds of a public speech in English. */
export const SPEECH = process.env.MYNOTES_SPEECH ?? "";
/** What a computer without a microphone has to say. */
export const NO_SOUND = refusalInEnglish("RECORDING_NO_SOUND") ?? "";

export const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true }).first();
export const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).first().click();
export const radio = (page: Page, name: string) => page.getByRole("radio", { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) }).first().click();

export interface Answers {
  italian?: boolean;
  /** An agent is there and signed in. */
  agent?: boolean;
  /** The folder of the course, chosen in the window of Windows. */
  folder?: string;
  /** What to do on the page of the first notes; without it they wait. */
  recording?: string;
  /** This computer has a microphone, and somebody is speaking. */
  microphone?: boolean;
  /** The speech model and LibreOffice are not on this computer. */
  noModel?: boolean;
  /** Stops here: nothing after this page is asked. */
  until?: "word";
}

/** The first launch, page by page, until Today. */
export async function firstLaunch(w: Walk, t: Messages, answers: Answers = {}): Promise<void> {
  const o = t.onboarding;
  await w.must("opens", (page) => expect(heading(page, en.onboarding.steps.language)).toBeVisible({ timeout: 90_000 }), true);
  w.screen("opens");
  if (answers.italian) await w.must("italian", async (page) => {
    await page.getByText("Italiano", { exact: true }).click();
    await expect(heading(page, o.steps.language)).toBeVisible();
  });
  await w.must("assistant", async (page) => {
    await press(page, o.getStarted);
    await expect(heading(page, o.steps.assistant)).toBeVisible();
    await press(page, o.assistant.which);
    if (answers.noModel) await expect(page.getByText(o.assistant.missing(`${o.assistant.sizes.speech}, ${o.assistant.sizes.office}`))).toBeVisible({ timeout: 40_000 });
  });
  await w.must("sign-in", async (page) => {
    await radio(page, o.assistant.providers.claude.name);
    await press(page, t.common.continue);
    // Without the assistant the page is the one that installs it, once the check has said that it is missing.
    await expect(heading(page, answers.agent ? o.signIn.title("Claude Code") : t.install.title("Claude Code"))).toBeVisible({ timeout: 60_000 });
    if (answers.noModel) await expect(page.getByRole("button", { name: o.setup.speech })).toBeVisible();
    if (answers.agent) await expect(page.getByText(o.signIn.ready("Claude Code"))).toBeVisible({ timeout: 60_000 });
  });
  await w.must("privacy", async (page) => {
    if (answers.agent) await page.getByRole("button", { name: t.common.continue, exact: true }).click({ timeout: 3_000 }).catch(() => undefined); // It goes on by itself too.
    else await press(page, o.signIn.later);
    await expect(heading(page, o.steps.privacy)).toBeVisible();
  });
  await w.must("studies", async (page) => {
    await press(page, o.privacy.accept);
    await expect(heading(page, o.steps.studies)).toBeVisible();
    await page.getByLabel(o.studies.label).fill(answers.italian ? "Economia, secondo anno. È difficile la statistica." : "Second-year economics.");
    await page.getByText(o.studies.goals.exam, { exact: true }).click();
  });
  await w.must("course", async (page) => {
    await press(page, t.common.continue);
    await expect(heading(page, o.steps.course)).toBeVisible();
    await page.getByLabel(o.course.name).fill(answers.italian ? "Storia dell'università e società" : "Statistics");
    await press(page, o.course.details);
  });
  await w.must("style", async (page) => {
    await press(page, t.common.continue);
    await expect(heading(page, o.steps.style)).toBeVisible();
    await page.getByText(o.style.layouts.lists, { exact: true }).click();
  });
  await w.must("files", async (page) => {
    await press(page, o.style.use);
    await expect(heading(page, o.steps.files)).toBeVisible({ timeout: 180_000 });
  });
  if (answers.folder) await w.must("files-chosen", async (page) => {
    await press(page, o.files.choose);
    w.note(`the window to choose a folder: ${desk("choose", answers.folder, w.path("choose-folder-screen"))}`);
    await expect(page.getByText(/2 slide|2 PDF|2 slides/)).toBeVisible({ timeout: 60_000 });
  });
  await w.must("word", async (page) => {
    await press(page, t.common.continue);
    await expect(heading(page, o.steps.word)).toBeVisible({ timeout: 60_000 });
  });
  if (answers.until === "word") return;
  await w.must("schedule", async (page) => {
    await press(page, t.common.continue);
    await expect(heading(page, o.steps.schedule)).toBeVisible({ timeout: 60_000 });
  });
  await w.must("microphone", async (page) => {
    await press(page, o.window.skip);
    await expect(heading(page, o.steps.microphone)).toBeVisible();
  });
  if (answers.microphone) {
    await w.must("microphone-test", async (page) => {
      await press(page, o.microphone.test);
      await expect(page.getByRole("timer")).toBeVisible({ timeout: 60_000 });
      await sleep(5_000);
    });
    await w.must("microphone-tested", (page) => expect(page.getByText(o.microphone.question)).toBeVisible({ timeout: 120_000 }));
    await w.must("microphone-heard", async (page) => {
      await press(page, o.microphone.play);
      await expect(page.getByRole("group", { name: o.microphone.player })).toContainText(/0:0[3-9] \/ /);
    });
  } else if (!answers.agent) await w.step("microphone-test", async (page) => {
    await press(page, o.microphone.test);
    await expect(page.getByText(NO_SOUND)).toBeVisible({ timeout: 60_000 });
  });
  await w.must("automatic", async (page) => {
    await press(page, answers.microphone ? o.microphone.yes : o.window.skip);
    await expect(heading(page, o.steps.automatic)).toBeVisible();
    desk("front");
    desk("keys", "alt+shift+r"); // The keys of the computer: Windows gives them to the app, not to its page.
    await expect(page.getByText(o.automatic.shortcutDone)).toBeVisible();
  });
  await w.must("first-notes", async (page) => {
    // With a microphone lessons record by themselves; the test may have turned that on already.
    if (answers.microphone) await page.getByRole("button", { name: o.automatic.turnOn, exact: true }).or(page.getByRole("button", { name: t.common.continue, exact: true })).first().click();
    else await press(page, o.automatic.notNow);
    await expect(heading(page, o.steps["first-notes"])).toBeVisible({ timeout: 60_000 });
    await radio(page, o.firstNotes.have.title);
  });
  if (answers.recording) await w.must("first-notes-chosen", async (page) => {
    await press(page, t.common.chooseFiles);
    w.note(`the window to choose a file: ${desk("choose", answers.recording, w.path("choose-file-screen"))}`);
    await expect(page.getByText(o.firstNotes.chosen)).toBeVisible();
  });
  await w.must("ready", async (page) => {
    if (answers.recording) await press(page, o.firstNotes.generate);
    else {
      await radio(page, o.firstNotes.later.title);
      await press(page, o.firstNotes.finish);
    }
    await expect(heading(page, o.steps.ready)).toBeVisible({ timeout: 60_000 });
  });
  await w.must("today", async (page) => {
    await press(page, o.ready.open);
    await expect(heading(page, t.today.title)).toBeVisible();
  });
}

export const courseCode = (): string => python("import json,os;from pathlib import Path;print(json.loads((Path(os.environ['LOCALAPPDATA'])/'MyNotes/workspace/config/settings.json').read_text('utf-8'))['courses'][0]['code'])");
/** What the engine said of the jobs that did not end well; the app does not show it. */
export const JOBS = `import json,os
from pathlib import Path
for path in sorted((Path(os.environ["LOCALAPPDATA"]) / "MyNotes").rglob("job-*.json")):
    job, error = json.loads(path.read_text("utf-8")), path.with_suffix(".err")
    if job.get("state") != "COMPLETED": print(job.get("method"), job.get("state"), error.read_text("utf-8", "replace")[-1500:] if error.is_file() else "")`;
export const docs = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder, { recursive: true, encoding: "utf8" }) : []);

/** Opens the page of the lesson from the list of its course, as a student does. */
export async function openLesson(page: Page, w: Walk, code: string): Promise<void> {
  await w.go(`#/courses/${code}/lessons`);
  await page.locator('a[href^="#/lessons/"]').first().click();
  await expect(page).toHaveURL(/#\/lessons\//);
}
