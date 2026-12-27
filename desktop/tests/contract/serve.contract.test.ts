/**
 * Contract tests: the app's zod schemas (`src/rpc/schema.ts`) against the real `mynotes serve`.
 *
 * - The server runs from a serve checkout (`MYNOTES_SERVE_REPO`, else this repository once the
 *   server is in it) on a temporary workspace, with a private HOME, runtime folders and a PATH
 *   without agent CLIs. The workspace is built through the API itself (course, schedule,
 *   recordings folder, queue settings, one finished job).
 * - Every method in the app's table that the server answers without an agent, a recorder or the
 *   network is called with the params the app sends, through the app's own `RpcClient`.
 * - `EXPECTED` records, per method, whether the app's schema accepts the real answer today. A
 *   `drift` entry is a known mismatch: the test fails when it disappears, so the entry is
 *   removed together with the fix (nothing silently starts or stops parsing).
 * - `MYNOTES_CONTRACT_RECORD=1` writes every real answer, scrubbed of temporary paths, to
 *   `tests/fixtures/rpc-real/`. They do not replace `tests/fixtures/rpc/`: the mock fixtures
 *   describe the screens' scenarios (a recording lesson, a notes run, …) that an empty fixture
 *   workspace cannot produce.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, dirname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { answersOnly, fromSession, isRestricted } from "../../src/features/assistant/model";
import { calendarLessons } from "../../src/features/calendar/model";
import { applyProfile, courseLessons, courseRecord, profileDraft, rebaseProfile, withPublicationMode } from "../../src/features/courses/model";
import { draftOf, editPatch, previewEdit, saveEdit } from "../../src/features/lesson/edit";
import { gatheredFiles, outcomeOf as notesOutcomeOf, planBlocks } from "../../src/features/lesson/generate/model";
import { deriveLesson, type LessonDetail } from "../../src/features/lesson/model";
import { canDelete } from "../../src/features/lesson/RemoveLesson";
import { looseFiles, namesOf, proposeNumbers, suggestedCourse } from "../../src/features/library/assignment";
import { audioRefusal, buildItems, deriveLibrary, planImport } from "../../src/features/library/model";
import { createFormatters } from "../../src/i18n/format";
import { writeReport } from "../../src/features/feedback/model";
import { createRpcClient, type RpcClient } from "../../src/rpc/client";
import { courseRevision, saveCourse, selectionParams } from "../../src/rpc/courses";
import { refusalCode, RpcCode, RpcError } from "../../src/rpc/errors";
import { finishedFields, runJob, untilJobFinished } from "../../src/rpc/jobs";
import { refusalOf } from "../../src/rpc/outcome";
import { backendDate, localDay } from "../../src/rpc/lessons";
import { methods, notifications, type JobMethod, type MethodName, type NotificationName } from "../../src/rpc/schema";
import { createAppStore, initialAppState, type AppStore } from "../../src/state";
import { buildEnvironment, DESKTOP, serveCheckout, silentWav, startServer, writeRecording, type Fixture } from "./engine";
import { plant } from "./seed";
import type { StdioTransport } from "./stdioTransport";

const RECORD = process.env.MYNOTES_CONTRACT_RECORD === "1";
const RECORD_DIR = join(DESKTOP, "tests/fixtures/rpc-real");
/** Placeholder for the temporary root in recorded fixtures. */
const SCRUBBED_ROOT = "/tmp/mynotes-contract";

/** Answered by the Rust shell (src-tauri/src/installer.rs), never by the server. */
const SHELL_METHODS: readonly MethodName[] = ["setup.status", "setup.run"];
/**
 * Modelled by the app but not in docs/SERVE.md yet: the server must not know them. When it
 * does, this test fails, so the entry moves to the called methods with its real shape.
 */
const PENDING_METHODS: readonly MethodName[] = [];
/** Called by "settings or a work folder MyNotes cannot use", with an engine that has them: an older one stops in its own words. */
const REPAIR_METHODS: readonly MethodName[] = ["config.restore", "workspace.create"];
/**
 * Job-lane methods (docs/SERVE.md "Jobs") the app awaits: each is started and followed to its
 * `job.finished` by the job-lane test below, through the app's own `runJob` / `untilJobFinished`.
 */
const JOB_METHODS: readonly MethodName[] = ["capture.connect", "capture.sync", "capture.enable", "capture.disable", "notes.publish", "lesson.process", "course.restoreWord", "update.download"];
/** Need a real lesson or file, so "lessons and recordings" below calls them in a sequence. */
const LESSON_METHODS: readonly MethodName[] = ["library.importAudio", "library.importTranscript", "library.editLesson", "capture.assign", "library.download", "library.relink", "library.excludeAudio", "library.restoreAudio", "library.finish"];
/** Not called here, with the reason: an agent, the recorder, the network, a download, or OS state. */
const NOT_CALLED: Partial<Record<MethodName, string>> = {
  "notes.run": "starts an agent",
  "provider.login": "starts an agent sign-in",
  "capture.start": "starts the recorder",
  "capture.test": "starts the recorder",
  "capture.recover": "asks the recorder",
  "capture.confirmTest": "needs a recorded test file",
  "capture.unsubscribe": "needs a connected calendar",
  "capture.setImportMode": "needs a connected calendar",
  "capture.excludeTitle": "needs a connected calendar",
  "capture.addSearch": "needs a connected calendar",
  "capture.removeSearch": "needs a connected calendar",
  "models.refresh": "asks the provider over the network",
  "transcription.run": "starts speech recognition",
  "speech.installModel": "downloads the speech model",
  "speech.verify": "starts speech recognition",
  "word.installRenderer": "downloads LibreOffice",
  "word.verifyRenderer": "starts LibreOffice",
  "queue.enqueue": "starts the transcription runner",
  "queue.job": "needs a queue job",
  "library.preferAudio": "needs an imported recording id",
  "preferences.saveModels": "needs a provider and a saved revision",
  "notes.restore": "needs a saved backup",
  "assistant.start": "starts an agent turn",
  "assistant.send": "starts an agent turn",
  "update.open": "would open an installer on this computer",
};

const REPORT_ID = "0123456789abcdef";

type Expectation = { parses: true } | { drift: string } | { error: number; why: string };

function scrub(value: unknown, root: string): unknown {
  return JSON.parse(JSON.stringify(value).split(root).join(SCRUBBED_ROOT)) as unknown;
}

const TRANSCRIPT_TEXT = "[00:00:01–00:00:09] professor: Today, sampling distributions.\n[00:00:10–00:00:15] UNKNOWN: A question.\n";

let fixture: Fixture;
let transport: StdioTransport;
let rpc: RpcClient;
let courseCode = "";
let jobId = "";
const seen = new Map<string, unknown[]>();
const recorded = new Map<string, unknown>();

/** Raw call for workspace seeding (methods the app does not model yet). */
async function seed(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const answer = await transport.request(method, params);
  recorded.set(method, answer);
  return answer as Record<string, unknown>;
}

async function waitFor<T>(probe: () => T | undefined, limitMs: number): Promise<T | undefined> {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    const value = probe();
    if (value !== undefined) return value;
    await new Promise((done) => setTimeout(done, 100));
  }
  return probe();
}

beforeAll(async () => {
  fixture = buildEnvironment(serveCheckout());
  transport = startServer(fixture);
  transport.subscribe((method, params) => {
    const list = seen.get(method) ?? [];
    list.push(params);
    seen.set(method, list);
  });
  // Record each raw answer under its method, whatever the schema makes of it.
  rpc = createRpcClient({
    ...transport,
    request: async (method, params) => {
      const answer = await transport.request(method, params);
      recorded.set(method, answer);
      return answer;
    },
  });
  await rpc.call("system.hello", { protocol: 1 });

  const added = await seed("course.add", { name: "Synthetic Systems", deferContext: true });
  const course = (added.data as { course?: { code?: string } } | undefined)?.course;
  courseCode = course?.code ?? "";
  await seed("capture.configure", { config: {} });
  await seed("capture.import", {
    events: [1, 2, 3].map((lesson) => ({
      courseCode,
      lessonNumber: lesson,
      title: `Lesson ${lesson}`,
      startsAt: `2030-03-0${lesson}T09:00:00Z`,
      endsAt: `2030-03-0${lesson}T10:30:00Z`,
    })),
  });
  await seed("library.folder", { path: join(fixture.root, "recordings") });
  // A lesson transcript in the managed folder, named after lesson 1 (what `notes` would read).
  mkdirSync(join(fixture.root, "recordings", "Trascrizioni"), { recursive: true });
  writeFileSync(join(fixture.root, "recordings", "Trascrizioni", `${courseCode}-L01.txt`), TRANSCRIPT_TEXT);
  await seed("queue.configure", { parallel: 1 });
  // One real job, so job.list / job.get / job notifications carry a record.
  const started = await seed("capture.sync", { ifDue: true });
  jobId = typeof started.jobId === "string" ? started.jobId : "";
  if (jobId) await seed("job.wait", { jobId, timeoutSeconds: 60 });
}, 240_000);

afterAll(async () => {
  const code = await transport?.shutdown();
  if (RECORD && fixture) {
    mkdirSync(RECORD_DIR, { recursive: true });
    for (const [name, value] of [...recorded, ...[...seen].map(([n, list]) => [`${n}.notification`, list[0]] as const)]) {
      writeFileSync(join(RECORD_DIR, `${name}.json`), `${JSON.stringify(scrub(value, fixture.root), null, 2)}\n`);
    }
  }
  if (fixture) rmSync(fixture.root, { recursive: true, force: true });
  expect(code, transport?.stderr()).toBe(0);
}, 60_000);

/** Params the app sends (src/state/slices/*.ts, the features) on the seeded workspace. */
function paramsFor(method: MethodName): unknown {
  const event = `static:${courseCode}-L01`;
  const params: Partial<Record<MethodName, unknown>> = {
    "system.hello": { protocol: 1 },
    "session.open": { visible: true },
    "session.setVisible": { visible: false },
    "watch.subscribe": { topics: ["capture", "queue", "library", "config"] },
    "doctor.get": {},
    "provider.status": { provider: "claude" },
    "models.catalog": { provider: "claude" },
    "profile.save": { skip: true },
    "course.add": { name: "Second Synthetic Course", deferContext: true },
    "course.edit": { code: courseCode, course: { name: "Synthetic Systems II" } },
    "course.link": { code: courseCode, path: join(fixture.root, "recordings"), dryRun: true },
    "style.show": { course: courseCode },
    "style.edit": { course: courseCode, reset: true },
    "style.preview": { course: courseCode },
    "capture.configure": { config: { recordBeforeSeconds: 60 } },
    "capture.addLesson": { lesson: { courseCode, lessonNumber: 9, title: "Extra lesson", startsAt: "2030-03-09T09:00:00Z", endsAt: "2030-03-09T10:30:00Z", timezone: "UTC" } },
    "capture.editLesson": { event, patch: { title: "Lesson one, renamed" } },
    "capture.resetLesson": { event },
    "queue.configure": { parallel: 1 },
    "library.list": {},
    "library.readNames": { names: ["Lezione 3.m4a"] },
    "library.inspectAudio": { paths: [join(fixture.root, "recordings", "DEMO-L01.wav")] },
    "library.playable": { path: join(fixture.root, "recordings", "DEMO-L01.wav") },
    "library.transcript": { lectureId: `${courseCode}-L01` },
    "notes.plan": { course: courseCode, lessons: "1", quality: "standard" },
    "notes.batchStatus": { batchId: "batch-missing" },
    "notes.history": { course: courseCode },
    "notes.undo": { course: courseCode },
    "notes.decline": { lecture: `${courseCode}-L01` },
    "feedback.technical": { app: "0.0.0", language: "en", screen: "settings/diagnostics", errors: [] },
    "feedback.send": { report: writeReport({ id: REPORT_ID, createdAt: "2030-03-01T09:00:00Z", kind: "idea", text: "A synthetic idea", email: "", technical: null }) },
    "feedback.discard": { id: REPORT_ID },
    "job.list": {},
    "job.get": { jobId },
    "job.wait": { jobId, timeoutSeconds: 5 },
    "job.cancel": { jobId },
    "assistant.list": { limit: 20 },
    "assistant.get": { sessionId: "session-missing" },
    "assistant.cancel": { sessionId: "session-missing" },
  };
  return params[method];
}

/**
 * What today's schemas make of the real answers (server of the serve checkout, protocol 1).
 * Drift entries name the mismatch for whoever updates src/rpc/schema.ts.
 */
const EXPECTED: Record<string, Expectation> = {
  "system.hello": { parses: true },
  "system.ping": { parses: true },
  "session.open": { parses: true },
  "session.setVisible": { parses: true },
  "watch.subscribe": { parses: true },
  "doctor.get": { parses: true },
  "provider.status": { parses: true },
  "config.get": { parses: true },
  "profile.save": { parses: true },
  "preferences.get": { parses: true },
  "models.catalog": { parses: true },
  "course.add": { parses: true },
  "course.edit": { parses: true },
  "course.link": { parses: true },
  "style.show": { parses: true },
  "style.edit": { parses: true },
  "style.preview": { parses: true },
  "capture.dashboard": { parses: true },
  "capture.pending": { parses: true },
  "capture.stop": { parses: true },
  "capture.pause": { parses: true },
  "capture.resume": { parses: true },
  "capture.configure": { parses: true },
  "capture.addLesson": { parses: true },
  "capture.editLesson": { parses: true },
  "capture.resetLesson": { parses: true },
  "queue.status": { parses: true },
  "queue.pause": { parses: true },
  "queue.resume": { parses: true },
  "queue.clear": { parses: true },
  "queue.configure": { parses: true },
  "library.list": { parses: true },
  "library.readNames": { parses: true },
  "library.inspectAudio": { parses: true },
  "library.playable": { parses: true },
  "library.verify": { parses: true },
  "library.transcript": { parses: true },
  "notes.plan": { error: RpcCode.CliError, why: "no provider in the fixture workspace" },
  "notes.batchStatus": { error: RpcCode.CliError, why: "unknown batch id" },
  "notes.history": { parses: true },
  "notes.undo": { error: RpcCode.CliError, why: "a fresh course has no update to undo" },
  "notes.decline": { error: RpcCode.CliError, why: "no notes wait for approval" },
  "feedback.technical": { parses: true },
  "feedback.send": { error: RpcCode.NotDone, why: "nothing leaves from here, so the report is kept" },
  "feedback.pending": { parses: true },
  "feedback.retry": { error: RpcCode.NotDone, why: "it still cannot leave" },
  "feedback.discard": { parses: true },
  "update.check": { parses: true },
  "job.list": { parses: true },
  "job.get": { parses: true },
  "job.wait": { parses: true },
  "job.cancel": { parses: true },
  "assistant.list": { parses: true },
  "assistant.get": { error: RpcCode.UnknownAssistantSession, why: "unknown assistant session" },
  "assistant.cancel": { error: RpcCode.UnknownAssistantSession, why: "unknown assistant session" },
};

const NOTIFICATION_EXPECTED: Partial<Record<NotificationName, Expectation>> = {
  "capture.changed": { parses: true },
  "job.started": { parses: true },
  "job.finished": { parses: true },
  "job.progress": { parses: true },
};

interface Outcome {
  kind: "parsed" | "rejected" | "error";
  code?: number;
  message?: string;
}

async function outcomeOf(method: MethodName): Promise<Outcome> {
  // Params come from paramsFor; the client checks them with the method's own schema.
  const call = rpc.call.bind(rpc) as (name: MethodName, params?: unknown) => Promise<unknown>;
  try {
    const result = await call(method, paramsFor(method));
    if (method === "watch.subscribe" && !(result as { snapshots?: { capture?: { data?: unknown } } }).snapshots?.capture?.data) {
      return { kind: "rejected", message: "no capture snapshot where the app reads it" };
    }
    return { kind: "parsed" };
  } catch (error) {
    if (!(error instanceof RpcError)) throw error;
    if (error.code === RpcCode.InvalidResult) return { kind: "rejected", code: error.code, message: JSON.stringify(error.data).slice(0, 400) };
    return { kind: "error", code: error.code, message: error.message };
  }
}

function check(name: string, outcome: Outcome, expectation: Expectation | undefined) {
  expect(expectation, `${name}: add an EXPECTED entry`).toBeDefined();
  if (!expectation) return;
  if ("parses" in expectation) expect(outcome, `${name} should parse`).toEqual({ kind: "parsed" });
  if ("drift" in expectation) expect(outcome.kind, `${name}: drift fixed? remove the entry (${expectation.drift})`).toBe("rejected");
  if ("error" in expectation) expect(outcome.code, `${name}: ${expectation.why}: ${outcome.message ?? ""}`).toBe(expectation.error);
}

describe("mynotes serve contract (protocol 1)", () => {
  it("knows every backend method the app calls", async () => {
    const hello = await rpc.call("system.hello", { protocol: 1 });
    const server = new Set(hello.methods ?? []);
    const missing = (Object.keys(methods) as MethodName[]).filter((m) => !SHELL_METHODS.includes(m) && !PENDING_METHODS.includes(m) && !REPAIR_METHODS.includes(m) && !server.has(m));
    expect(missing).toEqual([]);
    for (const method of SHELL_METHODS) expect(server.has(method), `${method} belongs to the shell`).toBe(false);
    for (const method of PENDING_METHODS) expect(server.has(method), `${method} now exists: model its real shape`).toBe(false);
  });

  const skipped = new Set<MethodName>([...SHELL_METHODS, ...PENDING_METHODS, ...REPAIR_METHODS, ...JOB_METHODS, ...LESSON_METHODS, ...(Object.keys(NOT_CALLED) as MethodName[])]);
  const called = (Object.keys(methods) as MethodName[]).filter((m) => !skipped.has(m));
  it.each(called)("%s answers in the shape the app expects", async (method) => {
    check(method, await outcomeOf(method), EXPECTED[method]);
  }, 120_000);

  it("reads a lesson transcript as text, and never a file the app names", async () => {
    const { data } = await rpc.call("library.transcript", { lectureId: `${courseCode}-L01` });
    expect(data).toEqual({ path: join(fixture.root, "recordings", "Trascrizioni", `${courseCode}-L01.txt`), text: TRANSCRIPT_TEXT, truncated: false, encoding: "utf-8", size: Buffer.byteLength(TRANSCRIPT_TEXT) });
    const capped = await rpc.call("library.transcript", { lectureId: `${courseCode}-L01`, maxBytes: 12 });
    // 12 bytes: "[00:00:01" and the 3-byte dash, never half a character.
    expect(capped.data).toMatchObject({ text: Buffer.from(TRANSCRIPT_TEXT).subarray(0, 12).toString("utf8"), truncated: true });
    expect(capped.data.text).toBe("[00:00:01–");
    const call = rpc.call.bind(rpc) as (name: MethodName, params?: unknown) => Promise<unknown>;
    await expect(call("library.transcript", { lectureId: "../../../etc/passwd" })).rejects.toMatchObject({ code: RpcCode.InvalidParams });
    await expect(call("library.transcript", { recordingId: "../../../etc/passwd" })).rejects.toMatchObject({ code: -32009 });
    await expect(call("library.transcript", { lectureId: `${courseCode}-L09` })).rejects.toMatchObject({ code: -32009, message: expect.stringMatching(/^Questa lezione non ha ancora/) as string });
  });

  describe("job-lane methods end in the answer the app reads (runJob)", () => {

    it("capture.sync: job.finished carries {exitCode, data}", async () => {
      const answer = await runJob(rpc, "capture.sync", { ifDue: true });
      expect(answer.exitCode).toBe(0);
    }, 120_000);

    it("capture.connect: an http:// link is refused before any download, with the reason", async () => {
      const refused = await runJob(rpc, "capture.connect", {
        source: { url: "http://timetable.example.invalid/lessons.ics", label: "Lessons", timezone: "UTC", periodStart: "2030-01-01", periodEnd: "2030-06-30", importMode: "all_timed", mappings: [] },
      }).catch((error: unknown) => error);
      // Not a "done" for the app; the calendar step reads the code to say what is wrong.
      expect(refused).toMatchObject({ code: RpcCode.NotDone });
      expect(refusalOf(refused)).toMatchObject({ status: "FAILED", code: expect.stringMatching(/^INVALID_/) as string });
    }, 120_000);

    it("capture.connect: the older kind of calendar is refused without its rules, one read whole is not", async () => {
      // Nothing answers there: what is right in the request ends in a download that fails, on this computer.
      const connect = (importMode: "mapped" | "courses" | "all_timed") =>
        runJob(rpc, "capture.connect", { source: { url: "https://127.0.0.1:9/lessons.ics", timezone: "UTC", periodStart: "2030-01-01", periodEnd: "2030-06-30", importMode } }).catch(refusalOf);
      expect(await connect("mapped")).toMatchObject({ status: "FAILED", code: "INVALID_SOURCE" });
      for (const mode of ["courses", "all_timed"] as const) expect(await connect(mode)).toMatchObject({ status: "FAILED", code: expect.stringMatching(/^(NETWORK_ERROR|RECORDER_INCOMPATIBLE)$/) as string });
    }, 120_000);

    // These install or remove the real recorder service of the machine running the tests
    // (LaunchAgent on macOS, systemd user unit on Linux, Windows worker), so they only run
    // when explicitly asked for, on a disposable machine.
    const recorderService = process.env.MYNOTES_CONTRACT_RECORDER_SERVICE === "1";
    it.runIf(recorderService).each(["capture.enable", "capture.disable"] as const)("%s: job.finished carries {exitCode, data} or the command's error", async (method: JobMethod) => {
      const outcome = await runJob(rpc, method, undefined).then(
        (answer) => ({ answer }),
        (error: unknown) => ({ error }),
      );
      if ("answer" in outcome) expect(typeof outcome.answer.exitCode).toBe("number");
      else expect(outcome.error).toMatchObject({ code: RpcCode.CliError });
    }, 120_000);

    it("notes.publish: runs `mynotes publish` (no candidate yet: the CLI's own error)", async () => {
      await expect(runJob(rpc, "notes.publish", { lecture: `${courseCode}-L01` })).rejects.toMatchObject({
        code: RpcCode.CliError,
        data: { code: expect.stringMatching(/^[A-Z_]+$/) as string },
        message: expect.not.stringMatching(/mynotes build|Traceback/) as string,
      });
    }, 120_000);

    it("lesson.process: a transcript is imported without speech recognition", async () => {
      const path = join(fixture.root, "lesson two.txt");
      writeFileSync(path, "Lesson two, from a text file.\n");
      const lectureId = `${courseCode}-L02`;
      let started = "";
      const finished = await untilJobFinished(rpc, async () => {
        const ref = await rpc.call("lesson.process", { lectureId, transcript: path });
        started = ref.jobId;
        return ref;
      }, 120_000);
      const stages = (seen.get("job.progress") ?? []).filter((event) => (event as { jobId?: string }).jobId === started).map((event) => (event as { stage: string }).stage);
      expect(stages).toContain("PREPARING");
      expect(stages).not.toContain("TRANSCRIBING");
      // No agent in this workspace: the notes step stops before any provider call.
      expect(finished).toMatchObject({ state: "FAILED", error: { code: RpcCode.CliError } });
      expect(finished?.error).toMatchObject({ data: { code: "AGENT_NOT_CHOSEN" } });
      const { data } = await rpc.call("library.transcript", { lectureId });
      expect(data.text).toBe("Lesson two, from a text file.\n");
      // The library keeps a copy of its own; the student's file is where it was.
      expect(data.path).toMatch(/Trascrizioni/);
      expect(existsSync(path)).toBe(true);
    }, 120_000);

    it("lesson.process: another text for a lesson that has one is refused in words, and changes nothing", async () => {
      const path = join(fixture.root, "another text.txt");
      writeFileSync(path, "Something else entirely.\n");
      const lectureId = `${courseCode}-L02`;
      const ended = await untilJobFinished(rpc, () => rpc.call("lesson.process", { lectureId, transcript: path }), 120_000);
      if (!ended) throw new Error("it never ended");
      const outcome = notesOutcomeOf({ jobId: ended.jobId, kind: "lesson", startedAt: "", ...finishedFields(ended, new Date().toISOString()) });
      expect(outcome).toMatchObject({ kind: "occupied" });
      expect(outcome?.message).toMatch(/ha già una trascrizione/);
      expect((await rpc.call("library.transcript", { lectureId })).data.text).toBe("Lesson two, from a text file.\n");
    }, 120_000);

    it("lesson.process: regenerate reaches the notes step; resume with regenerate is refused", async () => {
      const lectureId = `${courseCode}-L02`;
      const finished = await untilJobFinished(rpc, () => rpc.call("lesson.process", { lectureId, regenerate: true }), 120_000);
      // The real CLI accepted --regenerate (no usage error) and stopped where notes need an agent.
      expect(finished).toMatchObject({ state: "FAILED", error: { code: RpcCode.CliError } });
      expect(finished?.error).toMatchObject({ data: { code: "AGENT_NOT_CHOSEN" } });
      const raw = await transport.request("lesson.process", { lectureId, resume: "batch-x", regenerate: true }).catch((error: unknown) => error);
      expect(raw).toMatchObject({ code: RpcCode.InvalidParams, message: "Give at most one of: resume, regenerate" });
    }, 120_000);
  });

  // The screens' own code (view-models, edit.ts, the library slice) on the server's real answers.
  describe("lessons and recordings", () => {
    let app: AppStore;
    let incoming = "";
    /** Lessons of this block only, so that the calls above cannot disturb them. */
    const FIRST = 21;
    const SECOND = 22;
    const lectureId = (number: number) => `${courseCode}-L${number}`;

    const lesson = async (number: number): Promise<LessonDetail & { registryId: string }> => {
      const { library, capture, config } = app.actions;
      await Promise.all([library.refresh(), capture.refresh(), config.refresh()]);
      const state = app.store.getState();
      const detail = deriveLesson(lectureId(number), { library: state.library.library, dashboard: state.capture.dashboard, queue: null, config: state.config.config, jobs: [], now: new Date() });
      if (!detail?.registryId) throw new Error(`${lectureId(number)} is not in the library`);
      return { ...detail, registryId: detail.registryId };
    };
    const row = (id: string) => app.store.getState().library.library?.lessons?.find((item) => item.id === id);

    beforeAll(async () => {
      app = createAppStore(rpc, initialAppState());
      incoming = join(fixture.root, "incoming");
      mkdirSync(incoming);
      for (const number of [FIRST, SECOND]) {
        await rpc.call("capture.addLesson", {
          lesson: { courseCode, lessonNumber: number, title: `Seminar ${number}`, startsAt: `2030-04-${number}T09:00:00+02:00`, endsAt: `2030-04-${number}T10:30:00+02:00`, timezone: "Europe/Rome" },
        });
      }
    });

    it("library.list: lessons carry a registry id and a start with its offset, and every date can be shown", async () => {
      const { registryId, startsAt, endsAt, id } = await lesson(FIRST);
      expect(registryId).toMatch(/^lesson-[0-9a-f]{32}$/);
      expect(id).toBe(lectureId(FIRST));
      expect(row(registryId)?.date).toMatch(/^2030-04-21T07:00:00(Z|\+00:00)$/);
      expect([startsAt?.toISOString(), endsAt?.toISOString()]).toEqual(["2030-04-21T07:00:00.000Z", "2030-04-21T08:30:00.000Z"]);

      const { library } = app.store.getState().library;
      const format = createFormatters("it-IT");
      const { items } = deriveLibrary(library, [], { q: "", course: null, unassigned: false, hidden: false }, { dashboard: app.store.getState().capture.dashboard, now: new Date() });
      expect(items.length).toBeGreaterThan(2);
      // The lessons of 2030 have no audio yet: after the recordings, and never "Missed".
      const coming = items.findIndex((item) => item.upcoming !== null);
      expect(items.slice(coming).map((item) => item.upcoming)).toEqual(items.slice(coming).map(() => "SCHEDULED"));
      expect(items.slice(0, coming).every((item) => item.recordings.length + item.transcripts.length > 0)).toBe(true);
      expect((await lesson(FIRST)).chips.recording?.status).toBe("SCHEDULED");
      for (const item of items) {
        expect(item.date, item.id).toBeInstanceOf(Date);
        if (item.date) expect(format.dayLong(item.date)).not.toBe("");
      }
    });

    it("library.importAudio: copies a real path into the lesson and refuses a bare file name", async () => {
      const target = await lesson(FIRST);
      const path = writeRecording(join(incoming, "seminar.wav"), 2);
      await expect(rpc.call("library.importAudio", { items: [{ path: "seminar.wav", target: target.registryId }] })).rejects.toMatchObject({ code: RpcCode.CliError });

      expect(await app.actions.library.linkRecording(path, target)).toEqual({ ok: true, value: { kind: "linked" } });
      const linked = await lesson(FIRST);
      expect(linked.recordings).toHaveLength(1);
      expect(linked.recordings[0]?.origin).toBe("Importato");
      expect(existsSync(path)).toBe(true);
      expect(await app.actions.library.linkRecording(path, target)).toEqual({ ok: true, value: { kind: "already" } });
    });

    it("library.importAudio: leaves audio another lesson uses where it is until it is moved", async () => {
      const [from, to] = [await lesson(FIRST), await lesson(SECOND)];
      const recordingId = from.recordings[0]?.id ?? "";
      const result = await app.actions.library.linkRecording(join(incoming, "seminar.wav"), to);
      expect(result).toMatchObject({ ok: true, value: { kind: "elsewhere", recordingId, lesson: { id: from.registryId } } });
      expect((await lesson(SECOND)).recordings).toHaveLength(0);
      expect(await app.actions.library.moveRecording(recordingId, to.registryId)).toMatchObject({ ok: true });
      expect((await lesson(SECOND)).recordings.map((recording) => recording.id)).toEqual([recordingId]);
      expect((await lesson(FIRST)).recordings).toHaveLength(0);
    });

    it("library.importAudio: the import plan proposes the lesson of the recording's day", async () => {
      const { registryId, startsAt } = await lesson(FIRST);
      const file = { path: join(incoming, "x.wav"), name: "x.wav", size: 1, duration: 60, recorded_at: startsAt?.toISOString() ?? null, duplicate: false };
      const { library } = app.store.getState().library;
      expect(planImport([file], library)[0]?.target).toEqual({ kind: "lesson", lessonId: registryId });
    });

    it("library.editLesson: a preview changes nothing, then its token saves title and day", async () => {
      const before = await lesson(SECOND);
      expect(before.title).toBe("Seminar 22");
      const patch = editPatch(before, { ...draftOf(before), title: "Seminar, moved", day: "2030-04-25" });
      const preview = await previewEdit(rpc, { id: before.registryId, patch, swap: false });
      if (preview.kind !== "ready") throw new Error("unexpected conflict");
      expect((await lesson(SECOND)).title).toBe("Seminar 22");

      await saveEdit(rpc, { id: before.registryId, patch, swap: false }, preview.token, []);
      const after = await lesson(SECOND);
      expect(after.registryId).toBe(before.registryId);
      expect(after.title).toBe("Seminar, moved");
      expect(localDay(after.startsAt)).toBe("2030-04-25");
      expect((after.endsAt?.getTime() ?? 0) - (after.startsAt?.getTime() ?? 0)).toBe(90 * 60_000);
      expect(backendDate(row(before.registryId)?.date)).toEqual(after.startsAt);
      // The library changed since the preview: its token is spent.
      await expect(saveEdit(rpc, { id: before.registryId, patch, swap: false }, preview.token, [])).rejects.toMatchObject({ code: RpcCode.CliError });
    });

    it("library.editLesson: refuses fields outside the patch, a day without offset, and a taken number", async () => {
      const { registryId } = await lesson(FIRST);
      const edit = (request: Record<string, unknown>) => transport.request("library.editLesson", { edit: { action: "update", id: registryId, preview: true, ...request } });
      await expect(edit({ patch: { date: "2030-04-26" } })).rejects.toMatchObject({ code: RpcCode.CliError });
      await expect(edit({ patch: { titolo: "x" } })).rejects.toMatchObject({ code: RpcCode.CliError });
      // What the app used to send: accepted without a word, and nothing in the preview changes.
      const flat = (await edit({ title: "Ignored" })) as { data: { before: { title: string }; after: { title: string } } };
      expect(flat.data.after.title).toBe(flat.data.before.title);
      expect(await previewEdit(rpc, { id: registryId, patch: { number: SECOND }, swap: false })).toMatchObject({ kind: "conflict", other: { number: SECOND } });
    });

    it("library.editLesson: hide removes the lesson from its course, restore brings it back", async () => {
      const { registryId } = await lesson(FIRST);
      const listed = async () => {
        await app.actions.library.refresh();
        return courseLessons(courseCode, { library: app.store.getState().library.library, dashboard: null, queue: null, config: null, backups: [], jobs: [], now: new Date() }).some((item) => item.id === registryId);
      };
      expect(await listed()).toBe(true);
      await rpc.call("library.editLesson", { edit: { action: "hide", id: registryId } });
      expect(await listed()).toBe(false);
      expect(row(registryId)?.hidden).toBe(true);
      expect((await lesson(FIRST)).state).toBe("removed");
      // The recorder will skip it; the calendar row says so.
      expect(app.store.getState().capture.dashboard?.events.find((event) => event.lessonNumber === FIRST)?.eligibility).toBe("CANCELLED");
      expect(await app.actions.library.restoreLesson(registryId)).toEqual({ ok: true, value: { kind: "restored" } });
      expect(await listed()).toBe(true);
    });

    it("library.editLesson: a removed lesson refuses edits, and its restore waits for a taken number", async () => {
      const removed = (await lesson(FIRST)).registryId;
      const holder = (await lesson(SECOND)).registryId;
      const renumber = async (number: number) => {
        const preview = await previewEdit(rpc, { id: holder, patch: { number }, swap: false });
        if (preview.kind !== "ready") throw new Error("unexpected conflict");
        await saveEdit(rpc, { id: holder, patch: { number }, swap: false }, preview.token, []);
      };
      await rpc.call("library.editLesson", { edit: { action: "hide", id: removed } });
      await expect(previewEdit(rpc, { id: removed, patch: { title: "Too late" }, swap: false })).rejects.toMatchObject({ code: RpcCode.CliError });

      await renumber(FIRST);
      expect(await app.actions.library.restoreLesson(removed)).toMatchObject({ ok: true, value: { kind: "taken", lesson: { id: holder, number: FIRST } } });
      expect(row(removed)?.hidden).toBe(true);
      // What the message asks for: remove the other one, then restore.
      await rpc.call("library.editLesson", { edit: { action: "hide", id: holder } });
      expect(await app.actions.library.restoreLesson(removed)).toEqual({ ok: true, value: { kind: "restored" } });
      expect(row(removed)?.hidden).toBe(false);
    });
  });

  // What the app must not take for "done", and what it must offer next.
  describe("answers that are not the whole story", () => {
    let app: AppStore;
    const incoming = (name: string) => join(fixture.root, "incoming", name);
    const rowWith = async (recording: string) => {
      await app.actions.library.refresh();
      return app.store.getState().library.library?.lessons?.find((lesson) => lesson.recording_ids.includes(recording));
    };
    let unsorted = "";

    beforeAll(async () => {
      app = createAppStore(rpc, initialAppState());
      mkdirSync(incoming(""), { recursive: true });
      const { data } = await rpc.call("library.importAudio", { items: [{ path: writeRecording(incoming("unsorted.wav"), 3) }] });
      unsorted = data.imported?.[0]?.recording_id ?? "";
    });

    it("library.importAudio: a recording can come in without a course", async () => {
      expect(await rowWith(unsorted)).toMatchObject({ course: null, number: null });
    });

    it("capture.assign: several recordings and a text join the course together, and nothing is queued", async () => {
      const { data } = await rpc.call("library.importAudio", { items: [{ path: writeRecording(incoming("Lezione 72.wav"), 17) }, { path: writeRecording(incoming("Synthetic Systems 70.wav"), 18) }] });
      const [second, third] = (data.imported ?? []).map((item) => item.recording_id);
      writeFileSync(incoming("loose.md"), "Un testo senza corso.");
      await app.actions.library.importTranscript({ path: incoming("loose.md") });
      const pending = await app.actions.library.pendingAssignments();
      expect(pending?.items.find((item) => item.recordingID === third)?.candidateCourses[0]).toMatchObject({ courseCode });
      const files = looseFiles(buildItems(app.store.getState().library.library, [], { dashboard: null, now: new Date() }));
      const text = files.find((file) => file.kind === "transcript");
      expect(files.map((file) => file.fileId)).toEqual(expect.arrayContaining([unsorted, second, third]));
      const said = await app.actions.library.readNames(namesOf(files));
      const systems = { code: courseCode, name: "Synthetic Systems" };
      expect(suggestedCourse(files.find((file) => file.fileId === third) ?? files[0]!, [systems], null, null, said)).toBe(courseCode);
      expect(proposeNumbers(files.filter((file) => file.fileId === second), systems, null, said).numbers.values().next().value).toBe("72");
      const names = ["scorte 11.m4a", "2026-10-12.m4a", "Registrazione 3 (2).m4a", "14.30.m4a"];
      expect([...(await app.actions.library.readNames(names)).values()].map((read) => read.lesson)).toEqual([11, null, null, null]);

      const queued = (await rpc.call("queue.status")).data.jobs.length;
      const rows = [{ recordingID: unsorted, courseCode, lessonNumber: 31 }, { recordingID: second, courseCode, lessonNumber: null }, { recordingID: third, courseCode, lessonNumber: 70 }, { transcriptID: text?.fileId, courseCode, lessonNumber: 71 }];
      expect(await app.actions.library.assign(rows)).toEqual({ ok: true, value: { kind: "assigned" } });
      expect(await rowWith(unsorted)).toMatchObject({ course: courseCode, number: 31 });
      // Without a number, whatever its name says.
      expect(await rowWith(second ?? "")).toMatchObject({ course: courseCode, number: null });
      expect((await rpc.call("queue.status")).data.jobs).toHaveLength(queued);
    });

    it("capture.assign: one number that is taken, and none of them changes", async () => {
      const { data } = await rpc.call("library.importAudio", { items: [{ path: writeRecording(incoming("fifth.wav"), 19) }, { path: writeRecording(incoming("sixth.wav"), 20) }] });
      const [fifth = "", sixth = ""] = (data.imported ?? []).map((item) => item.recording_id);
      const rows = [{ recordingID: fifth, courseCode, lessonNumber: 73 }, { recordingID: sixth, courseCode, lessonNumber: 31 }];
      expect(await app.actions.library.assign(rows)).toEqual({ ok: true, value: { kind: "taken", number: 31 } });
      expect(await rowWith(fifth)).toMatchObject({ course: null });
    });

    it("library.download: ends OK, and the audio is here", async () => {
      expect(await app.actions.library.downloadAudio(unsorted)).toMatchObject({ ok: true });
      expect(app.store.getState().library.library?.recordings.find((recording) => recording.id === unsorted)?.audio_available).toBe(true);
      expect(await app.actions.library.downloadAudio("0".repeat(32))).toMatchObject({ ok: false });
    }, 60_000);

    it("library.relink: a moved recording is missing until the app says where it is", async () => {
      const recordingOf = () => app.store.getState().library.library?.recordings.find((recording) => recording.id === unsorted);
      await app.actions.library.refresh();
      const before = recordingOf()?.path ?? "";
      const away = incoming("moved.wav");
      renameSync(before, away);
      expect(await rowWith(unsorted)).toMatchObject({ audio_missing: true });
      expect(recordingOf()).toBeUndefined();
      const outside = await app.actions.library.relinkAudio(unsorted, away);
      expect(outside.ok ? null : refusalCode(outside.cause)).toBe("OUTSIDE_COLLECTION");
      // A copy, not a move: the engine recognizes a renamed file by itself.
      const back = join(dirname(before), "found again.wav");
      copyFileSync(away, back);
      expect(await app.actions.library.relinkAudio(unsorted, back)).toMatchObject({ ok: true });
      expect(await rowWith(unsorted)).toMatchObject({ audio_missing: false });
      expect(recordingOf()).toMatchObject({ audio_available: true });
      expect(basename(recordingOf()?.path ?? "")).toBe("found again.wav");
    }, 60_000);

    it("library.editLesson: a lesson marked as cancelled says so, and can be taken back", async () => {
      const id = (await rowWith(unsorted))?.id ?? "";
      expect(await app.actions.library.markLesson(id, "cancelled", true)).toMatchObject({ ok: true });
      expect(await rowWith(unsorted)).toMatchObject({ cancelled: true, hidden: false });
      expect(app.store.getState().library.library?.recordings.find((recording) => recording.id === unsorted)).toMatchObject({ can_transcribe: false });
      expect(await app.actions.library.markLesson(id, "cancelled", false)).toMatchObject({ ok: true });
      expect((await rowWith(unsorted))?.cancelled).toBe(false);
      // It has its audio: it was recorded, whatever the student says.
      const recorded = await app.actions.library.markLesson(id, "notRecorded", true);
      expect(recorded.ok ? null : refusalCode(recorded.cause)).toBe("REFUSED");
    }, 60_000);

    it("library.editLesson: the texts of a lesson are chosen, joined in order and moved", async () => {
      const write = (name: string, words: string) => {
        writeFileSync(incoming(name), `${words} `.repeat(40));
        return incoming(name);
      };
      const lesson = (number: number) => app.store.getState().library.library?.lessons?.find((row) => row.course === courseCode && row.number === number && !row.hidden);
      const named = (id: string | undefined) => app.store.getState().library.library?.transcripts?.find((row) => row.id === id);
      const add = async (path: string, number: number, replace = false) => expect(await app.actions.library.importTranscript({ path, course: courseCode, lesson: number, ...(replace ? { replace: true } : {}) })).toMatchObject({ ok: true, value: { kind: "added" } });
      await add(write("second half.txt", "la varianza del campione si riduce"), 33);
      await add(write("first half.txt", "la media della popolazione è fissa"), 33, true);
      await add(write("other lesson.txt", "gli intervalli di confidenza"), 34);
      const [row, other] = [lesson(33), lesson(34)];
      if (!row || !other) throw new Error("the lessons are not in the library");
      const id = (name: string) => row.transcript_ids.find((candidate) => named(candidate)?.title === name) ?? "";
      const [first, second] = [id("first half"), id("second half")];
      expect(row.preferred_transcript).toBe(first);

      expect(await app.actions.library.preferTranscript(row.id, second)).toMatchObject({ ok: true });
      expect(lesson(33)?.preferred_transcript).toBe(second);

      expect(await app.actions.library.joinTranscripts(row.id, [first, second])).toEqual({ ok: true, value: ["first half", "second half"] });
      const joined = lesson(33)?.preferred_transcript ?? "";
      expect([first, second]).not.toContain(joined);
      expect(named(joined)?.parts_titles).toEqual(["first half", "second half"]);
      expect(lesson(33)?.revision_required).toBe(false);
      const words = readFileSync(named(joined)?.path ?? "", "utf8");
      expect(words.indexOf("media")).toBeGreaterThan(-1);
      expect(words.indexOf("media")).toBeLessThan(words.indexOf("varianza"));

      expect(await app.actions.library.moveTranscript(row.id, second, other.id)).toMatchObject({ ok: true });
      expect(lesson(34)?.transcript_ids).toContain(second);
      expect(lesson(33)?.transcript_ids).not.toContain(second);
      // Two texts and no choice: the notes wait for the student.
      expect(lesson(34)?.revision_required).toBe(true);
    }, 60_000);

    it("library.excludeAudio, restoreAudio and move-audio: the recordings of a lesson change hands", async () => {
      const recordingOf = (id: string) => app.store.getState().library.library?.recordings.find((recording) => recording.id === id);
      const { data } = await rpc.call("library.importAudio", { items: [{ path: writeRecording(incoming("part two.wav"), 6), course: courseCode, lesson: 31 }] });
      const second = data.imported?.[0]?.recording_id ?? "";
      const row = await rowWith(unsorted);
      if (!row) throw new Error("the lesson is not in the library");
      expect(row.recording_ids).toEqual(expect.arrayContaining([unsorted, second]));
      // Two recordings and no choice: neither is the one in use, and both can be transcribed.
      expect([recordingOf(unsorted)?.source_selected, recordingOf(second)?.source_selected]).toEqual([false, false]);
      expect(recordingOf(second)?.source_excluded).toBe(false);

      expect(await app.actions.library.leaveOut(second, true)).toMatchObject({ ok: true });
      expect(recordingOf(second)?.source_excluded).toBe(true);
      // The only one left is the choice.
      expect([recordingOf(second)?.source_excluded, recordingOf(unsorted)?.source_selected]).toEqual([true, true]);
      expect(await app.actions.library.leaveOut(second, false)).toMatchObject({ ok: true });
      expect([recordingOf(second)?.source_excluded, recordingOf(unsorted)?.source_selected]).toEqual([false, false]);

      const seen = await app.actions.library.previewMove(second, null);
      if (!seen.ok) throw new Error(seen.error);
      expect(seen.value).toMatchObject({ target: null, transcripts: [] });
      expect((await rowWith(second))?.id).toBe(row.id);
      expect(await app.actions.library.moveAudio(seen.value)).toMatchObject({ ok: true });
      expect(await rowWith(second)).toMatchObject({ course: null, number: null, title: "part two" });
      const stale = await app.actions.library.moveAudio({ ...seen.value, target: row.id });
      expect(stale.ok ? null : refusalCode(stale.cause)).toBe("REFUSED");
    }, 60_000);

    it("library.inspectAudio: one bad file fails the call, and the app finds which and why", async () => {
      const good = writeRecording(incoming("good.wav"), 4);
      const broken = incoming("broken.wav");
      writeFileSync(broken, "not audio");
      const settled = new Date(Date.now() - 3_600_000);
      utimesSync(broken, settled, settled);
      const fresh = incoming("fresh.wav");
      writeFileSync(fresh, silentWav(5));
      const folder = incoming("folder.wav");
      mkdirSync(folder);
      const shortcut = incoming("shortcut.wav");
      symlinkSync(good, shortcut);
      const text = incoming("text.txt");
      writeFileSync(text, "x");

      const result = await app.actions.library.inspectAudio([broken, good, fresh, incoming("gone.wav"), folder, shortcut, text]);
      if (!result.ok) throw new Error("the engine did not answer");
      // Saved a moment ago: an older engine sends it back, a newer one waits for it.
      const waited = !result.value.refused.some(({ path }) => path === fresh);
      expect(result.value.files.map((file) => file.path)).toEqual(waited ? [good, fresh] : [good]);
      expect(result.value.refused.map(({ path, reason }) => [path, audioRefusal(reason)])).toEqual([
        [broken, "damaged"],
        ...(waited ? [] : [[fresh, "settling"]]),
        [incoming("gone.wav"), "missing"],
        [folder, "folder"],
        [shortcut, "link"],
        [text, "format"],
      ]);
    }, 60_000);

    it("library.editLesson: a lesson added by hand can be deleted, and leaves the calendar", async () => {
      const at = (hour: string) => `2030-04-02T${hour}:00:00Z`;
      const add = () => app.actions.capture.addLesson({ courseCode, lessonNumber: 40, title: "Added by mistake", startsAt: at("09"), endsAt: at("10"), timezone: "UTC" });
      expect(await add()).toMatchObject({ ok: true });
      const read = async () => {
        await Promise.all([app.actions.library.refresh(), app.actions.capture.refresh()]);
        const { library, capture } = app.store.getState();
        return { row: library.library?.lessons?.find((item) => item.course === courseCode && item.number === 40), dashboard: capture.dashboard, shown: calendarLessons({ dashboard: capture.dashboard, library: library.library, now: new Date() }).filter((item) => item.lessonNumber === 40).length };
      };
      const added = await read();
      if (!added.row) throw new Error("the lesson is not in the library");
      expect([canDelete(added.row, added.dashboard), added.shown]).toEqual([true, 1]);
      expect(await app.actions.library.removeLesson(added.row.id, true)).toEqual({ ok: true, value: "removed" });
      expect(await read()).toMatchObject({ row: { hidden: true }, shown: 0 });
      expect(await app.actions.library.restoreLesson(added.row.id)).toEqual({ ok: true, value: { kind: "restored" } });
      expect(await read()).toMatchObject({ row: { hidden: false }, shown: 1 });
    }, 60_000);

    it("library.importTranscript: a second text for a lesson waits for the student, and an empty file is refused in words", async () => {
      const [first, second, empty] = [incoming("Lezione 31.md"), incoming("altra.srt"), incoming("vuoto.txt")];
      writeFileSync(first, "# Scorte\n\nLa scorta di sicurezza copre la domanda incerta.");
      writeFileSync(second, "1\n00:00:01,000 --> 00:00:04,000\nUn testo diverso.\n");
      writeFileSync(empty, "");
      const add = (path: string, change: object = {}) => app.actions.library.importTranscript({ path, course: courseCode, lesson: 31, ...change });
      const texts = () => app.store.getState().library.library?.lessons?.find((row) => row.course === courseCode && row.number === 31 && !row.hidden)?.transcript_ids.length;

      expect(await add(first)).toEqual({ ok: true, value: { kind: "added" } });
      expect(texts()).toBe(1);
      expect(await add(first)).toEqual({ ok: true, value: { kind: "already" } });
      expect(await add(second)).toEqual({ ok: true, value: { kind: "taken", written: false, hasText: true, message: expect.stringMatching(/^La lezione 31 ha già una trascrizione, «Lezione 31»\. Non ho aggiunto nulla/) as string } });
      expect(await add(empty)).toMatchObject({ ok: true, value: { kind: "refused" } });
      expect(texts()).toBe(1);
      expect(await add(second, { join: true })).toEqual({ ok: true, value: { kind: "joined", parts: ["Lezione 31", "altra"] } });
      // The two parts stay, beside the text made of both.
      expect(texts()).toBe(3);
      expect(existsSync(first) && existsSync(second)).toBe(true);
    });

    it("course.link: links nothing until the notebook is chosen, then links that one", async () => {
      const path = join(fixture.root, "course folder");
      mkdirSync(path);
      const [first, second] = [join(path, "Appunti Sistemi.docx"), join(path, "Quaderno.docx")];
      plant(fixture, "notebook", first, second);
      const linked = async () => courseRecord((await rpc.call("config.get")).data, courseCode)?.files;
      const before = await linked();

      const refusal = refusalOf(await rpc.call("course.link", { code: courseCode, path }).catch((error: unknown) => error));
      expect(refusal).toMatchObject({ status: "NEEDS_SELECTION", saved: false, ambiguities: { notes_file: [first, second] } });
      expect(await linked()).toEqual(before);

      const { data } = await rpc.call("course.link", { code: courseCode, path, ...selectionParams({ notes_file: second }) });
      expect(data).toMatchObject({ status: "LINKED", saved: true });
      expect(await linked()).toMatchObject({ personal_notes: second });
    });
  });

  describe("a workspace of its own, at first without a library folder", () => {
    let bare: Fixture;
    let server: StdioTransport;
    let app: AppStore;
    let code = "";
    let recording = "";

    beforeAll(async () => {
      bare = buildEnvironment(serveCheckout());
      server = startServer(bare);
      const client = createRpcClient(server);
      app = createAppStore(client, initialAppState());
      await client.call("system.hello", { protocol: 1 });
      const { data } = await client.call("course.add", { name: "Bare Systems", deferContext: true });
      code = (data.course as { code?: string } | undefined)?.code ?? "";
      const imported = await client.call("library.importAudio", { items: [{ path: writeRecording(join(bare.root, "five.wav"), 2), course: code, lesson: 5 }] });
      recording = imported.data.imported?.[0]?.recording_id ?? "";
      const stored = (await client.call("library.list")).data.recordings.find((item) => item.id === recording);
      plant(bare, "transcript", bare.workspace, recording, stored?.path ?? "");
      await client.call("library.finish", { recordingId: recording }); // The engine checks and keeps the transcript, as it does after a real one.
      plant(bare, "provider", bare.workspace);
    }, 240_000);
    afterAll(async () => {
      expect(await server?.shutdown(), server?.stderr()).toBe(0);
      if (bare) rmSync(bare.root, { recursive: true, force: true });
    });

    const lesson = async (pageId: string): Promise<LessonDetail> => {
      await Promise.all([app.actions.library.refresh(), app.actions.config.refresh()]);
      const { library, config } = app.store.getState();
      const detail = deriveLesson(pageId, { library: library.library, config: config.config, dashboard: null, queue: null, jobs: [], now: new Date() });
      if (!detail) throw new Error(`no lesson ${pageId}`);
      return detail;
    };
    const tableRow = (id: string | null) => courseLessons(code, { library: app.store.getState().library.library, dashboard: null, queue: null, config: null, backups: [], jobs: [], now: new Date() }).find((row) => row.id === id);

    it("shows a transcribed lesson as transcribed, though no folder was chosen", async () => {
      const detail = await lesson(`${code}-L05`);
      const { library } = app.store.getState().library;
      expect(library).toMatchObject({ folder_configured: false, transcripts: [{ lecture_id: `${code}-L05` }] });
      expect(library?.lessons?.[0]?.transcript_ids).toHaveLength(1);
      expect(detail).toMatchObject({ state: "ready", notesBlock: null, transcriptSource: { lectureId: `${code}-L05` }, chips: { transcript: { status: "COMPLETED" } } });
      expect(tableRow(detail.registryId)?.notesNeed).toBeNull();
      if (!detail.transcriptSource) throw new Error("nothing to read");
      expect((await app.rpc.call("library.transcript", detail.transcriptSource)).data.text).toMatch(/Hello there\./);
    });

    it("course.add: another course has the languages asked for, and leaves the first as it was", async () => {
      const read = async () => (await app.rpc.call("config.get")).data;
      const before = await read();
      const { data } = await app.rpc.call("course.add", { name: "Second Systems", notesLanguage: "en", settings: { languages: { lesson: "it", notes: "en" } } });
      const after = await read();
      expect(after.courseRevisions?.[code]).toBe(before.courseRevisions?.[code]);
      expect(after.courses).toHaveLength((before.courses ?? []).length + 1);
      expect(after.courses?.find((course) => course.code === data.code)).toMatchObject({ name: "Second Systems", languages: { lesson: "it", notes: "en" }, transcription: { language: "it" } });
    });

    it("course.add: a name that is already there is answered with its course, and nothing is written", async () => {
      const read = async () => (await app.rpc.call("config.get")).data;
      const before = await read();
      const { data } = await app.rpc.call("course.add", { name: "  second SYSTEMS ", notesLanguage: "it", settings: { languages: { lesson: "fr", notes: "it" } } });
      expect(data).toMatchObject({ status: "EXISTS", name: "Second Systems", message: expect.stringMatching(/^Hai già il corso «Second Systems»/) as string });
      expect((await read()).courseRevisions).toEqual(before.courseRevisions);
    });

    it("course.restoreWord: without a copy to put back it says so in words, and makes no Word", async () => {
      const answer = await app.actions.jobs.bringBackWord(code);
      expect(answer).toMatchObject({ ok: false, error: expect.stringMatching(/\.$/) as string });
      expect(answer.ok ? "" : answer.error).not.toMatch(/Traceback|Error|Errno/);
    }, 60_000);

    it("notes.plan: names what keeps a lesson from being written, and what would be read for the others", async () => {
      const { data } = await app.rpc.call("notes.plan", { course: code, lessons: "5,17", quality: "standard" });
      const rows = data.lessons_needing_preparation?.map((row) => [row.lecture_id, row.code, Array.isArray(row.materials)]);
      expect(rows).toContainEqual([`${code}-L05`, "NOT_READ_YET", true]);
      expect(rows?.find(([id]) => id === `${code}-L17`)?.[1]).toBe("MISSING_TRANSCRIPT");
      expect(planBlocks(data, app.store.getState().library.library, [`${code}-L05`, `${code}-L17`]).map((block) => block.lectureId)).toEqual([`${code}-L17`]);
    }, 60_000);

    it("notes.plan: before the first notes it says that no files were found, and that stops nothing", async () => {
      const { data } = await app.rpc.call("notes.plan", { course: code, lessons: "5", quality: "standard" });
      expect(data).toMatchObject({ status: "NEEDS_PREPARATION" });
      expect(gatheredFiles(data, app.store.getState().library.library, `${code}-L05`) ?? []).toEqual([]);
    }, 60_000);

    let seminar = "";
    const renumber = async (id: string, number: number) => {
      const preview = await previewEdit(app.rpc, { id, patch: { number }, swap: false });
      if (preview.kind !== "ready") throw new Error("unexpected conflict");
      await saveEdit(app.rpc, { id, patch: { number }, swap: false }, preview.token, []);
    };

    it("library.editLesson: a TXT without a number can be read here once it has one", async () => {
      await server.request("library.folder", { path: join(bare.root, "recordings") });
      const texts = join(bare.root, "recordings", "Trascrizioni", code);
      mkdirSync(texts, { recursive: true });
      writeFileSync(join(texts, "Seminar.txt"), "Sampling is the first topic today.\n");
      await app.actions.library.refresh();
      seminar = app.store.getState().library.library?.lessons?.find((row) => row.title === "Seminar")?.id ?? "";
      const id = seminar;
      // Nothing can name its text to `library.transcript` yet: the page opens the file instead.
      expect(await lesson(id)).toMatchObject({ registryId: id, number: null, courseCode: code, state: "ready", transcriptSource: null, notesBlock: null });
      expect(tableRow(id)?.notesNeed).toBe("number");

      await renumber(id, 6);
      const { transcriptSource } = await lesson(`${code}-L06`);
      expect(transcriptSource).toEqual({ lectureId: `${code}-L06` });
      if (!transcriptSource) throw new Error("nothing to read");
      expect((await app.rpc.call("library.transcript", transcriptSource)).data.text).toMatch(/^Sampling/);
    }, 60_000);

    it("library.editLesson: after a new number, notes wait until the files are confirmed", async () => {
      const id = seminar;
      const first = await lesson(`${code}-L06`);
      expect(await app.actions.library.confirmSources(id, { transcript: first.transcriptId ?? "" })).toMatchObject({ ok: true });
      await renumber(id, 8);
      const blocked = await lesson(`${code}-L08`);
      expect(blocked).toMatchObject({ registryId: id });
      // Since 6dd65e7 only a lesson that has notes waits: the others just change their number.
      if (!blocked.notesBlock) return;
      expect(blocked).toMatchObject({ notesBlock: { kind: "confirm", from: 6, transcripts: [{ id: blocked.transcriptId }] } });
      expect(tableRow(id)?.notesNeed).toBe("confirm");
      const plan = () => app.rpc.call("notes.plan", { course: code, lessons: "8", quality: "standard" });
      await expect(plan()).rejects.toMatchObject({ code: RpcCode.CliError });

      expect(await app.actions.library.confirmSources(id, { transcript: blocked.transcriptId ?? "" })).toMatchObject({ ok: true });
      expect((await lesson(`${code}-L08`)).notesBlock).toBeNull();
      expect(tableRow(id)?.notesNeed).toBeNull();
      await expect(plan()).resolves.toMatchObject({ exitCode: 0 });
    }, 60_000);

    it("library.list: notes this app did not write are seen, and opened where the engine finds them", async () => {
      const word = plant(bare, "published", bare.workspace, code, `${code}-L05`);
      const gone = await lesson(`${code}-L05`);
      const said = app.store.getState().library.library?.lessons?.find((item) => item.id === gone.registryId);
      if (said?.in_course_word === undefined) {
        // An engine from before these fields: the app goes by its own jobs, and claims nothing.
        expect(gone.notes.inWord).toBe(false);
        return;
      }
      expect(gone.notes).toMatchObject({ inWord: true, updatedAt: null, word: { path: null, missing: true }, chip: { status: "COURSE_WORD_MISSING" } });
      plant(bare, "notebook", word);
      expect((await lesson(`${code}-L05`)).notes).toMatchObject({ inWord: true, word: { path: word, missing: false }, chip: { status: "COMPLETED" } });
      expect((await lesson(`${code}-L08`)).notes.inWord).toBe(false);
    }, 60_000);

    it("library.list: a lesson known only from its notes is listed with them, and misses nothing", async () => {
      plant(bare, "published", bare.workspace, code, `${code}-L05`, `${code}-L09`);
      await app.actions.library.refresh();
      const row = app.store.getState().library.library?.lessons?.find((item) => item.number === 9);
      if (!row) return; // An engine from before 2f72088 does not list it.
      expect(await lesson(`${code}-L09`)).toMatchObject({ registryId: row.id, state: "onlyNotes", chips: { recording: null, transcript: null, notes: { status: "COMPLETED" } } });
      expect(tableRow(row.id)?.notesNeed).toBe("none");
      const removed = async (hidden: boolean) => {
        await app.actions.library.refresh();
        const { library } = app.store.getState().library;
        return deriveLibrary(library, [], { q: "", course: null, unassigned: false, hidden }, { dashboard: null, now: new Date() }).items.some((item) => item.lessonId === row.id && item.onlyNotes);
      };
      expect(await removed(false)).toBe(true);
      // Removed and brought back, like any other.
      await app.rpc.call("library.editLesson", { edit: { action: "hide", id: row.id } });
      expect(await removed(true)).toBe(true);
      expect(await app.actions.library.restoreLesson(row.id)).toMatchObject({ ok: true, value: { kind: "restored" } });
      expect(await removed(false)).toBe(true);
      // Its recording can still join it.
      const audio = writeRecording(join(bare.root, "nine.wav"), 4);
      expect(await app.actions.library.linkRecording(audio, { registryId: row.id, courseCode: code, number: 9 })).toMatchObject({ ok: true, value: { kind: "linked" } });
      expect(await lesson(`${code}-L09`)).toMatchObject({ state: "notTranscribed", notes: { inWord: true } });
    }, 60_000);
  });

  describe("settings or a work folder MyNotes cannot use", () => {
    let own: Fixture;
    let server: StdioTransport;
    let app: AppStore;
    let repairs = false;
    const trouble = () => app.store.getState().workspace.trouble;
    const courses = () => (app.store.getState().config.config?.courses ?? []).map(({ code }) => code);

    beforeAll(async () => {
      own = buildEnvironment(serveCheckout());
      server = startServer(own);
      app = createAppStore(createRpcClient(server), initialAppState());
      const { methods: known } = await app.rpc.call("system.hello", { protocol: 1 });
      repairs = (known ?? []).includes("config.restore");
      await app.rpc.call("course.add", { name: "Logistics" });
      await app.actions.config.refresh();
    }, 120_000);
    afterAll(async () => {
      expect(await server?.shutdown(), server?.stderr()).toBe(0);
      rmSync(own.root, { recursive: true, force: true });
    });

    it("spoiled settings: every read says the same, and the last copy brings the courses back", async () => {
      if (!repairs) return;
      const before = courses();
      expect(before).toHaveLength(1);
      writeFileSync(join(own.workspace, "config", "settings.json"), '{"courses": [');
      await app.actions.library.refresh();
      expect(trouble()).toMatchObject({ code: "SETTINGS_DAMAGED" });
      expect(trouble()?.message).toMatch(/Ne ho una copia del/);
      expect(await app.actions.workspace.check()).toBe(false);
      const watched = await app.rpc.call("watch.subscribe", { topics: ["config"] });
      expect(refusalCode(watched.snapshots.config?.error)).toBe("SETTINGS_DAMAGED");

      expect(await app.actions.workspace.restoreSettings()).toMatchObject({ ok: true, value: { status: "RESTORED" } });
      expect(trouble()).toBeNull();
      expect(courses()).toEqual(before);
    }, 60_000);

    it("a work folder that is gone: put back it works as before, and a new one is made only when asked", async () => {
      if (!repairs) return;
      const before = courses();
      renameSync(own.workspace, `${own.workspace}-moved`);
      expect(await app.actions.workspace.check()).toBe(false);
      expect(trouble()).toMatchObject({ code: "WORKSPACE_GONE" });
      expect(existsSync(own.workspace)).toBe(false);
      renameSync(`${own.workspace}-moved`, own.workspace);
      expect(await app.actions.workspace.check()).toBe(true);
      expect(courses()).toEqual(before);

      renameSync(own.workspace, `${own.workspace}-moved`);
      expect(await app.actions.workspace.check()).toBe(false);
      expect(await app.actions.workspace.create()).toMatchObject({ ok: true });
      expect(trouble()).toBeNull();
      expect(courses()).toEqual([]);
    }, 60_000);
  });

  describe("two windows on one workspace", () => {
    let secondTransport: StdioTransport;
    let second: RpcClient;

    beforeAll(async () => {
      secondTransport = startServer(fixture);
      second = createRpcClient(secondTransport);
      await second.call("system.hello", { protocol: 1 });
    }, 120_000);
    afterAll(async () => {
      expect(await secondTransport?.shutdown(), secondTransport?.stderr()).toBe(0);
    });

    /** The course as a window reads it: the record and the revision that belongs to it. */
    const read = async (client: RpcClient) => {
      const { data } = await client.call("config.get");
      const record = courseRecord(data, courseCode);
      const revision = courseRevision(data, courseCode);
      if (!record || !revision) throw new Error("no course or no revision");
      return { record, revision };
    };

    it("course.edit: the second save is refused, then lands on top of the first", async () => {
      const here = await read(rpc);
      const there = await read(second);
      expect(there.revision).toBe(here.revision);
      const typed = { ...profileDraft(here.record), examUnknown: false, assessment: "Oral exam" };

      // What the General tab sends: the new name alone.
      expect(await saveCourse(second, courseCode, { name: "Renamed elsewhere" }, there.revision)).toBe("saved");
      expect(await saveCourse(rpc, courseCode, applyProfile(here.record, typed), here.revision)).toBe("changed");
      const now = await read(rpc);
      expect(now.record).toMatchObject({ name: "Renamed elsewhere", assessment: here.record.assessment });
      // The calendar goes on with the old name: the course still answers to it.
      expect(now.record.aliases).toContain(here.record.name);

      // What the Profile tab does with the refusal: the new answers, under what was typed.
      const form = rebaseProfile({ base: profileDraft(here.record), draft: typed, clashes: [] }, profileDraft(now.record));
      expect(form).toMatchObject({ draft: { assessment: "Oral exam" }, clashes: [] });
      expect(await saveCourse(rpc, courseCode, applyProfile(now.record, form.draft), now.revision)).toBe("saved");
      expect((await read(second)).record).toMatchObject({ name: "Renamed elsewhere", assessment: "Oral exam" });
    });

    it("course.edit: the review choice has the same check, and answers the next revision", async () => {
      const { record, revision } = await read(rpc);
      const { data } = await second.call("course.edit", { code: courseCode, course: withPublicationMode(record, true), expectedRevision: revision });
      expect(data).toEqual({ status: "SAVED", code: courseCode, revision: (await read(rpc)).revision });
      expect(await saveCourse(rpc, courseCode, withPublicationMode(record, false), revision)).toBe("changed");
      expect((await read(rpc)).record.publication).toMatchObject({ mode: "review" });
    });

    it("the config topic carries the revision of the other window's save", async () => {
      const changed = new Promise<string | undefined>((done) => {
        const stop = rpc.on("config.changed", ({ data }) => {
          stop();
          done(courseRevision(data ?? null, courseCode));
        });
      });
      await rpc.call("watch.subscribe", { topics: ["config"] });
      const { record, revision } = await read(second);
      expect(await saveCourse(second, courseCode, { ...record, context: "Synthetic context" }, revision)).toBe("saved");
      expect(await changed).toBe((await read(second)).revision);
    }, 60_000);

    // Saved conversations stand in for real ones: no agent is started.
    it("assistant: the engine and the app agree on which agents are limited to MyNotes", async () => {
      const directory = join(fixture.workspace, "state", "assistant");
      mkdirSync(directory, { recursive: true });
      const providers = ["claude", "codex", "agy"] as const;
      providers.forEach((provider, index) => {
        const id = `as-${String(index).padStart(16, "0")}`;
        const turn = { id: "turn-1", message: "Hello", context: null, state: "COMPLETED", text: "Hi", tools: [], error: null };
        writeFileSync(join(directory, `${id}.json`), JSON.stringify({ schemaVersion: 1, id, provider, model: "", effort: "", providerSession: null, resume: "native", title: "Hello", createdAt: index, updatedAt: index, turns: [turn] }));
      });
      const { sessions } = await second.call("assistant.list", { limit: 20 });
      expect(sessions.map((session) => session.provider).sort()).toEqual([...providers].sort());
      for (const { id, provider, restrictedToMyNotes, answersOnly: onlyAnswers } of sessions) {
        expect(restrictedToMyNotes, provider).toBe(provider !== "codex");
        expect(onlyAnswers, provider).toBe(provider === "agy");
        expect(answersOnly(null, provider), provider).toBe(onlyAnswers);
        expect(isRestricted(null, provider), provider).toBe(restrictedToMyNotes); // Before the first message.
        expect(fromSession(await second.call("assistant.get", { sessionId: id })).restricted, provider).toBe(restrictedToMyNotes);
      }
    });
  });

  it("seeded a workspace with a course and a finished job", () => {
    expect(courseCode).not.toBe("");
    expect(jobId).toMatch(/^job-/);
  });

  it("notifications match the app's notification schemas", async () => {
    await rpc.call("watch.subscribe", { topics: ["capture"] });
    await transport.request("capture.pause", undefined);
    await waitFor(() => seen.get("capture.changed")?.[0], 15_000);
    await transport.request("capture.resume", undefined);
    for (const [name, expectation] of Object.entries(NOTIFICATION_EXPECTED) as [NotificationName, Expectation][]) {
      const payload = seen.get(name)?.[0];
      expect(payload, `${name} was not received`).toBeDefined();
      const parsed = notifications[name].safeParse(payload);
      check(name, parsed.success ? { kind: "parsed" } : { kind: "rejected" }, expectation);
    }
  }, 60_000);
});

/** A newer release served from this computer, with a runtime folder of its own: nothing it brings is ever opened. */
describe("a newer MyNotes, as the engine finds and downloads it", () => {
  const file = Buffer.alloc(3 * 1024 * 1024, 7);
  const version = "99.0.0";
  const endings = ["macOS-arm64.dmg", "Windows-x64.exe", "Linux-amd64.deb"];
  const releases = createServer((request, response) => {
    if (request.url !== "/releases") return void response.end(file);
    const { port } = releases.address() as AddressInfo;
    const assets = endings.map((ending) => ({
      name: `MyNotes-${version}-${ending}`,
      size: file.length,
      digest: `sha256:${createHash("sha256").update(file).digest("hex")}`,
      browser_download_url: `http://127.0.0.1:${port}/MyNotes-${version}-${ending}`,
    }));
    response.end(JSON.stringify([{ tag_name: `v${version}`, draft: false, assets }]));
  });
  let server: StdioTransport;
  let app: RpcClient;
  const progress: string[] = [];

  beforeAll(async () => {
    await new Promise<void>((done) => releases.listen(0, "127.0.0.1", done));
    const env = { ...fixture.env, MYNOTES_HOME: join(fixture.root, "update-runtime"), MYNOTES_UPDATE_URL: `http://127.0.0.1:${(releases.address() as AddressInfo).port}/releases` };
    server = startServer({ ...fixture, env });
    app = createRpcClient(server);
    app.on("job.progress", ({ stage }) => progress.push(stage));
    await app.call("system.hello", { protocol: 1 });
  }, 120_000);

  afterAll(async () => {
    await server?.shutdown();
    releases.close();
  });

  it("update.check: says the version, its page and whether the app can open the file", async () => {
    const { data } = await app.call("update.check");
    expect(data).toMatchObject({ status: "NEWER", version, canInstall: process.platform !== "linux" });
    expect(data.notes).toMatch(/^https:\/\/github\.com\/.+\/releases\/tag\/v99\.0\.0$/);
    expect(data.url).toBeTruthy();
  });

  // Linux has no file that the app opens by itself.
  it.runIf(process.platform !== "linux")("update.download: a job with the progress the dialog shows", async () => {
    const answer = await runJob(app, "update.download", undefined);
    expect(answer.data).toMatchObject({ status: "DOWNLOADED", version });
    expect([...new Set(progress)]).toEqual(["DOWNLOADING", "CHECKING"]);
  }, 120_000);
});
