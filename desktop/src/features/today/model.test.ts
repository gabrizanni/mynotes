import { describe, expect, it } from "vitest";

import { addedLater, dashboardWith, libraryWith, loadAll, mockApp, writtenFromText, type MockAppOptions } from "../../../tests/unit/helpers";
import type { Job, LibraryLesson } from "../../rpc";
import { deriveToday, type TodayModel } from "./model";

async function modelFor(scenario: string, iso: string, options: MockAppOptions = {}): Promise<TodayModel> {
  const now = new Date(iso);
  const { app } = mockApp(scenario, { now, ...options });
  await loadAll(app);
  const state = app.store.getState();
  const jobs = state.jobs.order.map((id) => state.jobs.byId[id]).filter((job): job is Job => job !== undefined);
  return deriveToday({
    dashboard: state.capture.dashboard,
    queue: state.queue.status,
    library: state.library.library,
    config: state.config.config,
    jobs,
    now,
  });
}

describe("a lesson of the calendar without a course", () => {
  // As capture_calendar.py sends it: SCHEDULED like the others, and recorded like them.
  const seminar = { id: "google-seminars:methods:1", courseCode: null, lessonNumber: null, title: "Research methods seminar", eligibility: "SCHEDULED", associationState: "pending", candidateCourses: [], recordingID: "5e3f1c0a9b7d4e2f8a6c1b3d5f7e9a01" };
  const today = (change: Record<string, unknown> = {}, starts = "2026-11-26T10:00:00Z", ends = "2026-11-26T11:30:00Z") =>
    modelFor("default", "2026-11-26T09:42:00Z", {
      fixtures: dashboardWith((dashboard) => {
        const [first] = dashboard.events;
        if (first) dashboard.events = [{ ...first, reasonCode: undefined, ...seminar, startsAt: starts, endsAt: ends, ...change }];
      }),
    });
  const asks = (model: TodayModel) => model.needsYou.filter((need) => need.reason === "needsCourse");

  it("asks for it, and leads to its panel in the calendar", async () => {
    const model = await today();
    expect(asks(model)).toMatchObject([{ lesson: { courseName: "Research methods seminar" }, target: { name: "calendar", view: "week", event: "google-seminars:methods:1" } }]);
    // It is recorded all the same.
    expect(model.hero).toMatchObject({ recorderChip: { status: "SCHEDULED" }, automatic: true });
    expect(asks(await today({ courseCode: "GONE", eligibility: "NEEDS_REVIEW", reasonCode: "UNKNOWN_COURSE" }))).toHaveLength(1);
  });

  it("asks nothing for one that is over and was not recorded, or that will not take place", async () => {
    expect(asks(await today({}, "2026-11-26T07:00:00Z", "2026-11-26T08:30:00Z"))).toEqual([]);
    expect(asks(await today({ eligibility: "CANCELLED" }))).toEqual([]);
    const gone = await today({ eligibility: "NEEDS_REVIEW", reasonCode: "EVENT_DISAPPEARED" });
    expect(asks(gone)).toEqual([]);
    expect(gone.hero.mode).toBe("none");
    expect(gone.lessons[0]).toMatchObject({ phase: "later", chip: { status: "CANCELLED" } });
  });

  it("is not there when it is no lesson: neither next, nor among those of today", async () => {
    const dinner = await today({ title: "Dinner", eligibility: "CANCELLED", reasonCode: "NOT_A_LESSON" });
    expect([asks(dinner), dinner.lessons, dinner.hero.mode]).toEqual([[], [], "none"]);
  });
});

describe("files that have no course yet", () => {
  type Edit = Parameters<typeof libraryWith>[1];
  const loose = async (change: Edit = () => undefined) => {
    const model = await modelFor("unsorted", "2026-11-26T09:42:00Z", { fixtures: libraryWith("unsorted", change) });
    return model.needsYou.filter((need) => need.reason === "filesWithoutCourse");
  };

  it("are one row, however many they are, that leads to them in the Library", async () => {
    const [row, ...others] = await loose();
    expect(others).toEqual([]);
    expect(row?.files).toBeGreaterThan(1);
    expect(row?.target).toEqual({ name: "library", course: null, q: "", unassigned: true });
  });

  it("ask nothing once they have a course, or when the student hid them", async () => {
    const all = (set: (lesson: LibraryLesson) => void): Edit => (library) => {
      for (const lesson of library.lessons ?? []) set(lesson);
      for (const file of [...library.recordings, ...(library.transcripts ?? [])]) file.course_code ??= "STAT";
    };
    expect(await loose(all((lesson) => (lesson.course ??= "STAT")))).toEqual([]);
    expect(await loose(all((lesson) => (lesson.hidden = true)))).toEqual([]);
  });
});

describe("a lesson the recorder missed", () => {
  const AFTER = "2026-11-26T09:42:00Z";
  const seen = async (session: string | null, audio: Record<string, unknown> | null) => {
    const model = await modelFor("generate", AFTER, { fixtures: addedLater(session, audio) });
    const chip = model.lessons.find((lesson) => lesson.lessonNumber === 7)?.chip;
    return { chip, needs: model.needsYou.filter((need) => need.id === "session:s-stat-07").map((need) => need.reason) };
  };

  it("is no longer missed once its audio is added, and asks for nothing", async () => {
    for (const session of ["MISSED", "FAILED", null]) expect(await seen(session, {})).toEqual({ chip: { kind: "recording", status: "COMPLETED" }, needs: [] });
  });

  it("asks for nothing when its notes are written all the same", async () => {
    const missed = addedLater("MISSED", null);
    const [name, fixture] = Object.entries(missed).find(([key]) => key.startsWith("library.list")) as [string, { data: { lessons: Array<Record<string, unknown>> } }];
    for (const lesson of fixture.data.lessons) if (lesson.course === "STAT" && lesson.number === 7) Object.assign(lesson, { in_course_word: true, notes_updated_at: null, course_word: "/srv/STAT.docx" });
    const model = await modelFor("generate", AFTER, { fixtures: { ...missed, [name]: fixture, "job.list": { jobs: [] } } });
    expect(model.lessons.find((lesson) => lesson.lessonNumber === 7)?.chip).toEqual({ kind: "notes", status: "COMPLETED" });
    expect(model.needsYou.map((need) => need.reason)).not.toContain("recordingMissed");
  });

  it("shows the text the student added instead, and asks for nothing", async () => {
    const missed = addedLater("MISSED", null);
    const library = Object.entries(missed).find(([key]) => key.startsWith("library.list"))?.[1] as { data: { lessons: Array<Record<string, unknown>> } };
    for (const lesson of library.data.lessons) if (lesson.course === "STAT" && lesson.number === 7) lesson.transcript_ids = ["t7"];
    const model = await modelFor("generate", AFTER, { fixtures: { ...missed, "job.list": { jobs: [] } } });
    expect(model.lessons.find((lesson) => lesson.lessonNumber === 7)?.chip).toEqual({ kind: "transcription", status: "COMPLETED" });
    expect(model.needsYou.map((need) => need.reason)).not.toContain("recordingMissed");
  });

  it("still asks while it has none, or only what a failed recording saved", async () => {
    expect(await seen("MISSED", null)).toEqual({ chip: { kind: "recording", status: "MISSED" }, needs: ["recordingMissed"] });
    expect(await seen("FAILED", { origin: "MyNotes" })).toEqual({ chip: { kind: "recording", status: "FAILED" }, needs: ["recordingFailed"] });
  });

  it("offers notes for a lesson transcribed without a library folder, not for one to confirm", async () => {
    const generateFor = async (edit: Parameters<typeof libraryWith>[1]) => (await modelFor("generate", AFTER, { fixtures: libraryWith("generate", edit) })).hero.action;
    const stat7 = { kind: "generate", lesson: { lessonNumber: 7 } };
    expect(await generateFor((library) => library.lessons.forEach((lesson) => (lesson.transcript_ids = [])))).toMatchObject(stat7);
    expect(await generateFor(({ lesson }) => Object.assign(lesson("STAT", 7), { revision_required: true }))).not.toMatchObject(stat7);
  });
});

describe("notes written anywhere", () => {
  const NOW = "2026-11-26T09:42:00Z";
  const WORD = "/srv/STAT.docx";
  const inWord = { in_course_word: true, notes_updated_at: "2026-11-26T09:30:12Z", course_word: WORD };
  /** Statistics 7 alone, transcribed today, with what the engine says of its notes. */
  const withStat7 = (notes: Record<string, unknown>, options: MockAppOptions = {}) => {
    const library = libraryWith("generate", ({ lessons, lesson }) => lessons.splice(0, lessons.length, Object.assign(lesson("STAT", 7), notes)));
    return modelFor("generate", NOW, { ...options, fixtures: { "job.list": { jobs: [] }, ...library, ...options.fixtures } });
  };
  const run = (state: string, more: Record<string, unknown> = {}) => ({
    "job.list": { jobs: [{ id: "j1", method: "notes.run", params: { course: "STAT", lessons: "7" }, state, startedAt: Date.parse("2026-11-26T09:20:00Z") / 1000, ...more }] },
  });
  const paused = run("FAILED", { finishedAt: Date.parse("2026-11-26T09:25:00Z") / 1000, exitCode: 3, result: { exitCode: 3, data: { status: "PAUSED_QUOTA", batch_id: "b1" } } });

  it("shows a lesson written from a text file once, whether or not the library lists it yet", async () => {
    const data = { status: "COMPLETED", notes: { status: "COMPLETED", publication: { status: "PUBLISHED", output: "/srv/Words/STAT.docx" } } };
    const at = (iso: string) => Date.parse(iso) / 1000;
    const job = { id: "j1", method: "lesson.process", params: { lectureId: "STAT-L12" }, state: "COMPLETED", startedAt: at("2026-11-26T09:29:00Z"), finishedAt: at("2026-11-26T09:30:13Z"), exitCode: 0, result: { exitCode: 0, data } };
    for (const listed of [[], [writtenFromText("STAT", 12)]]) {
      const library = libraryWith("generate", ({ lessons }) => lessons.splice(0, lessons.length, ...listed));
      const { notes, hero } = await modelFor("generate", NOW, { fixtures: { ...library, "job.list": { jobs: [job] } } });
      expect(notes.map((item) => [item.id, item.chip.status, item.word.path])).toEqual([["STAT-L12", "COMPLETED", "/srv/Words/STAT.docx"]]);
      expect(hero.action.kind).not.toBe("generate");
    }
  });

  it("are never offered again, and can be opened", async () => {
    expect((await withStat7({ in_course_word: false })).hero.action).toMatchObject({ kind: "generate", lesson: { lectureId: "STAT-L07" } });
    const model = await withStat7(inWord);
    expect(model.hero.action).toEqual({ kind: "record" });
    expect(model.lessons.find((lesson) => lesson.lessonNumber === 7)?.chip).toEqual({ kind: "notes", status: "COMPLETED" });
    expect(model.notes).toMatchObject([{ id: "STAT-L07", updatedAt: new Date("2026-11-26T09:30:12Z"), word: { path: WORD, missing: false } }]);
  });

  it("are not offered again while their Word is away, only looked for", async () => {
    const model = await withStat7({ ...inWord, course_word: null });
    expect(model.hero.action).toEqual({ kind: "record" });
    expect(model.notes).toMatchObject([{ chip: { status: "COURSE_WORD_MISSING" }, word: { path: null, missing: true } }]);
  });

  it("close what an earlier attempt in this app left open", async () => {
    const reasons = (model: TodayModel) => model.needsYou.map((need) => need.reason);
    expect(reasons(await withStat7({ in_course_word: false }, { fixtures: paused }))).toContain("notesStopped");
    expect(reasons(await withStat7(inWord, { fixtures: paused }))).not.toContain("notesStopped");
  });

  it("say when an answer ended before the last lessons, until those are in the Word", async () => {
    const short = run("COMPLETED", { finishedAt: Date.parse("2026-11-26T09:25:00Z") / 1000, exitCode: 0, params: { course: "STAT", lessons: "6,7" }, result: { exitCode: 0, data: { status: "COMPLETED_WITH_WARNINGS", requested_lectures: ["STAT-L06", "STAT-L07"], unwritten: { "STAT-L07": "…" }, warnings: [{ code: "lesson_not_written", lecture_id: "STAT-L07", reason: "…" }] } } });
    const need = (await withStat7({ in_course_word: false }, { fixtures: short })).needsYou.find(({ reason }) => reason === "notesStopped");
    expect(need?.outcome?.short).toEqual({ written: 1, asked: 2, missing: [7] });
    expect((await withStat7(inWord, { fixtures: short })).needsYou.map(({ reason }) => reason)).not.toContain("notesStopped");
  });

  it("of several lessons asked for together show the ones done, and the one being written among what works now", async () => {
    const library = libraryWith("generate", ({ lessons }) =>
      lessons.splice(0, lessons.length, ...[6, 7, 8].map((number) => writtenFromText("STAT", number, number === 6 ? {} : { in_course_word: false, notes_updated_at: null, course_word: null }))),
    );
    const together = (more: Record<string, unknown>) => modelFor("generate", NOW, { fixtures: { ...library, "job.list": { jobs: [{ id: "j1", method: "notes.run", params: { course: "STAT", lessons: "6,7,8" }, startedAt: Date.parse("2026-11-26T09:20:00Z") / 1000, ...more }] } } });
    const running = await together({ state: "RUNNING", lastProgress: { stage: "GENERATING", lecture_id: "STAT-L07", position: 2, total: 3 } });
    expect(running.notes.map((item) => item.id)).toEqual(["STAT-L06"]);
    expect(running.working.jobs).toMatchObject([{ stage: "GENERATING", chain: { lectureId: "STAT-L07", position: 2, total: 3 } }]);
    const stop = { code: "offline", next: "resume", cost: "several_requests", requests: 2, batch_id: "b7", lecture_id: "STAT-L07", lectures: ["STAT-L07", "STAT-L08"], written: ["STAT-L06"] };
    const stopped = await together({ state: "FAILED", finishedAt: Date.parse("2026-11-26T09:35:00Z") / 1000, exitCode: 2, stop, result: { exitCode: 2, data: { status: "FAILED", stop } } });
    expect(stopped.needsYou.filter(({ reason }) => reason === "notesStopped").map((need) => need.lesson.lessonNumber)).toEqual([7]);
    expect(stopped.notes.map((item) => [item.id, item.chip.status])).toEqual([["STAT-L06", "COMPLETED"]]);
  });

  it("are not among those added while they are being written: what works now has them", async () => {
    const live = async (stage: string) => withStat7({ in_course_word: false }, { fixtures: run("RUNNING", { lastProgress: { stage } }) });
    const writing = await live("GENERATING");
    expect(writing.notes).toEqual([]);
    expect(writing.working.jobs).toMatchObject([{ stage: "GENERATING", chip: { kind: "notes", status: "GENERATING" }, lessons: [{ lectureId: "STAT-L07" }] }]);
    expect((await live("TRANSCRIBING")).working.jobs).toMatchObject([{ stage: "TRANSCRIBING", chip: { kind: "transcription", status: "RUNNING" } }]);
  });

  it("can be opened when they came from a TXT that no list of the library has", async () => {
    const written = (finishedAt: string) => ({
      "job.list": {
        jobs: [
          {
            id: "j1", method: "lesson.process", params: { lectureId: "MICRO-L01", transcript: "/srv/lesson.txt" }, state: "COMPLETED", startedAt: 1, finishedAt: Date.parse(finishedAt) / 1000, exitCode: 0,
            result: { exitCode: 0, data: { status: "COMPLETED", notes: { status: "COMPLETED", publication: { status: "PUBLISHED", output: "/srv/MICRO.docx" } } } },
          },
        ],
      },
    });
    const model = await withStat7({ in_course_word: false }, { fixtures: written("2026-11-26T09:41:00Z") });
    expect(model.notes).toMatchObject([{ id: "MICRO-L01", chip: { kind: "notes", status: "COMPLETED" }, word: { path: "/srv/MICRO.docx", missing: false } }]);
    expect((await withStat7({ in_course_word: false }, { fixtures: written("2026-11-25T08:00:00Z") })).notes).toEqual([]);
  });

  it("leave Today after a day", async () => {
    expect((await withStat7({ ...inWord, notes_updated_at: "2026-11-25T08:00:00Z" })).notes).toEqual([]);
  });
});

describe("what works now", () => {
  const NOW = "2026-11-26T09:42:00Z";
  const recorded = (change: Record<string, unknown> = {}) =>
    libraryWith("generate", ({ lesson, recording, lessons }) => {
      lessons.splice(0, lessons.length, Object.assign(lesson("STAT", 7), { transcript_ids: [] }));
      Object.assign(recording("rstat07aa71c2"), { transcription_status: "NOT_STARTED", can_transcribe: true, audio_available: true }, change);
    });
  const at = (jobs: unknown[], fixtures: Record<string, unknown> = recorded()) => modelFor("generate", NOW, { fixtures: { ...fixtures, "job.list": { jobs } } });

  it("has the recording the queue is hearing, and counts the ones that wait", async () => {
    const running = await modelFor("default", NOW);
    expect(running.working.queue.map((row) => row.lesson.lectureId)).toEqual(["STAT-L07"]);
    const paused = await modelFor("paused", NOW);
    expect(paused.working).toMatchObject({ paused: true, waiting: 3, jobs: [] });
    expect(paused.working.queue).toHaveLength(1);
  });

  it("has a transcription started from the lesson's page, which the queue does not know", async () => {
    const model = await at([{ id: "t1", method: "transcription.run", params: { lectureId: "STAT-L07" }, state: "RUNNING", startedAt: Date.parse(NOW) / 1000 - 60 }]);
    expect(model.working.jobs).toMatchObject([{ stage: "TRANSCRIBING", isLessonProcess: false, lessons: [{ lectureId: "STAT-L07", courseName: "Statistics" }] }]);
    expect(model.hero.action.kind).toBe("record");
  });

  it("offers to transcribe and write at once a lesson that is only recorded, unless something is in the way", async () => {
    expect((await at([])).hero.action).toMatchObject({ kind: "process", lesson: { lectureId: "STAT-L07" } });
    const failed = recorded({ transcription_status: "FAILED", warnings: [{ code: "TRANSCRIPTION_FAILED", cause: "NO_SPEECH", message: "…" }] });
    expect((await at([], failed)).hero.action).toEqual({ kind: "record" });
    expect((await at([], recorded({ audio_available: false }))).hero.action).toEqual({ kind: "record" });
    expect((await at([], recorded({ source_excluded: true }))).hero.action).toEqual({ kind: "record" });
  });
});

describe("Today view-model", () => {
  it("defaults to Record now with the next lesson in the hero", async () => {
    const model = await modelFor("default", "2026-11-26T09:42:00Z");
    expect(model.hero.action).toEqual({ kind: "record" });
    expect(model.hero.mode).toBe("next");
    expect(model.hero.lesson?.courseName).toBe("Microeconomics");
    expect(model.hero.recorderChip.status).toBe("SCHEDULED");
    expect(model.hero.automatic).toBe(true);
    const paused = await modelFor("default", "2026-11-26T09:42:00Z", { fixtures: dashboardWith((dashboard) => (dashboard.paused = true)) });
    expect(paused.hero.automatic).toBe(false);
    expect(model.lessons.map((lesson) => lesson.phase)).toEqual(["past", "next", "later"]);
    expect(model.lessons[0]?.chip).toEqual({ kind: "transcription", status: "RUNNING" });
  });

  it("puts Stop first while a recording is live", async () => {
    const model = await modelFor("recording", "2026-11-26T08:47:00Z");
    expect(model.hero.action).toEqual({ kind: "stop" });
    expect(model.hero.mode).toBe("live");
    expect(model.hero.lesson?.courseCode).toBe("STAT");
    expect(model.hero.startedAt?.toISOString()).toBe("2026-11-26T07:58:40.000Z");
    expect(model.lessons.find((lesson) => lesson.phase === "live")?.lessonNumber).toBe(7);
  });

  it("turns a blocked microphone into the Fix action", async () => {
    const model = await modelFor("error", "2026-11-26T07:51:00Z");
    expect(model.hero.action).toEqual({ kind: "fix", problem: "microphone" });
    expect(model.hero.recorderChip.status).toBe("MIC_BLOCKED");
    expect(model.setup.find((item) => item.id === "microphone")?.done).toBe(false);
  });

  it("offers Review for notes awaiting approval and does not repeat them below", async () => {
    const model = await modelFor("approval", "2026-11-26T09:42:00Z");
    expect(model.hero.action).toMatchObject({ kind: "review", lesson: { courseCode: "STAT", lessonNumber: 6 } });
    expect(model.needsYou.some((item) => item.reason === "notesApproval")).toBe(false);
  });

  it("offers Generate notes for a fresh transcript without notes", async () => {
    const model = await modelFor("generate", "2026-11-26T09:42:00Z");
    expect(model.hero.action).toMatchObject({ kind: "generate", lesson: { lectureId: "STAT-L07" } });
  });

  it("shows tomorrow's lesson and no timeline on an empty day", async () => {
    const model = await modelFor("empty", "2026-11-26T09:42:00Z");
    expect(model.lessons).toEqual([]);
    expect(model.hero.isToday).toBe(false);
    expect(model.hero.lesson?.courseCode).toBe("DIRCOM");
  });

  it("lists what needs the student, most severe first, capped at five", async () => {
    const model = await modelFor("default", "2026-11-26T09:42:00Z");
    expect(model.needsYou.map((item) => item.reason)).toEqual(["notesStopped", "transcriptionToCheck"]);
    expect(model.needsYouTotal).toBe(2);
    // The page of the lesson has what to do about it.
    expect(model.needsYou.map((item) => item.target)).toEqual([{ name: "lesson", id: model.needsYou[0]?.lesson.lectureId }, { name: "lesson", id: "DIRCOM-L02" }]);
    expect(model.setup.filter((item) => !item.done).map((item) => item.id)).toEqual(["profile"]);
  });

  it("says that a transcription asked for from its lesson failed, as Activity does", async () => {
    // Seen on a Windows computer without the speech model: "All caught up", and in Activity one to check.
    const after = (status: string, change: Partial<LibraryLesson> = {}) =>
      modelFor("to-transcribe", "2026-11-26T09:42:00Z", {
        fixtures: libraryWith("to-transcribe", ({ lesson, recording }) => {
          recording("rstat07aa71c2").transcription_status = status;
          Object.assign(lesson("STAT", 7), change);
        }),
      });
    const failed = await after("FAILED");
    expect(failed.needsYou).toMatchObject([{ reason: "transcriptionToCheck", lesson: { courseCode: "STAT", lessonNumber: 7 }, target: { name: "lesson", id: "STAT-L07" } }]);
    // Refused by the check of its times, on Linux: "To check" in Activity, and nothing here.
    expect((await after("NEEDS_REVIEW")).needsYou).toMatchObject([{ reason: "transcriptionToCheck", chip: { kind: "transcription", status: "NEEDS_REVIEW" }, target: { name: "lesson", id: "STAT-L07" } }]);
    // An imported file has a course, and often no number.
    expect((await after("FAILED", { id: "lesson-0a", number: null })).needsYou).toMatchObject([{ lesson: { courseName: "Statistics", lessonNumber: null }, target: { name: "lesson", id: "lesson-0a" } }]);
    for (const model of [await after("NOT_STARTED"), await after("FAILED", { hidden: true }), await after("FAILED", { transcript_ids: ["t"] })]) expect(model.needsYou).toEqual([]);
  });

  it("does not ask about a transcription that the student stopped, or that is being done again", async () => {
    const after = async (status: string, ...states: string[]) => {
      const jobs = states.map((state, index) => ({ id: `t${index}`, method: "transcription.run", params: { lectureId: "STAT-L07" }, state, startedAt: Date.parse("2026-11-26T09:30:00Z") / 1000 - index * 600 }));
      const library = libraryWith("to-transcribe", ({ recording }) => void (recording("rstat07aa71c2").transcription_status = status));
      const { needsYou } = await modelFor("to-transcribe", "2026-11-26T09:42:00Z", { fixtures: { ...library, "job.list@to-transcribe": { jobs } } });
      return needsYou.map((item) => [item.reason, item.severity]);
    };
    expect(await after("INTERRUPTED", "CANCELLED")).toEqual([]);
    expect(await after("FAILED", "RUNNING", "FAILED")).toEqual([]);
    // Nobody stopped these: it failed, or the app was closed meanwhile.
    expect(await after("FAILED", "FAILED", "CANCELLED")).toEqual([["transcriptionToCheck", 0]]);
    expect(await after("INTERRUPTED", "INTERRUPTED")).toEqual([["transcriptionToCheck", 1]]);
  });

  it("proposes the first course, before everything else, only while there is none", async () => {
    const { app } = mockApp("default", { now: new Date("2026-11-26T09:42:00Z") });
    await loadAll(app);
    const { config } = app.store.getState().config;
    const setup = (courses: NonNullable<typeof config>["courses"]) =>
      deriveToday({ dashboard: null, queue: null, library: null, config: config && { ...config, courses }, jobs: [], now: new Date() }).setup;
    expect(setup([])[0]).toEqual({ id: "course", done: false, target: { name: "new-course", step: "course" } });
    expect(setup(config?.courses ?? []).some((item) => item.id === "course")).toBe(false);
  });

  it("lists what is still to download only where it is missing", () => {
    const setup = (missing?: ("speech" | "office")[]) => deriveToday({ dashboard: null, queue: null, library: null, config: null, jobs: [], missing, now: new Date() }).setup.map((item) => item.id);
    expect(setup(["speech", "office"])).toEqual(["speech", "office", ...setup()]);
    expect(setup()).not.toContain("speech");
  });
});
