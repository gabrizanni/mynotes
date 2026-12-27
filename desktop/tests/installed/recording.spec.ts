/**
 * A student without a calendar records a lesson on Windows: what the microphone hears becomes a text and a Word.
 * The computer hears what it plays (tests/installed_app/microphone.ps1); the recorder, the engine and the app are the real ones.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { en } from "../../src/i18n/en";
import { it as italian } from "../../src/i18n/it";
import { desk, LOCAL, PYTHON, python, sleep, TOOLS, Walk, windowNow } from "./app";
import { courseCode, firstLaunch, heading, JOBS, press, SPEECH } from "./student";

const powershell = (command: string, value: string, other = "") => ["powershell.exe", ["-NoProfile", "-Command", command], { env: { ...process.env, VALUE: value, OTHER: other } }] as const;

/** Somebody speaks near the microphone, again and again, until told to stop. */
function speaking(sound: string): () => void {
  const [program, args, options] = powershell("$voice = New-Object Media.SoundPlayer $env:VALUE; $voice.PlayLooping(); Start-Sleep 7200", sound);
  const voice = spawn(program, args, { ...options, stdio: "ignore" });
  return () => void voice.kill();
}

/** A lesson never says one sentence for three minutes: the voice of Windows reads a whole speech. */
function address(): string {
  const sound = join(process.env.RUNNER_TEMP ?? LOCAL, "address.wav");
  const [program, args, options] = powershell(
    "Add-Type -AssemblyName System.Speech; $voice = New-Object System.Speech.Synthesis.SpeechSynthesizer; $voice.Rate = -2; $voice.SetOutputToWaveFile($env:OTHER); $voice.Speak([IO.File]::ReadAllText($env:VALUE)); $voice.Dispose()",
    join(TOOLS, "address.txt"),
    sound,
  );
  execFileSync(program, args, options);
  return sound;
}

/** What the recorder kept, and the sound that is really in each file. */
const KEPT = `import json,os
from pathlib import Path
import av
for path in sorted((Path(os.environ["LOCALAPPDATA"]) / "MyNotes").rglob("sessions/*.json")):
    session = json.loads(path.read_text("utf-8")); output = Path(session.get("outputPath") or "none")
    seconds = 0
    if output.is_file():
        with av.open(str(output)) as sound: seconds = sound.duration / 1000000
    print(json.dumps({**{key: session.get(key) for key in ("status", "reason", "actualStart", "actualStop", "isTest", "partial")}, "file": output.name, "seconds": round(seconds, 1)}))`;

/** What is written in the Word of the course. */
const WORD = `import os
from pathlib import Path
from docx import Document
for path in sorted((Path(os.environ["USERPROFILE"]) / "Documents" / "MyNotes").rglob("*.docx")):
    if not path.name.startswith("~"): print(path.name, "/", " / ".join(p.text for p in Document(path).paragraphs if p.text.strip()))`;

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).first();

/** The recorder has finished: nothing records and nothing is being saved. */
async function saved(page: Page): Promise<void> {
  await expect(button(page, en.today.action.stop)).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByText(en.nav.recorderSaving)).toHaveCount(0, { timeout: 90_000 });
}

/** The words the real engine heard, or why there are none; then the lesson is played. */
async function heard(w: Walk, name: string, words: RegExp): Promise<void> {
  await w.step(`${name}-transcript`, async (page) => {
    const said = page.getByText(words).first();
    await expect(said.or(page.getByText(en.lesson.states.failedTitle)).or(page.getByText(en.lesson.states.problemTitle)).first()).toBeVisible({ timeout: 600_000 });
    await expect(said).toBeVisible();
  });
  await w.step(`${name}-playing`, async (page) => {
    await press(page, en.lesson.player.play);
    await expect.poll(async () => Number(await page.getByRole("slider", { name: en.lesson.player.position }).inputValue())).toBeGreaterThan(2);
  });
  await w.step(`${name}-paused`, (page) => press(page, en.lesson.player.pause));
}

/** From the sheet that is open to the notes in the Word of the course. */
async function notes(w: Walk, name: string, lesson: number, start: string): Promise<void> {
  await w.step(`${name}-notes`, async (page) => {
    await expect(page.getByRole("dialog").getByText(en.lesson.generate.quality).first()).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("button", { name: start, exact: true })).toBeEnabled();
  });
  await w.step(`${name}-notes-asked`, async (page) => {
    await page.getByRole("dialog").getByRole("button", { name: start, exact: true }).click();
    await sleep(3_000);
  });
  await w.step(`${name}-notes-written`, (page) =>
    expect(page.getByText(en.lesson.outcome.completed(en.common.lesson(lesson), 1)).or(page.getByText(/^Added\. \d+ things? to check\./)).first()).toBeVisible({ timeout: 900_000 }));
}

/** The page of a lesson, with no sheet over it. */
async function lessonPage(w: Walk, page: Page, lesson: string): Promise<void> {
  await page.keyboard.press("Escape");
  await w.go("#/today");
  await sleep(500);
  await w.go(`#/lessons/${lesson}`);
}

test.afterEach(() => void desk("quit"));

test("a lesson from the microphone to the Word, then one that records by itself", async () => {
  test.setTimeout(45 * 60_000);
  desk("fresh", "", "speech-models,office,checks");
  desk("screen", "1920x1080");
  if (!existsSync(join(LOCAL, "MyNotes", "speech-models"))) python("import sys; from mynotes.cli import main; sys.exit(main(['install-speech-model']))");
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(TOOLS, "agent_windows.ps1"), "-Python", PYTHON], { stdio: "inherit" });
  const speech = address();
  const w = new Walk("1-recording", en, italian);
  let silence = speaking(SPEECH);
  try {
    await w.open();
    await firstLaunch(w, en, { agent: true, microphone: true });
    const code = courseCode();

    await w.step("recording", async (page) => {
      await press(page, en.today.action.record);
      await expect(button(page, en.today.action.stop)).toBeVisible({ timeout: 40_000 });
      await sleep(40_000);
    });
    w.screen("recording");
    await w.step("recording-elsewhere", (page) => w.go("#/settings/recording").then(() => expect(heading(page, en.settings.sections.recording)).toBeVisible()));
    await w.step("stopped", async (page) => {
      await w.go("#/today");
      await press(page, en.today.action.stop);
      await sleep(1_500);
    });
    w.screen("stopped");
    await w.step("saved", saved);
    w.note(`recordings:\n${python(KEPT)}`);
    await w.step("saved-library", async (page) => {
      await w.go("#/library");
      await page.getByRole("main").getByRole("listitem").filter({ hasText: en.library.row.recorded }).first().getByRole("button").first().click();
      await expect(page.getByText(en.library.detail.assignTitle).first()).toBeVisible();
    });
    await w.step("saved-course", async (page) => {
      await page.getByLabel(en.library.detail.assignNumber).first().fill("1");
      await press(page, en.library.detail.assign);
      await expect(page.getByText(en.library.detail.assigned("Statistics"))).toBeVisible({ timeout: 30_000 });
    });
    silence();
    await w.step("recorded-lesson", async (page) => {
      await w.go(`#/lessons/${code}-L01`);
      await expect(page.getByText(en.lesson.states.notTranscribedTitle)).toBeVisible({ timeout: 60_000 });
    });
    await w.step("recorded-transcribing", async (page) => {
      await press(page, en.lesson.states.transcribeOnly);
      await expect(page.getByText(en.lesson.states.notTranscribedTitle)).toHaveCount(0);
    });
    await heard(w, "recorded", /your country/i);
    await press(w.page, en.lesson.generateNotes).catch(() => undefined);
    await notes(w, "recorded", 1, en.lesson.generate.start);
    await w.step("recorded-in-the-word", async (page) => {
      await lessonPage(w, page, `${code}-L01`);
      await expect(button(page, en.lesson.rail.openInWord)).toBeVisible({ timeout: 30_000 });
    });

    // Nobody touches anything from here: the lesson starts and ends as the timetable says, with the window closed.
    silence = speaking(speech);
    const minute = (after: number) => new Date(Math.floor(Date.now() / 60_000 + after) * 60_000);
    const [from, to] = [minute(2), minute(3)];
    const stop = to.getTime() + 120_000; // The recorder goes on for two minutes: teachers do too.
    const d = en.calendar.dialog;
    await w.step("lesson-to-schedule", async (page) => {
      await w.go("#/calendar");
      await press(page, en.calendar.scheduleLesson);
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel(d.lessonNumber).fill("2");
      await dialog.getByLabel(d.start).fill(from.toTimeString().slice(0, 5));
      await dialog.getByLabel(d.end).fill(to.toTimeString().slice(0, 5));
    });
    await w.step("lesson-scheduled", async (page) => {
      await page.getByRole("dialog").getByRole("button", { name: d.submitAdd }).click();
      await expect(page.getByText(d.added)).toBeVisible();
    });
    await w.step("lesson-on-today", async (page) => {
      await w.go("#/today");
      await expect(page.getByText(en.common.lesson(2)).first()).toBeVisible();
    });
    await w.step("lesson-in-the-calendar", async (page) => {
      await w.go("#/calendar");
      await expect(page.getByRole("main").getByText("Statistics").first()).toBeVisible();
    });
    await w.leave();
    desk("close");
    await sleep(3_000);
    w.note(`the window is closed ${Math.round((from.getTime() - Date.now()) / 1000)} s before the lesson: ${JSON.stringify(windowNow())}`);
    await sleep(Math.max(0, from.getTime() - Date.now()) + 25_000);
    w.screen("lesson-by-itself");
    desk("tray", w.path("lesson-by-itself-menu-screen"));
    w.note(`while it records:\n${python(KEPT)}`);
    await sleep(Math.max(0, stop - Date.now()) + 5_000);
    w.screen("lesson-ended");
    await sleep(25_000);
    silence();
    w.note(`recordings:\n${python(KEPT)}`);
    await w.open();
    await w.step("lesson-kept", async (page) => {
      await expect(heading(page, en.today.title)).toBeVisible({ timeout: 30_000 });
      await saved(page);
    });
    // At once, with the button that Today puts first: from the recording to the Word in one go.
    await press(w.page, en.lesson.transcribeAndNotes).catch(() => undefined);
    await notes(w, "scheduled", 2, en.lesson.transcribeAndNotes);
    await w.step("scheduled-lesson", (page) => lessonPage(w, page, `${code}-L02`));
    await heard(w, "scheduled", /\bnation\b/i);
    const word = python(WORD);
    w.note(`the Word: ${word}`);
    if (word.split("che cosa può fare per il proprio Paese").length < 3) w.wrong("the Word does not have the notes of the two lessons");
    await w.step("library", (page) => w.go("#/library").then(() => expect(heading(page, en.nav.library)).toBeVisible()));
    await w.step("activity", (page) => w.go("#/activity").then(() => expect(heading(page, en.nav.activity)).toBeVisible()));
    await w.leave();
    w.note(`jobs: ${python(JOBS)}`);
    const kept = python(KEPT).split("\n").map((line) => JSON.parse(line) as { status: string; reason: string; isTest: boolean; seconds: number });
    const lessons = kept.filter((session) => !session.isTest);
    // Stopped by hand it may miss the end of its lesson, and the recorder calls it so.
    const ends = lessons.map(({ status, reason }) => `${status}, ${reason}`).sort();
    if (ends.join("; ") !== "COMPLETED, Scheduled end; PARTIAL, Stopped manually") w.wrong(`the recorder says ${JSON.stringify(lessons)}`);
    if (!lessons.some((session) => Math.abs(session.seconds - (stop - from.getTime()) / 1000) < 10)) w.wrong("no recording lasts as long as the lesson of the timetable and its two minutes");
  } finally {
    silence();
  }
  expect(w.problems).toEqual([]);
});
