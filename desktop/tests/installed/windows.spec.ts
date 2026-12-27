/**
 * MyNotes on Windows as a student meets it: the installed app, its real engine, the real windows of
 * the system. Each test is a new computer; every step keeps a picture (see app.ts).
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { en, type Messages } from "../../src/i18n/en";
import { it as italian } from "../../src/i18n/it";
import { desk, HOME, PYTHON, python, sleep, start, TOOLS, Walk, windowNow } from "./app";
import { courseCode, docs, firstLaunch, heading, JOBS, NO_SOUND, openLesson, press, SPEECH } from "./student";

/** Folders as students call them. */
const FOLDER = join(HOME, "Università di prova", "Economia & finanza", "Perché l'analisi è così");

async function everyPage(w: Walk, t: Messages, course: string): Promise<void> {
  for (const [route, name] of [["calendar", t.nav.calendar], ["courses", t.nav.courses], ["library", t.nav.library], ["activity", t.nav.activity]] as const) {
    await w.step(route, async (page) => {
      await page.getByRole("link", { name }).or(page.getByRole("button", { name })).first().click();
      await expect(heading(page, name)).toBeVisible();
    });
  }
  for (const tab of ["lessons", "notes", "general", "style", "profile", "files"]) await w.step(`course-${tab}`, async (page) => {
    await w.go(`#/courses/${course}/${tab}`);
    await expect(page.locator('main nav a[aria-current="page"]')).toBeVisible();
    await sleep(500);
  });
  for (const [section, name] of Object.entries(t.settings.sections)) await w.step(`settings-${section}`, async (page) => {
    await w.go(`#/settings/${section}`);
    await expect(heading(page, name)).toBeVisible();
    await sleep(section === "diagnostics" || section === "assistant" ? 6_000 : 1_000);
  });
  await w.step("palette", async (page) => {
    await w.go("#/today");
    await page.keyboard.press("Control+KeyK");
    await expect(page.getByPlaceholder(t.palette.placeholder)).toBeVisible();
  });
  await w.step("assistant-panel", async (page) => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+KeyJ");
    await expect(heading(page, t.assistant.title)).toBeVisible();
  });
  await w.step("dark", async (page) => {
    await page.keyboard.press("Control+KeyJ");
    await w.go("#/settings/general");
    await page.getByText(t.settings.themeDark, { exact: true }).click();
    await w.go("#/today");
    await expect(heading(page, t.today.title)).toBeVisible();
  });
  await w.step("light", async (page) => {
    await w.go("#/settings/general");
    await page.getByText(t.settings.themeSystem, { exact: true }).click();
  });
}

/** Where the engine keeps what it makes for the course. */
const courseFolders = (): string => python("import json,os;from pathlib import Path;s=json.loads((Path(os.environ['LOCALAPPDATA'])/'MyNotes/workspace/config/settings.json').read_text('utf-8'));print(json.dumps([s['courses'][0]['folders'],s['courses'][0].get('files'),s['paths']['recording_dirs']],ensure_ascii=False))");
/** How long Windows takes to speak the sample of the check, and why it did not. */
const VOICE = `import sys,tempfile,time
from pathlib import Path
from mynotes import windows_speech
sample, start, said = Path(tempfile.mkdtemp()) / "sample.wav", time.monotonic(), "done"
try: windows_speech._generate_spoken_test(sample)
except Exception as error: said = f"{error!r} from {error.__cause__!r}"
print(f"{time.monotonic() - start:.1f} s, {said}")`;
/** The speech model as a download that stopped just before the end leaves it. */
const UNFINISHED = `import os
from mynotes.windows_speech import model_directory
model = next(model_directory().glob("*.bin"))
part = model.with_suffix(".download")
model.rename(part)
os.truncate(part, part.stat().st_size - 1_000_000)`;

test.afterEach(() => void desk("quit"));

test("a new student without an agent: every page, then a recording becomes text", async () => {
  desk("fresh");
  desk("screen", "1920x1080");
  const w = new Walk("1-first-launch", en, italian);
  await w.open();
  await firstLaunch(w, en, { noModel: true });
  const code = courseCode();
  w.note(`folders: ${courseFolders()}`);
  await everyPage(w, en, code);
  // The setup asked for it, and nobody else did.
  await w.must("model-by-itself", async (page) => {
    await w.go("#/settings/transcription");
    await expect(page.getByText(en.settings.transcription.modelUnchecked)).toBeVisible({ timeout: 600_000 });
  });
  await w.must("office-by-itself", async (page) => {
    await w.go("#/settings/diagnostics");
    await expect(page.getByRole("button", { name: en.settings.diagnostics.verifyWord })).toBeVisible({ timeout: 600_000 });
    await expect(page.getByText(en.settings.diagnostics.officeMissing)).toHaveCount(0);
    w.note(`LibreOffice: ${python("from mynotes.office import find_soffice; print(find_soffice())")}`);
  });
  await w.leave();
  desk("quit");
  python(UNFINISHED);
  await w.open();
  await w.must("opens-without-model", async (page) => {
    await w.go("#/today");
    await expect(page.getByText(en.today.finishSetup.speech)).toBeVisible({ timeout: 90_000 });
  });

  const audio = join(HOME, "Downloads", "Lecture 1.wav");
  mkdirSync(join(HOME, "Downloads"), { recursive: true });
  copyFileSync(SPEECH, audio);
  await w.must("import", async (page) => {
    await w.go("#/library");
    await press(page, en.library.importAudio);
    w.note(`the window to choose a file: ${desk("choose", audio, w.path("import-screen"))}`);
    await expect(page.getByRole("button", { name: en.library.import.submit(1) })).toBeVisible({ timeout: 60_000 });
  });
  await w.must("imported", async (page) => {
    await page.getByLabel(en.library.import.goesTo("Lecture 1.wav")).selectOption({ label: en.library.import.targetCourse("Statistics") });
    await press(page, en.library.import.submit(1));
    await expect(page.getByText(en.library.import.done(1))).toBeVisible({ timeout: 60_000 });
  });
  await w.must("lesson", (page) => openLesson(page, w, code));
  await w.step("transcribe-without-model", async (page) => {
    await page.getByRole("button", { name: en.lesson.states.transcribeOnly }).or(page.getByRole("button", { name: en.lesson.states.transcribeNow })).first().click();
    await sleep(15_000);
  });
  await w.step("activity-without-model", async (page) => {
    await w.go("#/activity");
    await expect(heading(page, en.nav.activity)).toBeVisible();
  });
  await w.step("today-without-model", async (page) => {
    await w.go("#/today");
    await expect(page.getByText(en.today.needsYou.transcriptionToCheck)).toBeVisible();
  });
  await w.step("model", async (page) => {
    await openLesson(page, w, code);
    const there = page.getByRole("button", { name: en.lesson.outcome.settings });
    if (await there.count()) await there.first().click();
    else await w.go("#/settings/transcription");
    await expect(page.getByRole("button", { name: en.settings.transcription.download })).toBeVisible();
  });
  await w.must("model-from-today", async (page) => {
    await w.go("#/today");
    await press(page, en.settings.transcription.download);
    await expect(page.getByText(en.today.finishSetup.speech)).toHaveCount(0, { timeout: 600_000 });
  });
  await w.step("model-unchecked", async (page) => {
    await w.go("#/settings/transcription");
    await expect(page.getByText(en.settings.transcription.modelUnchecked)).toBeVisible();
  });
  await w.step("model-checked", async (page) => {
    await press(page, en.settings.transcription.verify);
    await expect(page.getByText(en.settings.transcription.verified)).toBeVisible({ timeout: 300_000 });
    await expect(page.getByText(en.settings.transcription.engineReady)).toBeVisible();
  });
  for (const time of ["first", "second"]) w.note(`the voice of Windows, ${time} time here: ${python(VOICE)}`);
  await w.step("lesson-after-model", (page) => openLesson(page, w, code));
  await w.step("transcript", async (page) => {
    const again = page.getByRole("button", { name: new RegExp(`${en.lesson.states.transcribeAgain}|${en.lesson.states.transcribeOnly}|${en.lesson.states.transcribeNow}|${en.lesson.generate.checkFiles}`) }).first();
    await sleep(3_000);
    if (await again.isVisible().catch(() => false)) await again.click();
    await expect(page.getByText(/your country/i).first()).toBeVisible({ timeout: 600_000 });
  });
  await w.step("playing", async (page) => {
    await press(page, en.lesson.player.play);
    // The clock of the player follows the audio of the computer, not a timer of the page.
    await expect.poll(async () => Number(await page.getByRole("slider", { name: en.lesson.player.position }).inputValue())).toBeGreaterThan(2);
  });
  await w.step("full-text", async (page) => {
    await page.getByRole("button", { name: en.lesson.openFullText }).click();
    await sleep(3_000);
    w.note(`in front: ${windowNow().front}`);
    w.screen("full-text");
  });
  await w.step("word-check", async (page) => {
    desk("front");
    await w.go("#/settings/diagnostics");
    await press(page, en.settings.diagnostics.verifyWord);
    await expect(page.getByText(en.settings.diagnostics.verifyDone)).toBeVisible({ timeout: 240_000 });
  });
  await w.leave();
  w.note(`jobs: ${python(JOBS)}`);
  expect(w.problems).toEqual([]);
});

test("Italian, folders with spaces and accents: a lesson becomes a Word", async () => {
  desk("fresh", "", "speech-models,office,checks");
  // Does nothing when it is there, and goes on when the walk before stopped halfway.
  python("import sys; from mynotes.cli import main; sys.exit(main(['install-speech-model']))");
  mkdirSync(join(FOLDER, "Registrazioni"), { recursive: true });
  const audio = join(FOLDER, "Registrazioni", "Lezione 1 – perché è così.wav");
  copyFileSync(SPEECH, audio);
  python(
    `import sys
from pathlib import Path
from docx import Document
from pptx import Presentation
folder = Path(sys.argv[1])
for name in ("Lezione 1 - Introduzione all'università.pptx", "Lezione 2 - Città e società.pptx"):
    deck = Presentation(); slide = deck.slides.add_slide(deck.slide_layouts[1])
    slide.shapes.title.text, slide.placeholders[1].text = "Perché chiedere", "Che cosa può fare ciascuno per il proprio Paese"
    deck.save(folder / name)
mine = Document(); mine.add_heading("Lezione 1", 1); mine.add_paragraph("NOTA AI: spiega meglio questo passaggio"); mine.save(folder / "Appunti miei.docx")`,
    FOLDER,
  );
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(TOOLS, "agent_windows.ps1"), "-Python", PYTHON], { stdio: "inherit" });
  const t = italian;
  const w = new Walk("2-italiano", t, en);
  await w.open();
  await firstLaunch(w, t, { italian: true, agent: true, folder: FOLDER, recording: audio });
  const code = courseCode();
  const words: string[] = [];
  w.note(`folders: ${courseFolders()}`);
  await w.step("today-writing", async () => sleep(4_000));
  await w.step("activity-writing", async (page) => {
    await w.go("#/activity");
    await expect(heading(page, t.nav.activity)).toBeVisible();
  });
  await w.must("today-written", async (page) => {
    await w.go("#/today");
    await expect(page.getByRole("button", { name: t.courses.openInWord }).first()).toBeVisible({ timeout: 600_000 });
    await expect(page.getByText(t.today.needsYou.filesWithoutCourse(1))).toHaveCount(0);
  });
  await w.step("lesson-written", async (page) => {
    await openLesson(page, w, code);
    await expect(page.getByRole("button", { name: t.lesson.rail.openInWord }).first()).toBeVisible();
  });
  for (const file of [join(HOME, "Documents", "MyNotes"), FOLDER].flatMap((folder) => docs(folder).filter((name) => name.endsWith(".docx")).map((name) => join(folder, name)))) {
    const said = python("import sys;from docx import Document;print(' / '.join(p.text for p in Document(sys.argv[1]).paragraphs if p.text.strip())[:900])", file);
    w.note(`${file}: ${said}`);
    words.push(said);
  }
  if (!words.some((said) => said.includes("che cosa può fare per il proprio Paese"))) w.wrong("the notes are in no Word");
  await w.step("word", async (page) => {
    await page.getByRole("button", { name: t.lesson.rail.openInWord }).first().click();
    await sleep(6_000);
    w.note(`in front: ${windowNow().front}`);
    w.screen("open-in-word");
  });
  desk("keys", "esc");
  await w.step("model-checked", async (page) => {
    await w.go("#/settings/transcription");
    await press(page, t.settings.transcription.verify);
    await expect(page.getByText(t.settings.transcription.verified)).toBeVisible({ timeout: 300_000 });
  });
  await everyPage(w, t, code);
  await w.step("assistant-answers", async (page) => {
    await w.go("#/today");
    await page.keyboard.press("Control+KeyJ");
    await page.getByLabel(t.assistant.composerLabel).fill("Che cosa mi manca da fare?");
    await press(page, t.assistant.send);
    await expect(page.getByText(/È già tutto pronto/)).toBeVisible({ timeout: 60_000 });
  });
  await w.leave();
  w.note(`jobs: ${python(JOBS)}`);
  expect(w.problems).toEqual([]);
});

test("the window closes to the icon near the clock, and comes back", async () => {
  desk("fresh", "", "speech-models,office,checks");
  const w = new Walk("3-near-the-clock", en, italian);
  await w.open();
  await firstLaunch(w, en);
  await w.leave();
  desk("close");
  await sleep(3_000);
  const closed = windowNow();
  w.note(`closed: ${JSON.stringify(closed)}`);
  w.screen("closed");
  if (closed.open) w.wrong("the window did not close");
  if (closed.running === 0 || closed.engine === 0) w.wrong("closing the window ends MyNotes, with its icon near the clock");

  /** Asks for the window in one of the ways there are; true when it comes. */
  const comesBack = async (name: string, ask: () => void, says?: string): Promise<boolean> => {
    try {
      ask();
      await sleep(4_000);
      const now = windowNow();
      if (!now.open) throw new Error(JSON.stringify(now));
      await w.open(null);
      await w.step(name, (page) => expect(heading(page, en.today.title)).toBeVisible({ timeout: 30_000 }));
      if (says) await w.step(`${name}-says`, (page) => expect(page.getByText(says).first()).toBeVisible({ timeout: 60_000 }));
      w.screen(name);
      if (windowNow().running !== 1) w.wrong(`${name}: there is not one MyNotes but ${windowNow().running}`);
      await w.leave();
      return true;
    } catch (error) {
      w.wrong(`${name}: the window does not come back: ${String(error).slice(0, 300)}`);
      w.screen(name);
      desk("quit");
      await w.open();
      await w.leave();
      return false;
    } finally {
      await sleep(1_000);
    }
  };
  const away = async () => {
    desk("close");
    await sleep(2_500);
  };
  await comesBack("icon-open", () => desk("tray", w.path("menu-screen"), "open"));
  await away();
  await comesBack("second-launch", () => start());
  // From another program, with the keys the app teaches.
  await away();
  await comesBack("shortcut", () => desk("keys", "alt+shift+r"), NO_SOUND);
  await away();
  await comesBack("icon-record", () => desk("tray", "", "record"), NO_SOUND);
  desk("tray", "", "quit");
  await sleep(8_000);
  const quit = windowNow();
  w.note(`after Quit: ${JSON.stringify(quit)}`);
  if (quit.running > 0 || quit.engine > 0) w.wrong("Quit leaves something running");
  expect(w.problems).toEqual([]);
});

test("Documents kept in OneDrive: the notes go where the student looks", async () => {
  desk("fresh", "", "speech-models,office,checks");
  const cloud = join(HOME, "OneDrive - Università", "Documenti");
  const w = new Walk("4-documents-in-onedrive", en, italian);
  w.note(`Documents is now ${desk("documents", cloud)}`);
  try {
    await w.open();
    await firstLaunch(w, en, { until: "word" });
    w.note(`folders: ${courseFolders()}`);
    w.note(`in the old Documents: ${docs(join(HOME, "Documents", "MyNotes")).join(" | ")}`);
    w.note(`in the Documents the student sees: ${docs(cloud).join(" | ")}`);
    await w.leave();
    if (!existsSync(join(cloud, "MyNotes"))) w.wrong("the folder of the course is not in the Documents that Explorer shows");
  } finally {
    desk("documents", join(HOME, "Documents"));
  }
  expect(w.problems).toEqual([]);
});

test.describe("the screens of students", () => {
  // 1920x1080 at 150%, as Windows sets a 14-inch laptop, leaves as much room as 1280x720 does at 100%.
  for (const size of ["1366x768", "1280x720"]) test(`the window fits in ${size}`, async () => {
    desk("fresh", "", "speech-models,office,checks");
    desk("screen", size);
    const w = new Walk(`5-screen-${size}`, en, italian);
    try {
      await w.open();
      await w.step("opens", (page) => expect(heading(page, en.onboarding.steps.language)).toBeVisible({ timeout: 90_000 }), true);
      desk("front");
      w.screen("opens");
      const now = windowNow();
      w.note(JSON.stringify(now));
      if (now.top < now.work.top) w.wrong(`the title bar is ${now.work.top - now.top} pixels above the screen`);
      if (now.bottom > now.work.bottom + 8) w.wrong(`the window goes ${now.bottom - now.work.bottom} pixels under the taskbar`);
      await w.leave();
    } finally {
      desk("quit");
      desk("screen", "1920x1080");
    }
    expect(w.problems).toEqual([]);
  });
});
