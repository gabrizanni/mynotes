import { createRpcClient, type RpcClient } from "../../src/rpc/client";
import type { RecordingFailure } from "../../src/rpc/recorder";
import type { CaptureDashboard, Library, LibraryLesson, LibraryRecording } from "../../src/rpc/schema";
import type { Transport } from "../../src/rpc/transport";
import { createMockTransport } from "../../src/rpc/transports/mock";
import { createAppStore, initialAppState, type AppStore } from "../../src/state";

const fixtures = import.meta.glob<unknown>("../fixtures/rpc/*.json", { eager: true, import: "default" });

/** Answers a method in place of the mock; `undefined` leaves the mock's own. Throw to refuse. */
export type Answers = Readonly<Record<string, (params: unknown) => unknown>>;

export interface MockAppOptions {
  simulate?: boolean;
  now?: Date;
  /** How long each simulated stage of the notes lasts. */
  stageMs?: number;
  /**
   * What the server answers, below the client: its checks (schemas, rpc/outcome.ts) still apply,
   * unlike with a spy on `rpc.call`.
   */
  answers?: Answers;
  /** Fixtures of this test alone, by file name without `.json` (`job.list@approval`, `notes.publish.result`). */
  fixtures?: Readonly<Record<string, unknown>>;
}

function answeredBy(transport: Transport, answers: Answers): Transport {
  return {
    ...transport,
    async request(method, params) {
      const answer = await answers[method]?.(params);
      return answer === undefined ? transport.request(method, params) : answer;
    },
  };
}

/** A store fed by the fixture mock, frozen (no timers) unless `simulate` is set. */
export function mockApp(scenario = "default", options: MockAppOptions = {}): { app: AppStore; rpc: RpcClient } {
  const now = options.now ?? new Date("2026-11-26T09:42:00Z");
  const own = Object.fromEntries(Object.entries(options.fixtures ?? {}).map(([name, value]) => [`../fixtures/rpc/${name}.json`, value]));
  const transport = createMockTransport({ scenario, simulate: options.simulate ?? false, latencyMs: 0, stageMs: options.stageMs ?? 10, now: () => now, modules: { ...fixtures, ...own } });
  const rpc = createRpcClient(options.answers ? answeredBy(transport, options.answers) : transport);
  return { app: createAppStore(rpc, initialAppState()), rpc };
}

type Rows = { lessons: LibraryLesson[]; recordings: LibraryRecording[]; transcripts: NonNullable<Library["transcripts"]> };

export interface LibraryEdit extends Rows {
  /** The lesson of a course by number, to change in place. */
  lesson: (course: string, number: number) => LibraryLesson;
  recording: (id: string) => LibraryRecording;
}

/** The library of `scenario` after `edit`, as `fixtures` for `mockApp`: the mock keeps and changes it like its own. */
export function libraryWith(scenario: string, edit: (library: LibraryEdit) => void): Record<string, unknown> {
  const own = `library.list@${scenario}`;
  const name = `../fixtures/rpc/${own}.json` in fixtures ? own : "library.list";
  const fixture = structuredClone(fixtures[`../fixtures/rpc/${name}.json`]) as { data: Rows };
  const { lessons, recordings } = fixture.data;
  const found = <T>(row: T | undefined): T => {
    if (!row) throw new Error(`not in ${name}`);
    return row;
  };
  edit({
    ...fixture.data,
    lesson: (course, number) => found(lessons.find((row) => row.course === course && row.number === number)),
    recording: (id) => found(recordings.find((row) => row.id === id)),
  });
  return { [name]: fixture };
}

/** A lesson written from a text file, as the engine lists it: its notes, and nothing else. */
export function writtenFromText(course: string, number: number, change: Partial<LibraryLesson> = {}): LibraryLesson {
  const lecture = `${course}-L${String(number).padStart(2, "0")}`;
  return {
    id: `lesson-text-${lecture}`, aliases: [`lesson:${lecture}`], course, number, title: `Lezione ${number}`, date: "2026-11-26T09:30:12Z",
    recording_ids: [], transcript_ids: [], event_ids: [], not_recorded: false, hidden: false, revision_required: false,
    in_course_word: true, notes_updated_at: "2026-11-26T09:30:12Z", course_word: `/srv/Words/${course}.docx`, ...change,
  };
}

/** The recorder's dashboard after `edit`, as `fixtures` for `mockApp`. */
export function dashboardWith(edit: (dashboard: CaptureDashboard) => void): Record<string, unknown> {
  const fixture = structuredClone(fixtures["../fixtures/rpc/capture.dashboard.json"]) as { data: CaptureDashboard };
  edit(fixture.data);
  return { "capture.dashboard": fixture };
}

/** STAT 7 as it is when the recorder missed or lost it (`status`; null: it has no word on it) and `audio` was added since. */
export function addedLater(status: string | null, audio: Partial<LibraryRecording> | null, failure: RecordingFailure | null = null): Record<string, unknown> {
  return {
    ...dashboardWith(({ runtime }) => {
      runtime.sessions = (runtime.sessions ?? []).flatMap((session) => (session.event.id !== "uni-timetable:STAT-L07" ? [session] : status ? [{ ...session, status, outputPath: null, failure }] : []));
    }),
    ...libraryWith("generate", ({ lesson, recording }) => {
      // A new id: the queue still knows the old one.
      Object.assign(lesson("STAT", 7), { transcript_ids: [], recording_ids: audio ? ["radded07"] : [] });
      Object.assign(recording("rstat07aa71c2"), { id: "radded07", origin: "Importato", transcription_status: "NOT_STARTED", can_transcribe: true }, audio);
    }),
  };
}

export async function loadAll(app: AppStore): Promise<void> {
  const { capture, queue, library, config, jobs } = app.actions;
  await Promise.all([capture.refresh(), queue.refresh(), library.refresh(), config.refresh(), jobs.refresh()]);
}
