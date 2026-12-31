/**
 * Mock behaviour for the onboarding methods, merged into the
 * handlers of `createMockTransport`. Like the rest of the mock, timers only run when
 * `simulate` is on; with `simulate: false` every call answers its fixture (screenshots).
 *
 * - `setup.run` starts a byte-accurate download simulation that `setup.status` reports;
 * - `provider.login` turns the provider ready after a few seconds (`provider.authChanged`);
 * - `profile.save`, `course.add`, `course.link` update `config.get` (`config.changed`);
 * - `capture.connect` / `.unsubscribe` / `.enable` / `.disable` / `.pause` / `.resume` / `.test`
 *   update the dashboard (`capture.changed`), the microphone test lasts 60 s like the real recorder;
 * - `capture.connect`, `.sync`, `.enable` and `.disable` are jobs, as on the server: `{jobId, job}`,
 *   then `job.finished` with `<method>.result.json` (the dashboard changes when the job ends);
 * - `lesson.process` runs the stage sequence of a notes job (a `transcript` skips TRANSCRIBING).
 */
import { RpcCode, RpcError } from "../errors";
import type { Json } from "./fixtures";
import { addRule, sameSearch, searchAgain, searchTakes, settleCalendars, ruleTakes } from "./mockCalendar";
import type { MockJobs, QuickOutcome } from "./mockJobs";

type JsonObject = { [key: string]: Json };

export interface OnboardingMockContext {
  state: Map<string, Json>;
  simulate: boolean;
  now: () => Date;
  stageMs: number;
  later: (ms: number, run: () => void) => void;
  emit: (method: string, params: Json) => void;
  jobs: MockJobs;
}

/** Component sizes close to the real payload (about 1 GB, UX-SPEC §2). */
const COMPONENTS = [
  { id: "runtime", title: "MyNotes and Recorder", bytes: 80_000_000 },
  { id: "speech", title: "Speech model", bytes: 626_000_000 },
  { id: "libreoffice", title: "LibreOffice", bytes: 300_000_000 },
] as const;
const TOTAL_BYTES = COMPONENTS.reduce((sum, component) => sum + component.bytes, 0);
const BYTES_PER_SECOND = 12_000_000;
const AFTER_DOWNLOAD = [
  { stage: "installation", seconds: 4 },
  { stage: "workspace", seconds: 2 },
  { stage: "verification", seconds: 4 },
] as const;
const MIC_TEST_MS = 60_000;
const LESSON_STAGES = ["TRANSCRIBING", "GENERATING", "BUILDING_WORD", "UPDATING_WORD"] as const;
const IMPORT_STAGES = ["PREPARING", "GENERATING", "BUILDING_WORD", "UPDATING_WORD"] as const;

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function iso(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function params(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Same course, same revision; the engine's is a hash of the record too (memory.fingerprint). */
function revisionOf(course: JsonObject): string {
  let hash = 0;
  for (const character of JSON.stringify(course)) hash = (Math.imul(hash, 31) + (character.codePointAt(0) ?? 0)) | 0;
  return `mock-${(hash >>> 0).toString(16)}`;
}

/** The settings as `config.get` and the `config` topic answer them (memory.config_view). */
export function configView(settings: JsonObject): JsonObject {
  const courses = Array.isArray(settings.courses) ? settings.courses.filter(isObject) : [];
  return { ...settings, courseRevisions: Object.fromEntries(courses.map((course) => [text(course.code) ?? "", revisionOf(course)])) };
}

function courseRow(settings: JsonObject | null, code: unknown): JsonObject | undefined {
  return (settings && Array.isArray(settings.courses) ? settings.courses.filter(isObject) : []).find((course) => course.code === code);
}

/** course_links.py: what each named choice becomes. With the folder the course has already, only those change. */
function answerChoices(answer: JsonObject, row: JsonObject | undefined, request: Record<string, unknown>): void {
  const [recordings, notesFile, handoutFile] = [text(request.recordings), text(request.notesFile), text(request.handoutFile)];
  const folders = isObject(row?.folders) ? row.folders : {};
  const files = isObject(row?.files) ? row.files : {};
  const code = text(row?.code) ?? "";
  if (recordings) {
    const recorder = recordings.endsWith("/MyNotes/Recordings");
    answer.recordings_found = recorder ? { folder: recordings, total: 0, by_course: {}, unknown: 0 } : { folder: recordings, total: 12, by_course: { [code]: 5, MICRO: 6 }, unknown: 1 };
  }
  if (handoutFile) {
    const name = handoutFile.split("/").at(-1) ?? "";
    answer.course_word = {
      path: handoutFile, previous: text(files.handout), edited_since: null, also_here: [],
      ...(name === `${code}_COURSE_NOTES.docx`
        ? { status: "NOT_YET", message: `Il Word del corso nascerà con i prossimi appunti: ${handoutFile}.` }
        : { status: "CONTINUES", message: `Le nuove lezioni si aggiungono in fondo a «${name}». Quello che c’è già resta com’è, e prima di ogni aggiornamento ne salvo una copia.` }),
    };
  }
  if (!row || folders.materials !== request.path || !(recordings ?? notesFile ?? handoutFile)) return;
  answer.connections = { ...folders, ...(recordings ? { recordings } : {}) };
  answer.note_files = { ...files, ...(notesFile ? { personal_notes: notesFile } : {}), ...(handoutFile ? { handout: handoutFile } : {}) };
}

/** Derive a course code the way a student would abbreviate it (STAT, MICRO, …). */
export function mockCourseCode(name: string, taken: readonly string[]): string {
  const letters = name
    .normalize("NFD")
    .replace(/[^A-Za-z0-9 ]/g, "")
    .toUpperCase();
  const words = letters.split(/\s+/).filter(Boolean);
  const base = (words.length > 1 ? words.map((word) => word.slice(0, 3)).join("") : (words[0] ?? "COURSE").slice(0, 5)) || "COURSE";
  let code = base;
  for (let n = 2; taken.includes(code); n += 1) code = `${base}${n}`;
  return code;
}

export function onboardingMockHandlers(ctx: OnboardingMockContext): Record<string, (params: unknown) => Json> {
  const { state, simulate, now, later, emit, jobs } = ctx;
  let setupStartedAt: number | null = null;
  let setupOffset = 0;
  let jobCounter = 0;

  const data = (method: string): JsonObject | null => {
    const value = state.get(method);
    if (!isObject(value)) return null;
    return isObject(value.data) ? value.data : null;
  };
  const ok = (value: JsonObject): Json => ({ exitCode: 0, data: value });
  const fixture = (method: string, fallback: Json): Json => structuredClone(state.get(method) ?? fallback);

  const config = () => data("config.get");
  const dashboard = () => data("capture.dashboard");
  const completeGroup = (...groups: string[]) => {
    const current = config();
    if (!current || !isObject(current.onboarding)) return;
    const done = Array.isArray(current.onboarding.completed_groups) ? current.onboarding.completed_groups.filter((g): g is string => typeof g === "string") : [];
    current.onboarding = { ...current.onboarding, completed_groups: [...new Set([...done, ...groups])] };
    emit("config.changed", current);
  };
  const emitDashboard = () => {
    const current = dashboard();
    if (current) emit("capture.changed", current);
  };

  const rowsOf = (value: Json | undefined): JsonObject[] => (Array.isArray(value) ? value.filter(isObject) : []);
  /** The calendar of a search, or the engine's refusal. */
  const searchable = (method: string, id: unknown) => {
    const board = dashboard();
    const source = rowsOf(board?.sources).find((item) => item.sourceID === id);
    if (!board || !source) throw new RpcError(method, RpcCode.CliError, "Questo calendario non è più collegato: aggiorna la pagina.");
    if (source.importMode === "mapped") throw new RpcError(method, RpcCode.CliError, "Rules require a complete calendar source");
    return { board, source };
  };

  const setupSnapshot = (): Json => {
    const base = state.get("setup.status");
    if (!simulate || setupStartedAt === null) return structuredClone(base ?? { state: "idle" });
    const elapsed = Math.max(0, (now().getTime() - setupStartedAt) / 1000);
    const downloaded = Math.min(TOTAL_BYTES, setupOffset + elapsed * BYTES_PER_SECOND);
    let start = 0;
    const components: JsonObject[] = COMPONENTS.map((component) => {
      const done = Math.max(0, Math.min(component.bytes, downloaded - start));
      start += component.bytes;
      return {
        id: component.id,
        title: component.title,
        state: done >= component.bytes ? "done" : done > 0 ? "running" : "waiting",
        bytesDone: Math.round(done),
        bytesTotal: component.bytes,
      };
    });
    const lastDataAt = iso(now());
    if (downloaded < TOTAL_BYTES) {
      const active = components.find((component) => component.state === "running") ?? components[0];
      return {
        state: "running",
        stage: "components",
        phase: "download",
        title: active?.title ?? null,
        bytesDone: active?.bytesDone ?? null,
        bytesTotal: active?.bytesTotal ?? null,
        lastDataAt,
        error: null,
        overallDone: Math.round(downloaded),
        overallTotal: TOTAL_BYTES,
        components,
      };
    }
    let after = (TOTAL_BYTES - setupOffset) / BYTES_PER_SECOND;
    for (const step of AFTER_DOWNLOAD) {
      after += step.seconds;
      if (elapsed < after) {
        return { state: "running", stage: step.stage, title: null, bytesDone: null, bytesTotal: null, lastDataAt, error: null, overallDone: TOTAL_BYTES, overallTotal: TOTAL_BYTES, components };
      }
    }
    return { state: "complete", stage: "ready", title: null, bytesDone: null, bytesTotal: null, lastDataAt, error: null, overallDone: TOTAL_BYTES, overallTotal: TOTAL_BYTES, components };
  };

  /** Audio is transcribed first; a transcript is imported instead (no TRANSCRIBING), as on the server. */
  const startLessonJob = (lectureId: string, source: { audio: string } | { transcript: string } | null): Json => {
    jobCounter += 1;
    const jobId = `mock-lesson-${jobCounter}`;
    const stages = source && "transcript" in source ? IMPORT_STAGES : LESSON_STAGES;
    const ref = jobs.start(jobId, "lesson.process", { lectureId, ...source }, (run) => later(10, run));
    const job = jobs.find(jobId);
    if (!job) return ref;
    job.lastProgress = { jobId, stage: stages[0], at: iso(now()) };
    stages.slice(1).forEach((stage, index) => {
      later(ctx.stageMs * (index + 1), () => jobs.progress(job, stage));
    });
    later(ctx.stageMs * stages.length, () => jobs.finish(job, "COMPLETED", 0, { status: "COMPLETED" }));
    return ref;
  };

  const jobParams = (raw: unknown): JsonObject => (isObject(raw as Json) ? structuredClone(raw as JsonObject) : {});

  /** What the engine needs to record only the matching courses. */
  const matchesCourses = ({ mappings }: { mappings?: unknown }) => Array.isArray(mappings) && mappings.length > 0 && (mappings as Json[]).every((mapping) => isObject(mapping) && typeof mapping.firstLesson === "number");

  /** `capture connect` once its download is done: the fixture answer, plus the imported events. */
  const connectCalendar = (raw: unknown): QuickOutcome => {
    const file = params(params(raw).source);
    // As prepare_source in capture.py.
    if (file.importMode === "mapped" && !matchesCourses(file)) return { exitCode: 2, data: { status: "FAILED", code: "INVALID_SOURCE", message: "Controlla nome, fuso, periodo e associazioni del calendario.", retryable: false, suggestedAction: "correct_fields" } };
    const result = jobs.result("capture.connect", { status: "CONNECTED", sourceID: "timetable" });
    const board = dashboard();
    if (!isObject(result.data) || result.data.status !== "CONNECTED" || !board) return result;
    const sourceID = text(result.data.sourceID) ?? "timetable";
    const courses = Array.isArray(board.courses) ? board.courses.filter(isObject) : [];
    const course = courses[courses.length - 1];
    const code = course && typeof course.code === "string" ? course.code : null;
    const title = course && typeof course.name === "string" ? course.name : "Lesson";
    const timezone = text(file.timezone) ?? "Europe/Rome";
    // Always still to come: from next week on.
    const first = Math.floor(now().getTime() / 86_400_000 + 5) * 86_400_000 + 8 * 3_600_000;
    const events: JsonObject[] = [];
    for (let index = 0; index < 34; index += 1) {
      const startsAt = new Date(first + Math.floor(index / 2) * 7 * 86_400_000 + (index % 2) * 2 * 86_400_000);
      const endsAt = new Date(startsAt.getTime() + 90 * 60_000);
      const orphan = index >= 31;
      events.push({
        id: `${sourceID}:${index}`,
        recordingID: `${sourceID}-${index}`,
        sourceID,
        courseCode: orphan ? null : code,
        lessonNumber: orphan ? null : index + 1,
        title: orphan ? "Office hours" : title,
        startsAt: iso(startsAt),
        endsAt: iso(endsAt),
        timezone,
        eligibility: index === 9 || index === 20 ? "CONFLICT" : "SCHEDULED",
        reason: "",
        localChanges: false,
        recordingEnabled: true,
        sourceEligibility: "SCHEDULED",
        special: false,
      });
    }
    const existing = Array.isArray(board.events) ? board.events.filter((event) => isObject(event) && event.sourceID !== sourceID) : [];
    const sources = Array.isArray(board.sources) ? board.sources.filter((source) => isObject(source) && source.sourceID !== sourceID) : [];
    board.events = [...existing, ...events];
    board.sources = [
      ...sources,
      { sourceID, label: text(file.label) ?? "Timetable", host: "calendar", timezone, mappings: [], importMode: text(file.importMode) ?? "courses", summary: result.data.summary ?? null },
    ];
    settleCalendars(board);
    board.configured = true;
    emitDashboard();
    return result;
  };

  /** `capture enable|disable`: the recorder service on or off. */
  const setRecorder = (enabled: boolean): QuickOutcome => {
    const board = dashboard();
    if (board) {
      board.enabled = enabled;
      board.running = enabled;
      emitDashboard();
    }
    return jobs.result(enabled ? "capture.enable" : "capture.disable", { status: enabled ? "ENABLED" : "DISABLED", message: null });
  };

  return {
    "setup.run": () => {
      const base = state.get("setup.status");
      const resumable = isObject(base) && (base.state === "failed" || base.state === "paused") && typeof base.overallDone === "number";
      setupOffset = resumable && typeof base.overallDone === "number" ? base.overallDone : 0;
      if (simulate) setupStartedAt = now().getTime();
      // The shell's `setup_run` answers the first status (src/rpc/setup.ts).
      return setupSnapshot();
    },

    "setup.status": () => setupSnapshot(),

    "provider.login": (raw) => {
      const provider = text(params(raw).provider) ?? "claude";
      jobCounter += 1;
      const ref = jobs.start(`mock-login-${jobCounter}`, "provider.login", { provider }, (run) => later(10, run));
      later(4000, () => {
        const next: JsonObject = { provider, status: "ready", version: "2.3.1" };
        state.set("provider.status", { exitCode: 0, data: next });
        // serve._watch_login: `status` is the whole provider check.
        emit("provider.authChanged", { provider, jobId: ref.jobId, status: next });
        const job = jobs.find(ref.jobId);
        if (job) jobs.finish(job, "COMPLETED", 0, { status: "ready", provider });
      });
      return ref;
    },

    "provider.status": (raw): Json => {
      const setup = setupSnapshot();
      // As in the real app: before the engine is there, nobody can answer.
      if (isObject(setup) && setup.state === "running") throw new RpcError("provider.status", RpcCode.CliError, "MyNotes is not installed yet", { code: "NOT_INSTALLED" });
      const current = state.get("provider.status");
      const provider = text(params(raw).provider) ?? "claude";
      const data = isObject(current) && isObject(current.data) ? structuredClone(current.data) : { status: "login_required", version: null };
      return { exitCode: 0, data: { ...data, provider } };
    },

    "preferences.saveModels": (raw) => {
      const request = params(raw);
      const models = params(request.models);
      const saved = fixture("preferences.get", { exitCode: 0, data: {} });
      if (isObject(saved) && isObject(saved.data)) saved.data.language = text(models.language) ?? "en";
      return saved;
    },

    "profile.save": () => {
      completeGroup("personal");
      return fixture("profile.save", ok({}));
    },

    "course.add": (raw) => {
      const request = params(raw);
      const name = text(request.name) ?? "Course";
      const current = config();
      const courses = current && Array.isArray(current.courses) ? current.courses : [];
      const taken = courses.filter(isObject).map((course) => (typeof course.code === "string" ? course.code : ""));
      const code = mockCourseCode(name, taken);
      const settings = isObject(request.settings as Json) ? (request.settings as JsonObject) : {};
      const home = `~/Documents/MyNotes/${code}`;
      const course: JsonObject = {
        code,
        name,
        notes_language: text(request.notesLanguage) ?? "en",
        ...structuredClone(settings),
        context: text(request.contextAnswer) ?? "",
        folders: { materials: text(request.materials) ?? `${home}/Materials`, personal_notes: `${home}/Personal Notes`, handout: `${home}/Handouts`, recordings: "" },
        files: { personal_notes: "", handout: "" },
        publication: { mode: "automatic" },
      };
      if (current) current.courses = [...courses, course];
      const board = dashboard();
      if (board && Array.isArray(board.courses)) board.courses = [...board.courses, { code, name, contextPending: false }];
      completeGroup("courses", "style");
      emitDashboard();
      return ok({ status: "ADDED", code, course });
    },

    // Merged like configuration.merge_course; refused when the course changed since `expectedRevision`.
    "course.edit": (raw) => {
      const { code, course, expectedRevision } = jobParams(raw);
      const current = config();
      const rows = current && Array.isArray(current.courses) ? current.courses.filter(isObject) : [];
      const row = rows.find((candidate) => candidate.code === code);
      if (!current || !row || !isObject(course)) throw new RpcError("course.edit", RpcCode.CliError, `Course not found: ${text(code) ?? ""}`);
      if (typeof expectedRevision === "string" && expectedRevision !== revisionOf(row)) {
        throw new RpcError("course.edit", RpcCode.CliError, "Questo corso è cambiato nel frattempo: rileggilo prima di salvare.", { exitCode: 2, code: "COURSE_CONFLICT" });
      }
      const oldName = text(row.name);
      for (const [key, value] of Object.entries(course)) {
        const before = row[key];
        row[key] = isObject(before) && isObject(value) ? { ...before, ...value } : value;
      }
      // Like configuration.keep_old_name, simplified: the calendar's events still carry the old name.
      const aliases = Array.isArray(row.aliases) ? row.aliases : [];
      if (oldName && row.name !== oldName && !aliases.includes(oldName)) row.aliases = [...aliases, oldName];
      emit("config.changed", current);
      const answer: Json =
        typeof expectedRevision === "string"
          ? { exitCode: 0, data: { status: "SAVED", code: text(code) ?? "", revision: revisionOf(row) } }
          : { exitCode: 0, data: null, text: "Course configuration saved: edit." };
      return answer;
    },

    // The choices saved with the course win over the fixture, like memory.edit; the engine's defaults are not known here.
    "style.show": (raw) => {
      const shown = fixture("style.show", ok({}));
      const own = courseRow(config(), params(raw).course)?.style;
      if (isObject(shown) && isObject(shown.data) && isObject(shown.data.effective) && isObject(own)) shown.data.effective = { ...shown.data.effective, ...own };
      return shown;
    },
    "style.edit": (raw) => {
      const { course, style, reset } = jobParams(raw);
      const current = config();
      const row = courseRow(current, course);
      if (current && row) {
        row.style = reset === true ? {} : { ...(isObject(row.style) ? row.style : {}), ...(isObject(style) ? style : {}) };
        emit("config.changed", current);
      }
      return fixture("style.edit", ok({}));
    },

    "course.link": (raw) => {
      const request = params(raw);
      const result = fixture("course.link", { exitCode: 0, data: { status: "READY" } });
      if (!isObject(result) || !isObject(result.data)) return result;
      const answer = result.data;
      const current = config();
      const row = courseRow(current, request.code);
      answerChoices(answer, row, request);
      const chosen = text(request.notesFile);
      if (answer.status === "NEEDS_SELECTION" && (chosen || request.notes || request.recordings)) {
        const proposed = isObject(answer.proposed_files) ? answer.proposed_files : {};
        answer.status = "READY";
        answer.note_files = chosen ? { ...proposed, personal_notes: chosen } : proposed;
        answer.ambiguities = null;
        result.exitCode = 0;
      }
      if (request.dryRun !== true && answer.status === "READY") {
        answer.status = "LINKED";
        answer.saved = true;
        answer.publication_mode = text(request.publicationMode) ?? "automatic";
        if (row) {
          const [folders, files] = [isObject(row.folders) ? row.folders : {}, isObject(row.files) ? row.files : {}];
          const recordings = text(request.recordings);
          const born = `${text(folders.handout) ?? ""}/${text(row.code) ?? ""}_COURSE_NOTES.docx`;
          row.folders = { ...folders, ...(isObject(answer.connections) ? answer.connections : {}), ...(recordings ? { recordings } : {}) };
          row.files = { ...files, ...(isObject(answer.note_files) ? answer.note_files : {}), ...(chosen ? { personal_notes: chosen } : {}), handout: text(request.handoutFile) ?? (text(files.handout) || born) };
          if (text(request.publicationMode)) row.publication = { mode: text(request.publicationMode) };
        }
        completeGroup("paths");
      }
      return result;
    },

    "capture.connect": (raw) => jobs.quick("capture.connect", jobParams(raw), () => connectCalendar(raw)),
    "capture.sync": (raw) => jobs.quick("capture.sync", jobParams(raw), () => jobs.result("capture.sync", { status: "SYNCED", message: null })),
    "capture.enable": (raw) => jobs.quick("capture.enable", jobParams(raw), () => setRecorder(true)),
    "capture.disable": (raw) => jobs.quick("capture.disable", jobParams(raw), () => setRecorder(false)),

    "capture.setImportMode": (raw) => {
      const { source: id, mode } = params(raw);
      const board = dashboard();
      const source = board && Array.isArray(board.sources) ? board.sources.filter(isObject).find((item) => item.sourceID === id) : undefined;
      if (!source) throw new RpcError("capture.setImportMode", RpcCode.CliError, "Questo calendario non è più collegato: aggiorna la pagina.");
      if (mode === "mapped" && !matchesCourses(source)) throw new RpcError("capture.setImportMode", RpcCode.CliError, "Provide title-to-course mappings");
      const refresh = (source.importMode === "mapped") !== (mode === "mapped");
      Object.assign(source, { importMode: text(mode), modeChosen: true });
      if (board) settleCalendars(board);
      emitDashboard();
      return ok({ status: "UPDATED", sourceID: text(id), importMode: text(mode), refresh });
    },

    "capture.excludeTitle": (raw) => {
      const { source: id, title } = params(raw);
      const board = dashboard();
      const source = board && Array.isArray(board.sources) ? board.sources.filter(isObject).find((item) => item.sourceID === id) : undefined;
      if (!board || !source) throw new RpcError("capture.excludeTitle", RpcCode.CliError, "Questo calendario non è più collegato: aggiorna la pagina.");
      if (source.importMode === "mapped") throw new RpcError("capture.excludeTitle", RpcCode.CliError, "Rules require a complete calendar source");
      const rule = { match: text(title) ?? "", courseCode: null, exact: true };
      addRule(source, rule);
      for (const event of Array.isArray(board.events) ? board.events.filter(isObject) : []) {
        if (event.sourceID === id && ruleTakes(rule, text(event.title) ?? "")) Object.assign(event, { courseCode: null, lessonNumber: null });
      }
      settleCalendars(board);
      emitDashboard();
      return ok({ status: "EXCLUDED", sourceID: text(id), title: rule.match });
    },

    "capture.addSearch": (raw) => {
      const { source: id, course, text: words } = params(raw);
      const { board, source } = searchable("capture.addSearch", id);
      if (!rowsOf(board.courses).some((row) => row.code === course)) throw new RpcError("capture.addSearch", RpcCode.CliError, "Questo corso non c’è più: aggiorna la pagina.");
      const rule = { match: text(words) ?? "", courseCode: text(course), search: true };
      source.mappings = [...rowsOf(source.mappings).filter((mapping) => !sameSearch(mapping, rule.match)), rule];
      searchAgain(board, source, rule, now());
      emitDashboard();
      const records = rowsOf(board.events).filter((event) => event.sourceID === id && event.courseCode === course && event.eligibility === "SCHEDULED" && Date.parse(text(event.startsAt) ?? "") > now().getTime() && searchTakes(rule, text(event.title) ?? "")).length;
      return ok({ status: "SAVED", sourceID: text(id), courseCode: text(course), text: rule.match, records });
    },

    "capture.removeSearch": (raw) => {
      const { source: id, text: words } = params(raw);
      const { board, source } = searchable("capture.removeSearch", id);
      const rule = rowsOf(source.mappings).find((mapping) => sameSearch(mapping, text(words) ?? ""));
      source.mappings = rowsOf(source.mappings).filter((mapping) => mapping !== rule);
      if (rule) searchAgain(board, source, rule, now());
      emitDashboard();
      return ok({ status: "REMOVED", sourceID: text(id), text: text(words) });
    },

    "capture.unsubscribe": (raw) => {
      const source = text(params(raw).source);
      const board = dashboard();
      if (board) {
        board.sources = Array.isArray(board.sources) ? board.sources.filter((item) => isObject(item) && item.sourceID !== source) : [];
        board.events = Array.isArray(board.events) ? board.events.filter((item) => isObject(item) && item.sourceID !== source) : [];
        emitDashboard();
      }
      return ok({ status: "UNSUBSCRIBED", sourceID: source });
    },

    "capture.pause": () => {
      const board = dashboard();
      if (board) {
        board.paused = true;
        emitDashboard();
      }
      return ok({ status: "PAUSED", activeRecordingUnaffected: true });
    },

    "capture.resume": () => {
      const board = dashboard();
      if (board) {
        board.paused = false;
        emitDashboard();
      }
      return ok({ status: "RESUMED", activeRecordingUnaffected: true });
    },

    "capture.test": () => {
      const requestID = `mock-test-${now().getTime().toString(16)}`;
      const board = dashboard();
      later(400, () => {
        if (!board || !isObject(board.runtime)) return;
        const session: JsonObject = {
          id: `session-${requestID}`,
          event: { id: `test:${requestID}`, sourceID: "test", courseCode: null, lessonNumber: null, title: "Microphone test" },
          status: "RECORDING",
          isTest: true,
          actualStart: iso(now()),
          outputPath: null,
        };
        board.runtime = { ...board.runtime, microphonePermission: "AUTHORIZED", recording: true, exporting: false, currentSession: session };
        emitDashboard();
        later(MIC_TEST_MS, () => {
          if (!isObject(board.runtime)) return;
          board.runtime = { ...board.runtime, recording: false, exporting: true, currentSession: { ...session, status: "EXPORTING" } };
          emitDashboard();
          later(1200, () => {
            if (!isObject(board.runtime)) return;
            const sessions = Array.isArray(board.runtime.sessions) ? board.runtime.sessions : [];
            const saved: JsonObject = { ...session, status: "COMPLETED", outputPath: "~/Documents/MyNotes/Recordings/Microphone test.m4a" };
            board.runtime = { ...board.runtime, exporting: false, currentSession: null, sessions: [saved, ...sessions] };
            emitDashboard();
            emit("capture.requestCompleted", { requestId: requestID, response: { requestID, status: "COMPLETED", message: null }, expired: false });
          });
        });
      });
      return ok({ status: "PENDING", requestID, message: null });
    },

    "lesson.process": (raw) => {
      const request = params(raw);
      const audio = text(request.audio);
      const transcript = text(request.transcript);
      return startLessonJob(text(request.lectureId) ?? "COURSE-L01", transcript ? { transcript } : audio ? { audio } : null);
    },
  };
}
