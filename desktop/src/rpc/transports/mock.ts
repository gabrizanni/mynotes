/**
 * Mock transport: serves `tests/fixtures/rpc/*.json` and simulates the server's behaviour.
 *
 * - Every call answers its fixture (see fixtures.ts for naming and scenario patches) after a
 *   small latency. A method without a fixture fails with "method not found", like the server.
 * - Timestamps are moved by whole days so the fixtures' anchor day is today (skipped when the
 *   clock is frozen on the anchor day, as in the screenshot harness).
 * - `capture.start` / `capture.stop` and `notes.run` change the mock state and emit the same
 *   notifications the server sends (`capture.changed`, `job.started`, `job.progress`, …),
 *   driven by timers. `simulate: false` keeps everything still (screenshots).
 * - `library.editLesson` and `library.importAudio` change the library at once (mockLibrary.ts).
 */
import { roleProvider } from "../courses";
import { RpcCode, RpcError } from "../errors";
import type { Config } from "../schema";
import type { Transport } from "../transport";
import { dayOffset, resolveFixtures, shiftDates, type Json } from "./fixtures";
import { calendarView } from "./mockCalendar";
import { mockJobs, type JsonObject } from "./mockJobs";
import { createLibraryMock } from "./mockLibrary";
import { createNotesMock } from "./mockNotes";
import { configView, onboardingMockHandlers } from "./onboardingMock";

export interface MockOptions {
  scenario: string;
  /** Run timers for job progress and capture state changes. */
  simulate: boolean;
  latencyMs: number;
  /** Delay between notes stages when simulating. */
  stageMs: number;
  now: () => Date;
  /** Raw fixture modules; defaults to the bundled tests/fixtures/rpc files. */
  modules?: Record<string, unknown>;
}

const bundled = import.meta.glob("../../../tests/fixtures/rpc/*.json", { eager: true, import: "default" });

const WATCH_TOPICS = new Map([
  ["capture", "capture.dashboard"],
  ["queue", "queue.status"],
  ["library", "library.list"],
  ["config", "config.get"],
]);

type Listener = (method: string, params: unknown) => void;

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function iso(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function createMockTransport(partial: Partial<MockOptions> = {}): Transport {
  const options: MockOptions = {
    scenario: "default",
    simulate: true,
    latencyMs: 120,
    stageMs: 2500,
    now: () => new Date(),
    ...partial,
  };
  const { results, settings } = resolveFixtures(options.modules ?? bundled, options.scenario);
  const offset = dayOffset(settings.anchorDate, options.now());
  const state = new Map<string, Json>();
  for (const [method, value] of results) state.set(method, shiftDates(value, offset));

  const listeners = new Set<Listener>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let jobCounter = 0;

  // `<topic>.changed` travels as a watch snapshot, like the server's (serve_watch.py).
  let revision = 0;
  /** What the engine works out at every read, which no fixture has. */
  const view = (topic: string, data: JsonObject): JsonObject => (topic === "config" ? configView(data) : topic === "capture" ? calendarView(data, options.now()) : data);
  const emit = (method: string, params: Json) => {
    const topic = method.endsWith(".changed") ? method.slice(0, -".changed".length) : null;
    revision += 1;
    const data = topic && isObject(params) ? view(topic, params) : params;
    const payload: Json = topic && WATCH_TOPICS.has(topic) ? { topic, hash: `mock-${revision}`, data } : params;
    for (const listener of listeners) listener(method, structuredClone(payload));
  };
  const later = (ms: number, run: () => void) => {
    if (!options.simulate) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  };
  const envelopeData = (method: string): JsonObject | null => {
    const value = state.get(method);
    if (!isObject(value)) return null;
    const data = value.data;
    return isObject(data) ? data : null;
  };

  // Unlike `later`, runs while frozen too: a quick job must end, or its screen waits forever.
  const soon = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  };
  const jobs = mockJobs({ state, emit, now: options.now, soon, quickMs: Math.max(options.latencyMs, 1) });

  const handlers: Record<string, (params: unknown) => Json> = {
    // Assistant: a streamed reply with one tool row.
    ...assistantMockHandlers({ state, later, emit, latencyMs: options.latencyMs }),
    // Onboarding: setup, sign-in, course, calendar, microphone.
    ...onboardingMockHandlers({ state, simulate: options.simulate, now: options.now, stageMs: options.stageMs, later, emit, jobs }),

    "watch.subscribe": (params) => {
      const asked = (params as { topics?: string[] } | undefined)?.topics ?? [...WATCH_TOPICS.keys()];
      const snapshots: JsonObject = {};
      for (const topic of asked) {
        const method = WATCH_TOPICS.get(topic);
        const saved = method ? envelopeData(method) : null;
        const data = saved && view(topic, saved);
        if (method) snapshots[topic] = data ? { topic, hash: `mock-${revision}`, data } : { topic, hash: "", data: null, error: { message: "No snapshot" } };
      }
      return { topics: [...asked].sort(), snapshots };
    },

    "capture.dashboard": () => {
      const answer = state.get("capture.dashboard");
      if (answer === undefined) throw new RpcError("capture.dashboard", RpcCode.MethodNotFound, "No mock fixture for capture.dashboard");
      const saved = envelopeData("capture.dashboard");
      return saved && isObject(answer) ? { ...answer, data: view("capture", saved) } : answer;
    },

    "config.get": () => {
      const saved = envelopeData("config.get");
      return { exitCode: 0, data: saved ? configView(saved) : null };
    },

    "config.restore": () => ({ exitCode: 0, data: { status: "ALREADY_FINE", message: "Le impostazioni sono a posto: non ho cambiato nulla." } }),
    "workspace.create": () => ({ exitCode: 0, data: null, text: "" }),

    "capture.start": () => {
      const dashboard = envelopeData("capture.dashboard");
      const requestID = `mock-${Date.now().toString(16)}`;
      later(options.latencyMs * 4, () => {
        if (!dashboard || !isObject(dashboard.runtime)) return;
        const now = options.now();
        const session: JsonObject = {
          id: `session-${requestID}`,
          event: { id: `recording:${requestID}`, sourceID: "manual", courseCode: null, lessonNumber: null, title: "Recording" },
          status: "RECORDING",
          actualStart: iso(now),
          outputPath: null,
        };
        dashboard.runtime = { ...dashboard.runtime, recording: true, exporting: false, currentSession: session };
        emit("capture.changed", dashboard);
        emit("capture.requestCompleted", { requestId: requestID, response: { requestID, status: "STARTED", message: null }, expired: false });
      });
      return { exitCode: 0, data: { status: "PENDING", requestID, message: null } };
    },

    "capture.stop": () => {
      const dashboard = envelopeData("capture.dashboard");
      const requestID = `mock-${Date.now().toString(16)}`;
      later(options.latencyMs * 2, () => {
        if (!dashboard || !isObject(dashboard.runtime)) return;
        dashboard.runtime = { ...dashboard.runtime, recording: false, exporting: true };
        emit("capture.changed", dashboard);
        later(1500, () => {
          if (!isObject(dashboard.runtime)) return;
          const current = dashboard.runtime.currentSession;
          const sessions = Array.isArray(dashboard.runtime.sessions) ? dashboard.runtime.sessions : [];
          const saved = isObject(current) ? [{ ...current, status: "COMPLETED" }, ...sessions] : sessions;
          dashboard.runtime = { ...dashboard.runtime, exporting: false, currentSession: null, sessions: saved };
          emit("capture.changed", dashboard);
          emit("capture.requestCompleted", { requestId: requestID, response: { requestID, status: "STOPPED", message: null }, expired: false });
        });
      });
      return { exitCode: 0, data: { status: "PENDING", requestID, message: null } };
    },

    "capture.recover": () => {
      const requestID = `mock-recover-${Date.now().toString(16)}`;
      soon(options.latencyMs, () => {
        const recovery = { code: "AUDIO_RECOVERED", message: "L’audio è recuperato: lo trovi nella Raccolta." };
        emit("capture.requestCompleted", { requestId: requestID, response: { requestID, status: "PARTIAL", message: "Audio saved" }, expired: false, recovery });
      });
      return { exitCode: 0, data: { status: "PENDING", requestID, message: null } };
    },

    // A short job. Only its answer is `ready`: `models.catalog` always calls its list a saved one.
    "models.refresh": (params) => {
      jobCounter += 1;
      const ref = jobs.start(`mock-models-${jobCounter}`, "models.refresh", (params ?? {}) as JsonObject, (run) => run());
      const timer = setTimeout(() => {
        timers.delete(timer);
        const job = jobs.find(ref.jobId);
        if (job) jobs.finish(job, "COMPLETED", 0, { ...envelopeData("models.catalog"), status: "ready" });
      }, options.latencyMs);
      timers.add(timer);
      return ref;
    },

    // The installer: it arrives, it is checked, and the job ends.
    "update.download": () => {
      jobCounter += 1;
      const ref = jobs.start(`mock-update-${jobCounter}`, "update.download", {}, (run) => run());
      const job = () => jobs.find(ref.jobId);
      const step = options.simulate ? options.stageMs : Math.max(options.latencyMs, 1);
      const at = (ms: number, run: (found: JsonObject) => void) =>
        soon(ms, () => {
          const found = job();
          if (found) run(found);
        });
      at(Math.min(step, 200), (found) => jobs.progress(found, "DOWNLOADING", { done: 46_000_000, total: 115_000_000 }));
      at(step * 2, (found) => jobs.progress(found, "CHECKING"));
      at(step * 3, (found) => {
        // A fixture of a test with `error` ends it as a download that stopped.
        const saved = state.get("update.download.result");
        if (isObject(saved) && isObject(saved.error)) return jobs.fail(found, 1, saved.error);
        const answer = jobs.result("update.download", { status: "DOWNLOADED" });
        jobs.finish(found, "COMPLETED", answer.exitCode, answer.data);
      });
      return ref;
    },

    "job.get": (params) => {
      const jobId = (params as { jobId?: string } | undefined)?.jobId ?? "";
      const found = jobs.find(jobId);
      if (!found) throw new RpcError("job.get", RpcCode.UnknownJob, `Unknown job ${jobId}`);
      return found;
    },

    // The mock never blocks: it answers the record as it is now.
    "job.wait": (params) => {
      const jobId = (params as { jobId?: string } | undefined)?.jobId ?? "";
      const found = jobs.find(jobId);
      if (!found) throw new RpcError("job.wait", RpcCode.UnknownJob, `Unknown job ${jobId}`);
      return found;
    },
  };

  // Generate notes flow, transcription and the lesson transcript.
  const notesMock = createNotesMock({ state, emit, jobs, simulate: options.simulate, stageMs: options.stageMs, latencyMs: options.latencyMs, now: options.now });
  Object.assign(handlers, notesMock.handlers);
  const processFile = handlers["lesson.process"];
  handlers["lesson.process"] = (params) => {
    const given = params as { audio?: unknown; transcript?: unknown } | undefined;
    return processFile && (given?.audio || given?.transcript) ? processFile(params) : notesMock.process(params);
  };
  // Edit, remove and link on the lesson page; import in the library.
  Object.assign(handlers, createLibraryMock({ state, emit, jobs, now: options.now }));

  return {
    kind: "mock",
    async request(method, params) {
      await new Promise((resolve) => setTimeout(resolve, options.simulate ? options.latencyMs : 0));
      const handler = handlers[method];
      if (handler) return structuredClone(handler(params));
      const value = state.get(method);
      if (value === undefined) {
        throw new RpcError(method, RpcCode.MethodNotFound, `No mock fixture for ${method}`);
      }
      return structuredClone(value);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      notesMock.dispose();
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      listeners.clear();
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Assistant
// `assistant.start` / `assistant.send` answer at once, then stream like serve_assistant.py:
// `assistant.delta` chunks, one `assistant.tool` row (running, then completed) and
// `assistant.done`. `assistant.cancel` ends the turn with `assistant.error` CANCELLED.
// Saved conversations come from the `assistant.get` fixture (scenario patches give the
// streaming, finished and error states); `assistant.list` lists it when it has turns.
// ---------------------------------------------------------------------------------------------

interface AssistantMockContext {
  state: Map<string, Json>;
  later: (ms: number, run: () => void) => void;
  emit: (method: string, params: Json) => void;
  latencyMs: number;
}

const ASSISTANT_REPLY = [
  "I checked the sources for **STAT lesson 3**: the transcript and the slides are ready.",
  "\n\nThe notes are now in the course Word. To see them, open the course and choose ",
  "*Open in Word*, or run:\n\n```\nmynotes notes STAT --lessons 3\n```",
];
const ASSISTANT_TOOL_COMMAND = "mynotes notes STAT --lessons 3 --json";

function text(value: Json | undefined, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function assistantMockHandlers({ state, later, emit, latencyMs }: AssistantMockContext): Record<string, (params: unknown) => Json> {
  const sessions = new Map<string, JsonObject>();
  const cancelled = new Set<string>();
  let counter = 0;
  const step = Math.max(latencyMs, 40);

  const fixture = (): JsonObject | null => {
    const value = state.get("assistant.get");
    return isObject(value) ? value : null;
  };
  const find = (sessionId: unknown): JsonObject | null => {
    if (typeof sessionId !== "string") return null;
    const saved = fixture();
    return sessions.get(sessionId) ?? (saved && saved.id === sessionId ? saved : null);
  };
  const turnsOf = (session: JsonObject): JsonObject[] => (Array.isArray(session.turns) ? session.turns.filter(isObject) : []);

  const stream = (session: JsonObject, turn: JsonObject) => {
    const sessionId = text(session.id);
    const turnId = text(turn.id);
    const key = `${sessionId}/${turnId}`;
    const ids = { sessionId, turnId };
    const tool: JsonObject = { toolId: "toolu_mock_1", name: "Bash", summary: "Prepare notes for STAT lesson 3", status: "running", command: ASSISTANT_TOOL_COMMAND, durationMs: null };
    const live = (run: () => void) => () => {
      if (!cancelled.has(key)) run();
    };
    later(step, live(() => {
      turn.text = ASSISTANT_REPLY[0] ?? "";
      emit("assistant.delta", { ...ids, text: ASSISTANT_REPLY[0] ?? "" });
    }));
    later(step * 2, live(() => {
      turn.tools = [{ ...tool }];
      emit("assistant.tool", { ...ids, ...tool });
    }));
    later(step * 4, live(() => {
      const done = { ...tool, status: "completed", durationMs: 132_000 };
      turn.tools = [done];
      emit("assistant.tool", { ...ids, ...done });
    }));
    ASSISTANT_REPLY.slice(1).forEach((chunk, index) => {
      later(step * (5 + index), live(() => {
        turn.text = `${text(turn.text)}${chunk}`;
        emit("assistant.delta", { ...ids, text: chunk });
      }));
    });
    later(step * (5 + ASSISTANT_REPLY.length), live(() => {
      turn.state = "COMPLETED";
      emit("assistant.done", { ...ids, text: text(turn.text), providerSession: "mock-provider-session" });
    }));
  };

  const begin = (session: JsonObject, params: unknown): JsonObject => {
    const message = isObject(params as Json) ? text((params as JsonObject).message) : "";
    const turns = turnsOf(session);
    const turn: JsonObject = { id: `turn-${turns.length + 1}`, message, state: "RUNNING", text: "", tools: [], error: null };
    session.turns = [...turns, turn];
    stream(session, turn);
    return { sessionId: text(session.id), turnId: text(turn.id) };
  };

  /** A row of `assistant.list`, which `assistant.start` answers too. */
  const summary = (session: JsonObject): JsonObject => {
    const turns = turnsOf(session);
    const last = turns.at(-1);
    const provider = text(session.provider, "claude");
    return {
      id: text(session.id),
      title: text(session.title),
      provider,
      updatedAt: typeof session.updatedAt === "number" ? session.updatedAt : 0,
      turns: turns.length,
      state: last ? text(last.state) : null,
      running: last?.state === "RUNNING",
      restrictedToMyNotes: provider !== "codex", answersOnly: provider === "agy",
    };
  };

  return {
    "assistant.start": (params) => {
      counter += 1;
      const id = `as-${counter.toString(16).padStart(16, "0")}`;
      const settings = state.get("config.get");
      const provider = roleProvider(isObject(settings) ? (settings.data as unknown as Config) : null, "chat") ?? "claude";
      const session: JsonObject = { id, provider, restrictedToMyNotes: provider !== "codex", answersOnly: provider === "agy", model: "", providerSession: null, resume: "native", title: "", turns: [] };
      sessions.set(id, session);
      const ref = begin(session, params);
      return { ...ref, session: summary(session) };
    },
    "assistant.send": (params) => {
      const session = find(isObject(params as Json) ? (params as JsonObject).sessionId : null);
      if (!session) throw new RpcError("assistant.send", RpcCode.UnknownAssistantSession, "Unknown assistant session");
      return begin(session, params);
    },
    "assistant.cancel": (params) => {
      const session = find(isObject(params as Json) ? (params as JsonObject).sessionId : null);
      if (!session) throw new RpcError("assistant.cancel", RpcCode.UnknownAssistantSession, "Unknown assistant session");
      const turn = turnsOf(session).at(-1);
      const running = turn?.state === "RUNNING";
      if (turn && running) {
        const ids = { sessionId: text(session.id), turnId: text(turn.id) };
        cancelled.add(`${ids.sessionId}/${ids.turnId}`);
        turn.state = "CANCELLED";
        later(step, () => emit("assistant.error", { ...ids, code: "CANCELLED", message: "Stopped" }));
      }
      return { sessionId: text(session.id), turnId: turn ? text(turn.id) : null, cancelRequested: running };
    },
    "assistant.list": () => {
      const saved = fixture();
      const all = [...sessions.values(), ...(saved && turnsOf(saved).length > 0 ? [saved] : [])];
      return {
        sessions: all.map(summary),
      };
    },
    "assistant.get": (params) => {
      const session = find(isObject(params as Json) ? (params as JsonObject).sessionId : null);
      if (!session) throw new RpcError("assistant.get", RpcCode.UnknownAssistantSession, "Unknown assistant session");
      return session;
    },
  };
}
