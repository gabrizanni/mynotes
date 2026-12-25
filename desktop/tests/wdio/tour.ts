/**
 * A walk through the installed app on a computer nobody sits at (Linux under Xvfb, Windows on its
 * hosted desktop): it opens the real window with `tauri-driver`, does what a student does, and
 * saves a picture of every step.
 *
 *   node tests/wdio/tour.ts --part <name> --app <binary> --out <folder>
 *     [--lang en|it] [--setup yes] [--missing <command>] [--agent <script>] [--lesson <id>] [--course <code>] [--audio <file>] [--heard <words>] [--native-driver <msedgedriver.exe>]
 *
 * Parts: `alone` (the app without its engine), `first` (the first launch; with `--setup` the app
 * installs its engine, `--missing` is the command that installs what setup says is missing, `--agent`
 * is put on PATH as `claude` halfway, the way a student installs it when asked), `pages` (every page;
 * `--audio` is imported from the file dialog of the system), `record` (from Today, then into the
 * course), `lesson` (transcript, playing, notes in the Word), `play` (lessons are heard, the Word opened), `schedule`
 * (a lesson of three minutes from now, recorded with the window closed), `recorded` (what came of it;
 * with `--heard`, the words to find in its transcript), `wayland` (a session where the system gives no shortcut; it records too).
 *
 * A step that fails keeps its picture and what the page said, and the walk goes on from the next
 * page: one run shows everything that is wrong. `tour.json` has every step; exit 1 if one failed.
 */
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

// The walk presses the words of the app itself, in either language: a changed label never breaks it.
registerHooks({
  resolve(name, context, next) {
    try {
      return next(name, context);
    } catch (error) {
      if (!name.startsWith(".")) throw error;
      try { return next(`${name}.ts`, context); } catch { return next(`${name}/index.ts`, context); }
    }
  },
});
const { en } = await import("../../src/i18n/en/index");
const { it } = await import("../../src/i18n/it/index");

const DRIVER = "http://127.0.0.1:4444";
const args = new Map<string, string>();
for (let at = 2; at < process.argv.length; at += 2) args.set(process.argv[at] ?? "", process.argv[at + 1] ?? "");
const app = args.get("--app");
const out = args.get("--out");
const part = args.get("--part") ?? "pages";
const t = args.get("--lang") === "it" ? it : en;
if (!app || !out) throw new Error("usage: tour.ts --part <name> --app <binary> --out <folder>");
mkdirSync(out, { recursive: true });

interface Step { step: string; ok: boolean; seconds: number; heading?: string | null; problem?: string; clipped?: string[]; errors?: unknown[]; text?: string }
const steps: Step[] = [];
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function webdriver(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${DRIVER}${path}`, {
    method,
    signal: AbortSignal.timeout(120_000),
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer = (await response.json()) as { value: unknown };
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(answer.value).slice(0, 300)}`);
  return answer.value;
}

/** Runs in the page: finds what a student would read as `name`, in the dialog on top if there is one. */
const FIND = `
  const [name, exact] = arguments;
  const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const says = (e) => (e.getAttribute("aria-label") || e.innerText || "").replace(/\\s+/g, " ").trim();
  const page = [...document.querySelectorAll("dialog[open]")].pop() || document;
  const all = [...page.querySelectorAll("button, a, [role=button], [role=radio], [role=tab], [role=menuitem], label, summary")].filter(shown);
  const hit = all.find((e) => says(e) === name) || (exact ? null : all.find((e) => says(e).startsWith(name)) || all.find((e) => says(e).includes(name)));
`;
const FIELD = `
  const page = [...document.querySelectorAll("dialog[open]")].pop() || document;
  const field = [...page.querySelectorAll("input, textarea")].find((e) => e.getClientRects().length
    && ([...(e.labels || [])].some((l) => l.innerText.trim().startsWith(arguments[0])) || (e.getAttribute("aria-label") || "").startsWith(arguments[0])));
  const set = (value) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
`;
const STATE = `
  const h = [...document.querySelectorAll("[role=dialog] h1, [role=dialog] h2, h1, h2")].find((e) => e.getClientRects().length);
  const clipped = [...document.querySelectorAll("button, h1, h2, h3, label, a")].filter((e) => e.getClientRects().length && e.clientWidth > 1
    && e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflowX !== "visible" && getComputedStyle(e).textOverflow !== "ellipsis").map((e) => e.innerText.trim().slice(0, 60));
  return { heading: h ? h.innerText.trim() : null, text: document.body.innerText.trim(), route: location.hash, clipped,
    wide: document.documentElement.scrollWidth > innerWidth + 1, tall: document.documentElement.scrollHeight > innerHeight + 1, crash: !!document.querySelector("[data-crash-screen]"), errors: window.__mynotesErrors || [] };
`;
interface State { heading: string | null; text: string; route: string; clipped: string[]; wide: boolean; tall: boolean; crash: boolean; errors: unknown[] }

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
    const found = await this.run(`${FIELD} if (!field) return null; set(""); field.focus(); return field;`, label);
    if (!found) throw new Error(`no field "${label}"`);
    const element = Object.values(found as Record<string, string>)[0];
    await webdriver("POST", `/session/${this.id}/element/${element}/value`, { text: value });
  }
  /** A day or an hour: each system types them in its own order. */
  async put(label: string, value: string): Promise<void> {
    if (!(await this.run(`${FIELD} if (!field) return false; set(arguments[1]); return true;`, label, value))) throw new Error(`no field "${label}"`);
  }
  go = (hash: string) => this.run("location.hash = arguments[0]", hash);
  async picture(name: string): Promise<void> {
    const png = await webdriver("GET", `/session/${this.id}/screenshot`);
    if (typeof png === "string") writeFileSync(join(out as string, `${name}.png`), Buffer.from(png, "base64"));
  }
  /** Moves what scrolls to its end; false when all of it was on screen. */
  scroll = (to: "end" | "start") => this.run(`
    const long = [...document.querySelectorAll("*")].filter((e) => e.scrollHeight > e.clientHeight + 24 && e.clientHeight > 300 && /auto|scroll/.test(getComputedStyle(e).overflowY)).pop();
    if (!long) return false; long.scrollTop = arguments[0] === "end" ? long.scrollHeight : 0; return true;`, to);
}

/** The whole screen, with the frame of the window and what is over it. */
function screen(name: string): void {
  if (process.platform === "linux") spawnSync("import", ["-window", "root", join(out as string, `${name}.png`)]);
}

type Act = (window: Window) => Promise<unknown>;
/** `next`: where the walk goes on when the step does not get there by itself. */
type Do = (name: string, act: Act, next?: string) => Promise<boolean>;

const PROVIDER = "Claude Code";

/** The app alone, before its engine is installed. */
async function alone(step: Do): Promise<void> {
  const o = t.onboarding;
  await step("opens", (w) => w.until("a first page", (state) => !!state.heading, 90));
  await step("assistant", async (w) => { await w.click(o.getStarted); await w.see(o.steps.assistant); });
  await step("setup-asked", async (w) => { await w.click(PROVIDER); await w.click(t.common.continue, true); await sleep(6000); });
}

async function first(step: Do): Promise<void> {
  const o = t.onboarding;
  const go = t.common.continue;
  await step("opens", async (w) => {
    await w.until("a first page", (state) => !!state.heading, 90);
    await w.see(o.steps.language);
  });
  await step("assistant", async (w) => { await w.click(o.getStarted); await w.see(o.steps.assistant); }, "assistant");
  await step("assistant-help", async (w) => { await w.click(o.assistant.which); await w.see(o.assistant.whichBody); });
  if (args.get("--setup")) {
    await step("setup-running", async (w) => { await w.click(PROVIDER); await w.click(go, true); await w.see(o.signIn.title(PROVIDER)); await sleep(4000); }, "sign-in");
    await step("setup-details", async (w) => { await w.click(o.setup.panelTitle); await sleep(3000); });
    const missing = args.get("--missing");
    if (missing) {
      await step("setup-paused", (w) => w.see(o.setup.reasons.LIBREOFFICE_MISSING ?? "", 600));
      await step("setup-again", async (w) => {
        if (spawnSync("bash", ["-c", missing], { stdio: "inherit" }).status !== 0) throw new Error(`failed: ${missing}`);
        await w.click(o.setup.retry);
        await sleep(3000);
      });
    }
    await step("setup-done", (w) => w.until("the engine", (state) => state.text.includes(o.setup.complete), 600));
    await step("sign-in-missing", async (w) => { await w.click(o.signIn.checkAgain); await w.see(o.signIn.missing(PROVIDER)); });
  } else await step("sign-in-missing", async (w) => { await w.click(PROVIDER); await w.click(go, true); await w.see(o.signIn.missing(PROVIDER)); }, "sign-in");
  await step("privacy", async (w) => {
    const agent = args.get("--agent");
    if (agent) {
      const claude = join(homedir(), ".local", "bin", "claude");
      copyFileSync(agent, claude);
      chmodSync(claude, 0o755);
      await w.click(o.signIn.checkAgain);
    } else await w.click(o.signIn.later);
    await w.see(o.steps.privacy, 40);
  }, "privacy");
  await step("study", async (w) => { await w.click(o.privacy.accept); await w.see(o.steps.studies); }, "studies");
  await step("study-filled", async (w) => { await w.fill(o.studies.label, "Second-year history."); await w.click(o.studies.goals.exam); });
  await step("course", async (w) => { await w.click(go, true); await w.see(o.steps.course); }, "course");
  await step("course-empty", async (w) => { await w.click(go, true); await w.see(o.course.nameRequired); });
  await step("course-filled", async (w) => { await w.fill(o.course.name, "Rhetoric"); await w.fill(o.course.about, "Famous speeches, read closely."); await w.click(o.course.details); });
  await step("style", async (w) => { await w.click(go, true); await w.see(o.steps.style); }, "style");
  await step("style-chosen", async (w) => { await w.click(o.style.layouts.lists); await w.scroll("end"); });
  await step("files", async (w) => { await w.click(o.style.use); await w.see(o.steps.files, 180); }, "files");
  await step("word", async (w) => { await w.click(go, true); await w.see(o.steps.word); }, "word");
  await step("schedule", async (w) => { await w.click(go, true); await w.see(o.steps.schedule); }, "schedule");
  await step("schedule-wrong", async (w) => { await w.fill(o.schedule.url, "http://example.org/timetable.ics"); await w.click(o.schedule.preview); await w.see(o.schedule.errors.scheme); });
  await step("microphone", async (w) => { await w.click(o.window.skip); await w.see(o.steps.microphone); }, "microphone");
  await step("microphone-live", async (w) => { await w.click(o.microphone.test); await w.see(o.microphone.left, 60); });
  await step("microphone-saved", (w) => w.see(o.microphone.question, 100));
  await step("microphone-played", async (w) => { await w.click(o.microphone.play); await sleep(4000); await w.see(o.microphone.pause, 1); });
  await step("automatic", async (w) => { await w.click(o.microphone.yes); await w.see(o.steps.automatic); }, "automatic");
  // Pressed on the keyboard, not in the page: the system must bring them back to the app.
  if (process.platform === "linux") {
    await step("shortcut", async (w) => { spawnSync("xdotool", ["key", "alt+shift+r"]); await w.see(o.automatic.shortcutDone, 10); });
  }
  await step("automatic-on", async (w) => { await w.click(o.automatic.turnOn); await w.see(o.steps["first-notes"], 60); }, "first-notes");
  await step("first-notes-file", async (w) => { await w.click(o.firstNotes.have.title); await w.see(o.firstNotes.dropTitle); });
  await step("ready", async (w) => { await w.click(o.firstNotes.later.title); await w.click(o.firstNotes.finish); await w.see(o.steps.ready); }, "ready");
  await step("enter", async (w) => { await w.click(o.ready.open); await w.see(t.today.title); });
}

async function pages(step: Do): Promise<void> {
  await step("opens", async (w) => {
    await w.until("a first page", (state) => !!state.heading, 90);
    await w.go("#/settings/general");
    await w.click(args.get("--lang") === "it" ? "Italiano" : "English");
    await w.see(t.settings.general.intro);
  });
  const course = args.get("--course");
  const tabs = ["lessons", "notes", "style", "profile", "files"].map((tab) => `courses/${course}/${tab}`);
  const settings = ["assistant", "transcription", "recording", "calendars", "general", "profile", "diagnostics"].map((section) => `settings/${section}`);
  for (const page of ["today", "calendar", "calendar?view=month", "library", "courses", ...(course ? tabs : []), "courses/new", "activity", ...settings]) {
    await step(page.replace(/\W+/g, "-"), async (w) => {
      await w.go(`#/${page}`);
      await w.until(page, (state) => state.route.startsWith(`#/${page.split("?")[0]}`) && !!state.heading);
      await sleep(1500); // What the engine is asked for has come.
      if (page === "settings/diagnostics") await w.until("the checks", (state) => state.text.includes(t.settings.diagnostics.names.word ?? ""), 60);
    });
  }
  for (const page of ["language", "assistant", "sign-in", "privacy", "studies", "course", "schedule", "microphone", "automatic", "first-notes", "ready"]) {
    await step(`welcome-${page}`, async (w) => { await w.go(`#/welcome/${page}`); await w.until(page, (state) => state.route.endsWith(page) && !!state.heading); await sleep(1500); });
  }
  // The button opens the file dialog of the system, where only a keyboard gets.
  const audio = args.get("--audio");
  if (audio) {
    const folder = audio.slice(0, audio.lastIndexOf("/") + 1);
    await step("import", async (w) => {
      await w.go("#/library");
      await w.click(t.library.importAudio);
      await sleep(3000);
      spawnSync("xdotool", ["type", "--delay", "40", folder]);
      await sleep(2000);
      screen("import-dialog");
      spawnSync("xdotool", ["type", "--delay", "40", audio.slice(folder.length)]);
      await sleep(1000);
      spawnSync("xdotool", ["key", "Return"]);
      await w.see(t.library.import.reviewBody, 30);
    });
    await step("imported", async (w) => { await w.click(t.library.import.submit(1)); await w.see(t.library.import.done(1), 60); await sleep(1500); });
  }
  await step("schedule-lesson", async (w) => { await w.go("#/calendar"); await w.click(t.calendar.scheduleLesson); });
  await step("schedule-lesson-closed", (w) => w.click(t.common.cancel));
  await step("palette", async (w) => {
    await w.run(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }))`);
    await w.until("the commands", (state) => state.text.includes(t.palette.goTo(t.nav.today)));
  });
  await step("palette-closed", (w) => w.run(`document.querySelector("dialog[open]")?.dispatchEvent(new Event("cancel", { cancelable: true }))`));
  await step("chat", async (w) => { await w.go("#/today"); await w.click(t.nav.assistant); await w.see(t.assistant.suggestions); });
  await step("chat-closed", (w) => w.click(t.assistant.close));
  await step("dark", async (w) => { await w.go("#/settings/general"); await w.click(t.settings.themeDark); });
  await step("dark-today", (w) => w.go("#/today"));
  await step("dark-library", (w) => w.go("#/library"));
  await step("light-again", async (w) => { await w.go("#/settings/general"); await w.click(t.settings.themeSystem); });
  await step("narrow", async (w) => { await webdriver("POST", `/session/${w.id}/window/rect`, { width: 960, height: 640 }); await w.go("#/today"); });
}

async function record(step: Do): Promise<void> {
  const course = args.get("--course") ?? "";
  await step("opens", async (w) => { await w.until("a first page", (state) => !!state.heading, 90); await w.go("#/today"); await w.see(t.today.action.record); });
  await step("recording", async (w) => { await w.click(t.today.action.record); await w.see(t.today.hero.recordingNow, 40); await sleep(20_000); });
  screen("recording-screen");
  if (process.platform === "linux") spawnSync("bash", ["-c", 'systemd-inhibit --list --no-pager > "$0/inhibit.txt" 2>&1', out as string]);
  await step("elsewhere", async (w) => { await w.go("#/settings/recording"); await sleep(1000); });
  await step("stopped", async (w) => { await w.go("#/today"); await w.click(t.today.action.stop); await sleep(1500); });
  screen("stopped-screen");
  await step("saved", (w) => w.until("the saved audio", (state) => !state.text.includes(t.today.hero.recordingNow) && !state.text.includes(t.nav.recorderSaving), 60));
  await step("in-the-library", async (w) => { await w.go("#/library?unassigned=1"); await w.see(t.common.unassigned); await sleep(1500); });
  await step("chosen", async (w) => {
    await w.run(`const row = [...document.querySelectorAll("main li, main [role=option], main [role=row]")].find((e) => e.innerText.includes(arguments[0])); (row?.querySelector("button, a") || row)?.click();`, t.common.unassigned);
    await w.see(t.library.detail.assignTitle);
  });
  await step("assigned", async (w) => { await w.fill(t.library.detail.assignNumber, "2"); await w.click(t.library.detail.assign); await w.see(t.library.detail.assigned("Rhetoric"), 30); });
  await transcript(step, `${course}-L02`);
}

/** The lesson heard by the real engine, asked from its page. */
async function transcript(step: Do, lesson: string): Promise<void> {
  const s = t.lesson.states;
  await step("lesson", async (w) => { await w.go(`#/lessons/${lesson}`); await w.see(s.notTranscribedTitle, 120); });
  const asked = await step("transcribing", async (w) => {
    await w.click(s.transcribeOnly);
    await w.until("the transcription", (state) => !state.text.includes(s.notTranscribedTitle));
    await sleep(3000);
  });
  if (asked) await step("transcript", (w) => w.until("the transcript", (state) => {
    if (state.text.includes(s.failedTitle)) throw new Error(`the transcription stopped: ${state.text.slice(-900)}`);
    return new RegExp(args.get("--heard") ?? "country", "i").test(state.text);
  }, 900));
}

async function playing(step: Do): Promise<void> {
  await step("playing", async (w) => {
    await w.click(t.lesson.player.play, true);
    await w.until("the sound", (state) => /0:0[2-9]/.test(state.text), 10);
  });
  await step("paused", (w) => w.click(t.lesson.player.pause, true, 3));
}

async function play(step: Do): Promise<void> {
  await step("opens", (w) => w.until("a first page", (state) => !!state.heading, 90));
  await step("lesson", async (w) => { await w.go(`#/lessons/${args.get("--lesson")}`); await w.see(t.lesson.player.keys); });
  await playing(step);
  await step("a-recording-of-the-recorder", async (w) => {
    await w.go(`#/courses/${args.get("--course")}/lessons`);
    await w.click(t.common.lesson(2), true);
    await w.see(t.lesson.player.keys);
    await w.click(t.lesson.player.play, true).catch(() => undefined);
    // The AppImage does not know AAC: the engine makes a WAV first.
    await w.until("the sound", (state) => {
      if (state.text.includes(t.lesson.player.failed)) throw new Error("the recording does not play");
      return /0:0[2-9]/.test(state.text);
    }, 40);
  });
  await openWord(step, args.get("--lesson") ?? "");
}

/** What the app opens is a window of another program: on Linux it is LibreOffice, with the name of the file. */
async function openWord(step: Do, lesson: string): Promise<void> {
  await step("open-word", async (w) => {
    await w.go(`#/lessons/${lesson}`);
    await w.click(t.lesson.rail.openInWord);
    if (process.platform !== "linux") return sleep(25_000);
    const end = Date.now() + 90_000;
    while (!/LibreOffice/.test(spawnSync("wmctrl", ["-l"], { encoding: "utf8" }).stdout)) {
      if (Date.now() > end) throw new Error("the Word did not open");
      await sleep(1000);
    }
    await sleep(6000);
  });
  screen("open-word-screen");
}

async function wayland(step: Do): Promise<void> {
  const o = t.onboarding;
  const unpromised = (text: string) => !text.includes(o.automatic.shortcutTitle) && !text.includes(t.settings.recording.shortcut);
  await step("opens", (w) => w.until("a first page", (state) => !!state.heading, 90));
  await step("automatic", async (w) => { await w.go("#/welcome/automatic"); await w.until("no shortcut", (state) => state.text.includes(o.automatic.status) && unpromised(state.text), 10); });
  await step("settings", async (w) => { await w.go("#/settings/recording"); await w.until("no shortcut", (state) => state.text.includes(t.settings.recording.recorder) && unpromised(state.text), 10); });
  await step("recording", async (w) => { await w.go("#/today"); spawnSync(app as string, ["--action", "record-dialog"], { timeout: 20_000 }); await w.see(t.today.hero.recordingNow, 40); await sleep(5000); });
  await step("stopped", async (w) => { await w.click(t.today.action.stop); await w.until("the saved audio", (state) => !state.text.includes(t.today.hero.recordingNow) && !state.text.includes(t.nav.recorderSaving), 60); });
}

async function lesson(step: Do): Promise<void> {
  const id = args.get("--lesson") ?? "";
  const g = t.lesson.generate;
  await step("opens", (w) => w.until("a first page", (state) => !!state.heading, 90));
  await transcript(step, id);
  await playing(step);
  await step("notes-sheet", async (w) => { await w.click(t.lesson.generateNotes); await w.see(g.quality); await sleep(2500); });
  await step("notes-running", async (w) => { await w.click(g.start); await sleep(2500); });
  await step("notes-written", (w) => w.until("the notes in the Word", (state) => state.text.includes(t.lesson.outcome.completed(t.common.lesson(1), 1)) || /to check|da controllare/.test(state.text), 300));
  await step("lesson-after", async (w) => {
    await w.run(`document.querySelector("dialog[open]")?.dispatchEvent(new Event("cancel", { cancelable: true }))`);
    await w.go("#/today"); await w.go(`#/lessons/${id}`); await sleep(2000);
  });
  await step("today-after", async (w) => { await w.go("#/today"); await sleep(1500); });
  await openWord(step, id);
}

async function schedule(step: Do): Promise<void> {
  const d = t.calendar.dialog;
  const hour = (minutes: number) => new Date(Date.now() + minutes * 60_000).toTimeString().slice(0, 5);
  await step("opens", (w) => w.until("a first page", (state) => !!state.heading, 90));
  await step("lesson-to-schedule", async (w) => {
    await w.go("#/calendar");
    await w.click(t.calendar.scheduleLesson);
    await w.see(d.addTitle);
    await w.fill(d.lessonNumber, "3");
    await w.put(d.start, hour(2));
    await w.put(d.end, hour(3));
  });
  await step("scheduled", async (w) => { await w.click(d.submitAdd); await w.see(d.added, 20); });
  await step("in-the-calendar", async (w) => { await sleep(1000); await w.go("#/calendar"); });
  await step("on-today", async (w) => { await w.go("#/today"); await sleep(1000); });
}

async function recorded(step: Do): Promise<void> {
  await step("opens", (w) => w.until("a first page", (state) => !!state.heading, 90));
  await step("today", async (w) => { await w.go("#/today"); await sleep(1500); });
  await transcript(step, `${args.get("--course")}-L03`);
  await step("library", async (w) => { await w.go("#/library"); await sleep(1500); });
  await step("activity", async (w) => { await w.go("#/activity"); await sleep(1500); });
}

const PARTS: Record<string, (step: Do) => Promise<void>> = { alone, first, pages, record, lesson, play, schedule, recorded, wayland };

/**
 * The app and its engine have ended: one that is still there takes the place of the app the next part opens, and the
 * driver has no window. Now and then the driver leaves its own with an empty window, and that one never ends.
 */
async function gone(): Promise<void> {
  const there = (...what: string[]) => spawnSync("pgrep", what).status === 0;
  const end = Date.now() + 10_000;
  while (there("-x", "mynotes-desktop") && Date.now() < end) await sleep(300);
  if (there("-x", "mynotes-desktop")) {
    console.warn("the driver left its app there: closed by the walk");
    spawnSync("pkill", ["-x", "mynotes-desktop"]);
  }
  while (there("-f", "mynotes serve") && Date.now() < end + 10_000) await sleep(300);
}

async function main(): Promise<void> {
  const walk = PARTS[part];
  if (!walk) throw new Error(`no part "${part}"`);
  const native = args.get("--native-driver");
  const driver = spawn("tauri-driver", native ? ["--native-driver", native] : [], { stdio: ["ignore", "inherit", "inherit"] });
  let window: Window | null = null;
  const step: Do = async (name, act, next) => {
    if (!window) return false;
    const label = `${String(steps.length + 1).padStart(2, "0")}-${name}`;
    const from = Date.now();
    let problem: string | undefined;
    try { await act(window); } catch (error) { problem = error instanceof Error ? error.message : String(error); }
    await sleep(700); // The page has stopped moving.
    const state = await window.state().catch(() => null);
    if (!problem && !state) problem = "the window does not answer";
    if (!problem && state?.crash) problem = "the page crashed";
    if (!problem && state?.wide) problem = "the page is wider than its window";
    if (!problem && state?.tall) problem = "the whole window scrolls, not the page in it";
    await window.picture(label).catch((error: unknown) => { problem ??= `no picture: ${String(error)}`; });
    if (await window.scroll("end").catch(() => false)) {
      await sleep(200);
      await window.picture(`${label}-below`).catch(() => undefined);
      await window.scroll("start").catch(() => undefined);
    }
    steps.push({ step: label, ok: !problem, seconds: Math.round((Date.now() - from) / 100) / 10, heading: state?.heading, problem,
      clipped: state?.clipped, errors: state?.errors, text: state?.text.slice(0, 3000) });
    console.warn(`${problem ? "FAIL" : "ok  "} ${label} ${state?.heading ?? ""} ${problem ?? ""}`);
    if (problem && next) await window.go(`#/welcome/${next}`).catch(() => undefined);
    return !problem;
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
    await walk(step);
  } finally {
    if (window) await webdriver("DELETE", `/session/${window.id}`).catch(() => undefined);
    if (process.platform === "linux") await gone();
    driver.kill();
    writeFileSync(join(out as string, "tour.json"), JSON.stringify({ platform: process.platform, part, steps }, null, 1));
  }
  const failed = steps.filter((item) => !item.ok);
  console.warn(`${steps.length - failed.length} of ${steps.length} steps`);
  if (failed.length || !steps.length) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
