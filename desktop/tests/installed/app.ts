/**
 * The installed app of Windows, opened as a student opens it and read through the DevTools of its WebView2.
 *
 * tauri-driver is not used here: since version 150 the WebView2 of an elevated program, as every
 * program is on GitHub's computers, ignores the variables msedgedriver sets, and the driver never
 * finds the page. The workflow asks for the port with the policy of Windows meant for that; the app
 * is the one of the installer, unchanged.
 */
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { chromium, type Browser, type Page } from "@playwright/test";

import type { Messages } from "../../src/i18n/en";

export const HOME = process.env.USERPROFILE ?? "";
export const LOCAL = process.env.LOCALAPPDATA ?? "";
export const INSTALLED = process.env.MYNOTES_INSTALLED ?? join(LOCAL, "Programs", "MyNotes");
export const PYTHON = join(INSTALLED, "runtime", "python.exe");
const PROGRAM = join(INSTALLED, "desktop", "mynotes-desktop.exe");
const PICTURES = process.env.MYNOTES_WALK ?? "test-results/walk";
/** What the walk asks of the computer rather than of the page. */
export const TOOLS = join(import.meta.dirname, "../../../tests/installed_app");
const DEVTOOLS = "http://127.0.0.1:9222";

export const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** What a program gets when it is opened from the Start menu: none of what the runner adds. */
function student(): NodeJS.ProcessEnv {
  const names = ["ALLUSERSPROFILE", "APPDATA", "COMPUTERNAME", "ComSpec", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA", "NUMBER_OF_PROCESSORS", "OS", "PATHEXT", "PROCESSOR_ARCHITECTURE",
    "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "PUBLIC", "SystemDrive", "SystemRoot", "TEMP", "TMP", "USERDOMAIN", "USERNAME", "USERPROFILE", "windir",
    // Set only where a walk serves its own list of releases (self-update.spec.ts).
    "MYNOTES_UPDATE_URL"];
  const root = process.env.SystemRoot ?? "C:\\Windows";
  const path = [`${root}\\system32`, root, `${root}\\System32\\Wbem`, `${root}\\System32\\WindowsPowerShell\\v1.0`].join(";");
  return { ...Object.fromEntries(names.map((name) => [name, process.env[name]])), PATH: path };
}

export function desk(action: string, value = "", other = ""): string {
  return execFileSync("pwsh", ["-NoProfile", "-File", join(TOOLS, "desk.ps1"), "-Do", action, "-Value", value, "-Other", other], { encoding: "utf8", timeout: 90_000 }).trim();
}

export interface DeskWindow {
  open: boolean;
  left: number;
  top: number;
  right: number;
  bottom: number;
  work: { left: number; top: number; right: number; bottom: number };
  front: string;
  running: number;
  engine: number;
  all: string[];
}
export const windowNow = (): DeskWindow => JSON.parse(desk("window")) as DeskWindow;

/** Python of the installed engine, for the files of the student. */
export const python = (code: string, ...args: string[]): string => execFileSync(PYTHON, ["-I", "-X", "utf8", "-c", code, ...args], { encoding: "utf8", env: student() }).trim();

export function start(...args: string[]): void {
  spawn(PROGRAM, args, { detached: true, stdio: "ignore", env: student() }).unref();
}

/** Words of another system, and names only a developer knows. */
const STRANGE = /⌘|⌥|⇧|\bFinder\b|\bmacOS\b|\bMac\b|System Settings|Impostazioni di Sistema|menu bar|barra dei menu|Traceback|Errno|\bundefined\b|\bNaN\b|\[object |\bnull\b/;

const STATE = () => {
  const seen = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
  const cut = [...document.querySelectorAll("button, h1, h2, h3, label, a, p, span, td, th, kbd")]
    .filter((element): element is HTMLElement => element instanceof HTMLElement && seen(element) && element.clientWidth > 1 && element.innerText.trim() !== "")
    .filter((element) => element.scrollWidth > element.clientWidth + 2 && getComputedStyle(element).overflowX !== "visible")
    .map((element) => `${getComputedStyle(element).textOverflow === "ellipsis" ? "… " : ""}${element.innerText.trim().slice(0, 80)}`);
  const { scrollHeight, clientHeight } = document.documentElement;
  const bars = scrollHeight > clientHeight ? [`around the window, ${scrollHeight} in ${clientHeight}`] : [];
  for (const element of document.querySelectorAll("body *")) {
    const more = element.scrollHeight - element.clientHeight;
    if (more > 0 && more < 4 && seen(element) && /auto|scroll/.test(getComputedStyle(element).overflowY)) bars.push(`${element.tagName.toLowerCase()} for ${more} px`);
  }
  const pictures = [...document.images].filter((image) => seen(image) && image.complete && image.naturalWidth === 0).length;
  const heading = [...document.querySelectorAll("[role=dialog] h1, [role=dialog] h2, dialog[open] h2, h1, h2")].find(seen);
  return {
    heading: heading instanceof HTMLElement ? heading.innerText.trim() : null,
    text: document.body.innerText.trim(),
    route: location.hash,
    cut: [...new Set(cut)],
    wide: document.documentElement.scrollWidth > innerWidth + 1,
    bars,
    crash: document.querySelector("[data-crash-screen]") !== null,
    pictures,
    fonts: [...document.fonts].filter((font) => font.status === "error").map((font) => font.family),
  };
};
type State = ReturnType<typeof STATE>;

/** Every plain sentence of the interface, to tell a line of the other language. */
function sentences(value: unknown, into = new Set<string>()): Set<string> {
  if (typeof value === "string") into.add(value.trim());
  else if (typeof value === "object" && value !== null) for (const inner of Object.values(value)) sentences(inner, into);
  return into;
}

/** One walk: a folder of pictures, a line for each step, and what was wrong. */
export class Walk {
  page!: Page;
  readonly problems: string[] = [];
  private browser: Browser | null = null;
  private count = 0;
  private readonly folder: string;
  private readonly foreign: string[];
  private readonly errors: string[] = [];

  constructor(name: string, words: Messages, others: Messages) {
    this.folder = join(PICTURES, name);
    mkdirSync(this.folder, { recursive: true });
    const own = sentences(words);
    this.foreign = [...sentences(others)].filter((line) => line.length > 6 && !own.has(line));
  }

  /** Opens the app, or only looks again at the page when it is open already. */
  async open(args: readonly string[] | null = []): Promise<void> {
    if (args) start(...args);
    const until = Date.now() + 90_000;
    for (;;) {
      const page = await this.attach().catch(() => null);
      if (page) {
        this.page = page;
        page.setDefaultTimeout(10_000);
        page.on("pageerror", (error) => this.errors.push(error.message));
        page.on("console", (message) => {
          if (message.type() === "error") this.errors.push(message.text());
        });
        return;
      }
      if (Date.now() > until) throw new Error(`no page of MyNotes after 90 s: ${JSON.stringify(windowNow())}`);
      await sleep(500);
    }
  }

  private async attach(): Promise<Page | null> {
    await this.leave();
    this.browser = await chromium.connectOverCDP(DEVTOOLS, { timeout: 5_000 });
    for (const page of this.browser.contexts().flatMap((context) => context.pages())) if (!page.url().includes("capsule") && page.url().startsWith("http")) return page;
    return null;
  }

  /** Lets the page go; the app stays as it is. */
  async leave(): Promise<void> {
    await this.browser?.close().catch(() => undefined);
    this.browser = null;
  }

  note(line: string): void {
    console.warn(`   ${line}`);
    appendFileSync(join(this.folder, "walk.txt"), `   ${line}\n`);
  }

  wrong(line: string): void {
    this.problems.push(line);
    this.note(`WRONG ${line}`);
  }

  private label(name: string): string {
    this.count += 1;
    return `${String(this.count).padStart(2, "0")}-${name}`;
  }

  /** Does one thing, keeps its picture and what the page said. A step that fails is told, and the walk goes on. */
  async step(name: string, act: (page: Page) => Promise<unknown>, languages = false): Promise<boolean> {
    const label = this.label(name);
    const from = Date.now();
    let problem: string | null = null;
    try {
      await act(this.page);
    } catch (error) {
      problem = stripVTControlCharacters(error instanceof Error ? error.message : String(error)).split("\n").slice(0, 6).join(" ").slice(0, 500);
    }
    await this.page.mouse.move(0, 0).catch(() => undefined); // Nothing is under the pointer.
    await sleep(700); // The page has stopped moving.
    const state = await this.page.evaluate(STATE).catch(() => null);
    const line = `${problem ? "FAIL" : "ok  "} ${label} (${((Date.now() - from) / 1000).toFixed(1)} s) ${state?.route ?? ""} ${state?.heading ?? ""}`;
    console.warn(line);
    appendFileSync(join(this.folder, "walk.txt"), `${line}\n`);
    if (problem) this.wrong(`${label}: ${problem}`);
    if (state) this.judge(label, state, languages);
    await this.pictures(label).catch((error: unknown) => this.wrong(`${label}: no picture: ${String(error)}`));
    return !problem;
  }

  /** A step without which the next ones make no sense: the walk stops there. */
  async must(name: string, act: (page: Page) => Promise<unknown>, languages = false): Promise<void> {
    if (!(await this.step(name, act, languages))) throw new Error(`The walk stops at "${name}": ${this.problems.at(-1) ?? ""}`);
  }

  /** `languages`: the page may speak both. */
  private judge(label: string, state: State, languages: boolean): void {
    const lines = [...new Set(state.text.split("\n").map((line) => line.trim()))];
    if (state.crash) this.wrong(`${label}: the page crashed`);
    if (state.wide) this.wrong(`${label}: the page is wider than its window`);
    if (state.pictures > 0) this.wrong(`${label}: ${state.pictures} pictures are missing`);
    if (state.fonts.length > 0) this.wrong(`${label}: fonts are missing: ${state.fonts.join(", ")}`);
    for (const line of lines.filter((text) => STRANGE.test(text))) this.wrong(`${label}: strange words: ${line.slice(0, 200)}`);
    if (state.bars.length > 0) this.wrong(`${label}: scroll bars nobody needs: ${state.bars.join(", ")}`);
    if (!languages) for (const line of lines.filter((text) => this.foreign.includes(text))) this.wrong(`${label}: the other language: ${line.slice(0, 200)}`);
    if (state.cut.length > 0) this.note(`cut: ${state.cut.join(" | ")}`);
    for (const error of this.errors.splice(0)) this.note(`console: ${error.slice(0, 300)}`);
    appendFileSync(join(this.folder, "text.txt"), `\n===== ${label} ${state.route}\n${state.text}\n`);
  }

  /** The page as it opens, then the rest of it when it is longer than the window. */
  private async pictures(label: string): Promise<void> {
    await this.page.screenshot({ path: join(this.folder, `${label}.png`) });
    const more = await this.page.evaluate(() => {
      const long = [...document.querySelectorAll("*")]
        .filter((element) => element.scrollHeight > element.clientHeight + 24 && element.clientHeight > 260 && /auto|scroll/.test(getComputedStyle(element).overflowY))
        .sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0];
      if (!long) return 0;
      long.setAttribute("data-walk", "");
      return Math.ceil(long.scrollHeight / long.clientHeight) - 1;
    });
    for (let at = 1; at <= Math.min(more, 3); at++) {
      await this.page.evaluate((times) => {
        const long = document.querySelector("[data-walk]");
        if (long) long.scrollTop = times * long.clientHeight * 0.92;
      }, at);
      await sleep(250);
      await this.page.screenshot({ path: join(this.folder, `${label}-more${at}.png`) });
    }
    await this.page.evaluate(() => {
      const long = document.querySelector("[data-walk]");
      if (!long) return;
      long.scrollTop = 0;
      long.removeAttribute("data-walk");
    });
  }

  /** A place for a picture taken by desk.ps1. */
  path = (name: string): string => join(this.folder, `${this.label(name)}.png`);

  /** The whole screen, with the frame of the window, the taskbar and what else is there. */
  screen(name: string): void {
    desk("shot", this.path(`${name}-screen`));
  }

  go = (hash: string) => this.page.evaluate((to) => void (location.hash = to), hash);
}
