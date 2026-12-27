/**
 * MyNotes updates itself, as a student sees it (.github/workflows/update-proof.yml). The installed app reads a list of
 * releases served on this computer (tests/installed_app/update_feed.py) that offers 9.9.9, whose file is the installer of
 * this very commit. The buttons of the banner and of the dialog are pressed, then those of the installer that MyNotes
 * opens. That installer must still run once MyNotes has closed, although the engine that started it lives in a job of
 * Windows that ends with the app.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { expect, test, type Page } from "@playwright/test";

import { en } from "../../src/i18n/en";
import { it as italian } from "../../src/i18n/it";
import { desk, INSTALLED, LOCAL, sleep, TOOLS, Walk, windowNow } from "./app";
import { heading } from "./student";

const VERSION = "9.9.9";
const NAME = `MyNotes-${VERSION}-Windows-x64-trial.exe`;
/** The names of the setup and of the copy of itself that it runs from the temporary folder. */
const SETUP = `MyNotes-${VERSION}-*`;
/** The button of the question of the installer while MyNotes is open (windows/setup/MyNotes.iss). */
const CLOSE = "Close MyNotes and continue";
const INSTALLER = process.env.MYNOTES_SETUP ?? "";
const EVIDENCE = join(process.env.MYNOTES_WALK ?? "test-results/walk", "update");
/** A student who updates has done the first launch long ago: what the app keeps of it. */
const LAUNCHED = JSON.stringify({ version: 1, language: null, provider: null, studies: null, course: null, style: null, marks: {}, saved: {}, courseCode: null, finished: true });

interface Running {
  id: number;
  parent: number;
  name: string;
  command: string;
}
const running = (name: string): Running[] => JSON.parse(desk("processes", name)) as Running[];
/** The installed engine; the list of releases is another Python. */
const engine = (): Running[] => running("python.exe").filter((one) => one.command.includes("-m mynotes "));
const app = (): Running[] => running("mynotes-desktop.exe");
const ids = (list: Running[]): number[] => list.map((one) => one.id);
const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

let stopFeed: (() => void) | null = null;

async function serveFeed(): Promise<string> {
  const args = [join(TOOLS, "update_feed.py"), INSTALLER, NAME, "--log", join(EVIDENCE, "feed.txt"), "--seconds", "20"];
  const feed = spawn("python", args, { stdio: ["ignore", "pipe", "inherit"] });
  stopFeed = () => void feed.kill();
  return new Promise<string>((done, failed) => {
    createInterface({ input: feed.stdout }).once("line", done);
    feed.once("error", failed);
    feed.once("exit", (code) => failed(new Error(`the list of releases stopped: ${code}`)));
  });
}

/** A real click on a button of the installer, once it is there. */
async function pressInInstaller(w: Walk, button: string): Promise<void> {
  await expect
    .poll(
      () => {
        const pressed = desk("press", SETUP, button);
        if (pressed) w.note(`pressed "${button}" in ${pressed}`);
        return pressed !== "";
      },
      { message: `the installer shows no "${button}"`, timeout: 60_000 },
    )
    .toBe(true);
}

/** Waits for a window of the installer, or for what is written in it, then keeps a picture of the screen. */
async function installerShows(w: Walk, what: string | RegExp, name: string, timeout = 90_000): Promise<void> {
  await expect.poll(() => desk("controls", SETUP), { timeout, intervals: [2_000] }).toMatch(what);
  await sleep(1_500);
  w.screen(name);
}

test.afterEach(() => {
  desk("quit");
  stopFeed?.();
});

test("9.9.9 is offered, downloaded, checked and opened; the installer goes on after MyNotes has closed", async () => {
  expect(INSTALLER, "MYNOTES_SETUP names the installer of this commit").not.toBe("");
  desk("fresh");
  desk("screen", "1920x1080");
  const w = new Walk("update", en, italian);
  process.env.MYNOTES_UPDATE_URL = await serveFeed();
  // The work folder of somebody who already uses MyNotes.
  execFileSync(join(INSTALLED, "runtime", "mynotes.exe"), ["init"], { stdio: "inherit" });
  const dialog = (page: Page) => page.getByRole("dialog", { name: en.update.title(VERSION) });

  await w.open();
  await w.must("first-launch", (page) => expect(heading(page, en.onboarding.steps.language)).toBeVisible({ timeout: 90_000 }), true);
  await w.must("first-launch-done", async (page) => {
    await w.go("#/today");
    await sleep(1_000);
    await page.evaluate((record) => localStorage.setItem("mynotes.onboarding.v1", record), LAUNCHED);
    await page.reload();
    await expect(heading(page, en.today.title)).toBeVisible({ timeout: 90_000 });
  });
  await w.must("offered", (page) => expect(page.getByText(en.update.out(VERSION))).toBeVisible({ timeout: 90_000 }));
  w.screen("offered");
  await w.must("update", async (page) => {
    await page.getByRole("status").filter({ hasText: en.update.out(VERSION) }).getByRole("button", { name: en.update.action, exact: true }).click();
    await expect(dialog(page)).toBeVisible();
  });
  w.screen("update");
  await w.must("download-and-install", async (page) => {
    await dialog(page).getByRole("button", { name: en.update.downloadInstall, exact: true }).click();
    await expect(dialog(page).getByRole("progressbar")).toBeVisible({ timeout: 30_000 });
  });
  w.screen("downloading");
  await w.must("installer-opened", (page) => expect(dialog(page).getByText(en.update.installerOpen)).toBeVisible({ timeout: 300_000 }));

  // Downloaded and checked: the whole file went from the list to the computer, and it is the same, byte for byte.
  expect(readFileSync(join(EVIDENCE, "feed.txt"), "utf8")).toContain(`sent ${statSync(INSTALLER).size} bytes of ${NAME}`);
  expect(sha256(join(LOCAL, "MyNotes", "updates", NAME))).toBe(sha256(INSTALLER));

  // Started: by the engine of this app, and it asks to close MyNotes.
  // Inno draws its question as a task dialog of its own (TTaskDialogForm), not as one of Windows.
  await installerShows(w, CLOSE, "installer-asks-to-close");
  w.note(`in front, with the installer just opened: ${windowNow().front}`);
  w.note(`the installer says:\n${desk("controls", SETUP)}`);
  await w.leave();
  const setup = running(SETUP);
  const served = engine();
  const started = setup.find((one) => !ids(setup).includes(one.parent));
  w.note(`app ${ids(app()).join()}, engine ${ids(served).join()}, installer ${setup.map((one) => `${one.name} ${one.id} from ${one.parent}`).join(", ")}`);
  expect(ids(served), "the installer was started by the engine").toContain(started?.parent);
  expect(ids(app()), "which is the engine of the open app").toContain(served.find((one) => one.id === started?.parent)?.parent);

  const unexpected: string[] = [];
  try {
    const pressed = desk("press", SETUP, CLOSE);
    if (!pressed) desk("accept", SETUP);
    w.note(pressed ? `pressed "${CLOSE}" in ${pressed}` : `"${CLOSE}" was not found by its words: answered by message`);
    await expect.poll(() => app().length, { timeout: 40_000 }).toBe(0);
    w.note("MyNotes closed, as the installer asked");
  } catch (error) {
    w.screen("did-not-close");
    unexpected.push(`the button of the installer did not close MyNotes: ${String(error)}`);
    w.wrong(unexpected[0] ?? "");
    // The proof goes on all the same: quit from the icon near the clock, as the installer then says.
    desk("tray", w.path("tray-menu-screen"), "quit");
    await expect.poll(() => app().length, { timeout: 40_000 }).toBe(0);
    await sleep(5_000);
    desk("accept", SETUP); // Its question is still there: the first button again.
  }

  // The risky part. MyNotes is gone, and with it the job of its engine: the installer was let out of it.
  await sleep(10_000);
  w.screen("mynotes-closed-installer-still-there");
  const left = running(SETUP);
  w.note(`after MyNotes closed: app ${ids(app()).join() || "none"}, engine ${ids(engine()).join() || "none"}, installer ${ids(left).join() || "none"}`);
  expect(ids(engine()), "the engine that started it ended with the app").not.toContain(started?.parent);
  expect(ids(left), "the installer still runs after MyNotes has closed").toEqual(expect.arrayContaining(ids(setup)));

  // And it can finish: MyNotes is installed over itself and opens again.
  await installerShows(w, /'&Install'/, "installer-first-page");
  await pressInInstaller(w, "Install");
  await installerShows(w, /'&Finish'/, "installed", 600_000);
  await pressInInstaller(w, "Finish");
  await expect.poll(() => app().length, { timeout: 90_000 }).toBeGreaterThan(0);
  await expect.poll(() => running(SETUP).length, { timeout: 60_000 }).toBe(0);
  await w.open(null);
  await w.must("opened-again", (page) => expect(heading(page, en.today.title)).toBeVisible({ timeout: 90_000 }));
  w.screen("opened-again");
  expect(unexpected).toEqual([]);
});
