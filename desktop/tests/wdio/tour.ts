/**
 * A walk through the installed app on a computer nobody sits at (Linux under Xvfb, Windows on its
 * hosted desktop): it opens the real window with `tauri-driver`, does what a student does the first
 * time, transcribes one recording with the real engine and saves a picture of every page.
 *
 *   node tests/wdio/tour.ts --app <binary> --out <folder> [--native-driver <msedgedriver.exe>] [--lesson <id>]
 *
 * A step that fails keeps its picture and what the page said, and the walk goes on from the next
 * page: one run shows everything that is wrong. `tour.json` has every step; exit 1 if one failed.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DRIVER = "http://127.0.0.1:4444";
const args = new Map<string, string>();
for (let at = 2; at < process.argv.length; at += 2) args.set(process.argv[at] ?? "", process.argv[at + 1] ?? "");
const app = args.get("--app");
const out = args.get("--out");
if (!app || !out) throw new Error("usage: tour.ts --app <binary> --out <folder>");
mkdirSync(out, { recursive: true });

interface Step { step: string; ok: boolean; seconds: number; heading?: string | null; problem?: string; clipped?: string[]; errors?: unknown[]; text?: string }
const steps: Step[] = [];
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function webdriver(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${DRIVER}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer = (await response.json()) as { value: unknown };
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(answer.value).slice(0, 300)}`);
  return answer.value;
}

/** Runs in the page: finds what a student would read as `name`, visible and not covered by its own state. */
const FIND = `
  const [name, exact] = arguments;
  const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const says = (e) => (e.getAttribute("aria-label") || e.innerText || "").replace(/\\s+/g, " ").trim();
  const all = [...document.querySelectorAll("button, a, [role=button], [role=radio], [role=tab], [role=menuitem], label, summary")].filter(shown);
  const hit = all.find((e) => says(e) === name) || (exact ? null : all.find((e) => says(e).startsWith(name)) || all.find((e) => says(e).includes(name)));
`;
const STATE = `
  const h = [...document.querySelectorAll("[role=dialog] h1, [role=dialog] h2, h1, h2")].find((e) => e.getClientRects().length);
  const clipped = [...document.querySelectorAll("button, h1, h2, h3, label, a")].filter((e) => e.getClientRects().length && e.clientWidth > 1
    && e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflowX !== "visible" && getComputedStyle(e).textOverflow !== "ellipsis").map((e) => e.innerText.trim().slice(0, 60));
  return { heading: h ? h.innerText.trim() : null, text: document.body.innerText.trim(), route: location.hash, clipped,
    wide: document.documentElement.scrollWidth > innerWidth + 1, crash: !!document.querySelector("[data-crash-screen]"), errors: window.__mynotesErrors || [] };
`;
interface State { heading: string | null; text: string; route: string; clipped: string[]; wide: boolean; crash: boolean; errors: unknown[] }

class Window {
  readonly id: string;
  constructor(id: string) { this.id = id; }
  run = (script: string, ...values: unknown[]) => webdriver("POST", `/session/${this.id}/execute/sync`, { script, args: values });
  state = async () => (await this.run(STATE)) as State;
  async until(what: string, probe: (state: State) => boolean, seconds = 30): Promise<State> {
    const end = Date.now() + seconds * 1000;
    let last: State | null = null;
    for (;;) {
      last = await this.state().catch(() => last);
      if (last && probe(last)) return last;
      if (Date.now() > end) throw new Error(`waited ${seconds} s for ${what}; the page says: ${(last?.text ?? "nothing").slice(0, 400)}`);
      await sleep(300);
    }
  }
  see = (text: string, seconds?: number) => this.until(`"${text}"`, (state) => state.text.includes(text), seconds);
  async click(name: string, exact = false, seconds = 15): Promise<void> {
    const end = Date.now() + seconds * 1000;
    for (;;) {
      const done = await this.run(`${FIND} if (!hit || hit.disabled || hit.getAttribute("aria-disabled") === "true") return false;
        hit.scrollIntoView({ block: "center" }); hit.click(); return true;`, name, exact);
      if (done) return;
      if (Date.now() > end) throw new Error(`no "${name}" to press; the page says: ${(await this.state()).text.slice(0, 400)}`);
      await sleep(300);
    }
  }
  async fill(label: string, value: string): Promise<void> {
    const found = await this.run(`const [label] = arguments;
      const field = [...document.querySelectorAll("input, textarea")].find((e) => e.getClientRects().length && ([...(e.labels || [])].some((l) => l.innerText.trim().startsWith(label)) || (e.getAttribute("aria-label") || "").startsWith(label)));
      if (!field) return null; field.focus(); return field;`, label);
    if (!found) throw new Error(`no field "${label}"`);
    const element = Object.values(found as Record<string, string>)[0];
    await webdriver("POST", `/session/${this.id}/element/${element}/value`, { text: value });
  }
  go = (hash: string) => this.run("location.hash = arguments[0]", hash);
  async picture(name: string): Promise<void> {
    const png = await webdriver("GET", `/session/${this.id}/screenshot`);
    if (typeof png === "string") writeFileSync(join(out as string, `${name}.png`), Buffer.from(png, "base64"));
  }
}

async function main(): Promise<void> {
  const native = args.get("--native-driver");
  const driver = spawn("tauri-driver", native ? ["--native-driver", native] : [], { stdio: ["ignore", "inherit", "inherit"] });
  let window: Window | null = null;
  const step = async (name: string, act: (window: Window) => Promise<unknown>) => {
    if (!window) return;
    const label = `${String(steps.length + 1).padStart(2, "0")}-${name}`;
    const from = Date.now();
    let problem: string | undefined;
    try { await act(window); } catch (error) { problem = error instanceof Error ? error.message : String(error); }
    await sleep(700); // The page has stopped moving.
    const state = await window.state().catch(() => null);
    if (!problem && !state) problem = "the window does not answer";
    if (!problem && state?.crash) problem = "the page crashed";
    if (!problem && state?.wide) problem = "the page is wider than its window";
    await window.picture(label).catch((error: unknown) => { problem ??= `no picture: ${String(error)}`; });
    steps.push({ step: label, ok: !problem, seconds: Math.round((Date.now() - from) / 100) / 10, heading: state?.heading, problem,
      clipped: state?.clipped, errors: state?.errors, text: state?.text.slice(0, 3000) });
    console.warn(`${problem ? "FAIL" : "ok  "} ${label} ${state?.heading ?? ""} ${problem ?? ""}`);
  };
  try {
    for (let tries = 0; ; tries++) {
      if (await fetch(`${DRIVER}/status`).then((answer) => answer.ok, () => false)) break;
      if (tries > 60) throw new Error("tauri-driver did not start");
      await sleep(500);
    }
    const session = (await webdriver("POST", "/session", {
      capabilities: { alwaysMatch: { browserName: "wry", "tauri:options": { application: app } } },
    })) as { sessionId: string };
    window = new Window(session.sessionId);

    const lesson = args.get("--lesson");
    await step("opens", (w) => w.until("a first page", (state) => !!state.heading, 90));
    const first = await window.state();
    if (!lesson && first.route.includes("welcome")) {
      await step("assistant", async (w) => { await w.click("Get started"); await w.see("Choose your AI assistant"); });
      await step("assistant-chosen", async (w) => { await w.click("Claude Code"); await w.click("Continue", true); await w.see("Sign in to Claude Code"); });
      await step("privacy", async (w) => { await w.click("Go on").catch(() => w.click("Skip for now")); await w.see("What stays on this computer"); });
      await step("study", async (w) => { await w.click("I understand"); await w.see("What do you study?"); });
      await step("course", async (w) => { await w.click("Skip", true); await w.see("Add your first course"); });
      await step("course-filled", async (w) => { await w.fill("Course name", "Statistics"); await w.click("Continue", true); await w.see("How should your notes read?"); });
      await step("style", async (w) => { await w.click("Lists"); await w.click("Use this style"); await w.see("Where are your course files?", 180); });
      await step("destination", async (w) => { await w.click("Skip for now").catch(() => w.click("Continue", true)); await w.see("Where do the notes go?"); });
      await step("schedule", async (w) => { await w.click("Continue", true); await w.see("Add your class schedule"); });
      await step("microphone", async (w) => { await w.click("Skip for now"); await w.see("Let MyNotes hear your lectures"); });
      await step("automatic", async (w) => { await w.click("Skip for now"); await w.until("the next step", (state) => !state.text.includes("Let MyNotes hear your lectures")); });
      await step("ready", async (w) => {
        for (const name of ["Not now", "Finish"]) await w.click(name, false, 4).catch(() => undefined);
        await w.see("You're ready.");
      });
      await step("enter", async (w) => { await w.click("Open MyNotes"); await w.see("Today"); });
    }
    if (!lesson) for (const page of ["today", "calendar", "library", "courses", "activity"]) {
      await step(page, async (w) => { await w.go(`#/${page}`); await w.until(page, (state) => state.route.startsWith(`#/${page}`) && !!state.heading); });
    }
    if (!lesson) for (const page of ["assistant", "transcription", "recording", "calendars", "general", "profile", "diagnostics"]) {
      await step(`settings-${page}`, async (w) => { await w.go(`#/settings/${page}`); await w.until("settings", (state) => !!state.heading); });
    }

    // One recording, with the real engine.
    if (lesson) {
      await step("lesson", async (w) => { await w.go(`#/lessons/${lesson}`); await w.until("the lesson", (state) => /transcribe/i.test(state.text)); });
      await step("transcribing", async (w) => { await w.click("Transcribe"); await sleep(1500); });
      await step("transcript", (w) => w.until("the transcript", (state) => /country/i.test(state.text), 600));
      await step("back-in-the-library", async (w) => { await w.go("#/library"); await sleep(1000); });
    }
    await step("narrow-window", async (w) => {
      await webdriver("POST", `/session/${w.id}/window/rect`, { width: 900, height: 640 });
      await w.go("#/today");
    });
  } finally {
    if (window) await webdriver("DELETE", `/session/${window.id}`).catch(() => undefined);
    driver.kill();
    writeFileSync(join(out as string, "tour.json"), JSON.stringify({ platform: process.platform, steps }, null, 1));
  }
  const failed = steps.filter((item) => !item.ok);
  console.warn(`${steps.length - failed.length} of ${steps.length} steps`);
  if (failed.length || !steps.length) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
