import { describe, expect, it } from "vitest";

import { loadAll, mockApp } from "../../../tests/unit/helpers";
import type { Job, LibraryLesson, LibraryRecording } from "../../rpc";
import {
  activeSegment,
  deriveLesson,
  findMatches,
  highlightParts,
  initialPlayer,
  keyBelongsToControl,
  lessonNotes,
  lessonSource,
  ownTitle,
  parseTranscript,
  playerKey,
  playerReducer,
  stepMatch,
  type LessonDetail,
} from "./model";

const NOW = new Date("2026-11-26T09:42:00Z");

async function lessonFor(scenario: string, id: string): Promise<LessonDetail | null> {
  const { app } = mockApp(scenario);
  await loadAll(app);
  const state = app.store.getState();
  const jobs = state.jobs.order.map((jobId) => state.jobs.byId[jobId]).filter((job): job is Job => job !== undefined);
  return deriveLesson(id, { library: state.library.library, queue: state.queue.status, dashboard: state.capture.dashboard, config: state.config.config, jobs, now: NOW });
}

describe("a lesson's notes", () => {
  const WORD = "/srv/STAT.docx";
  const lesson: LibraryLesson = { id: "lesson-a", course: "STAT", number: 7, title: "", recording_ids: [], transcript_ids: [], event_ids: [], not_recorded: false, hidden: false, revision_required: false };
  const job = (status: string | null, finishedAt: string): Job => ({
    jobId: "j1", kind: "notes", state: status === null ? "running" : "succeeded", startedAt: "2026-11-26T09:00:00Z", finishedAt: status === null ? null : finishedAt, lectureIds: ["STAT-L07"], result: status === null ? null : { status },
  });
  const said = (recorded: Record<string, unknown>, latest: Job | null, fromCopies = false) => {
    const row = { ...lesson, ...recorded };
    const notes = lessonNotes(row, { library: { recordings: [], transcripts: [], lessons: [row] }, config: null, jobs: latest ? [latest] : [], now: NOW }, fromCopies);
    return [notes.chip.status, notes.inWord, notes.job !== null];
  };
  const inWord = { in_course_word: true, notes_updated_at: "2026-11-26T09:10:00Z", course_word: WORD };
  const absent = { in_course_word: false, notes_updated_at: null, course_word: null };

  it("are in the Word when the engine says so, whatever this app knows", () => {
    expect(said(inWord, null)).toEqual(["COMPLETED", true, false]);
    expect(said({ ...inWord, course_word: null }, null)).toEqual(["COURSE_WORD_MISSING", true, false]);
    expect(said(absent, null, true)).toEqual(["NONE", false, false]);
  });

  it("follow the newer of the engine's record and this app's job", () => {
    // Finished elsewhere after a pause here; then a newer pause here, which left those notes as they were.
    expect(said(inWord, job("PAUSED_QUOTA", "2026-11-26T09:05:00Z"))).toEqual(["COMPLETED", true, false]);
    expect(said(inWord, job("PAUSED_QUOTA", "2026-11-26T09:15:00Z"))).toEqual(["COMPLETED", true, true]);
    expect(said({ ...inWord, course_word: null }, job("FAILED", "2026-11-26T09:15:00Z"))).toEqual(["COURSE_WORD_MISSING", true, true]);
    expect(said(absent, job("PAUSED_QUOTA", "2026-11-26T09:15:00Z"))[0]).not.toBe("NONE");
    expect(said(inWord, job("AWAITING_APPROVAL", "2026-11-26T09:15:00Z"))).toEqual(["AWAITING_APPROVAL", true, true]);
    expect(said(inWord, job("COMPLETED_WITH_WARNINGS", "2026-11-26T09:10:01Z"))).toEqual(["COMPLETED_WITH_WARNINGS", true, true]);
    expect(said(inWord, job(null, ""))).toEqual(["CHECKING", true, true]);
  });

  it("are gone once their update is undone, not while the library is still being read again", () => {
    expect(said(absent, job("COMPLETED", "2026-11-26T09:10:00Z"))).toEqual(["DECLINED", false, false]); // Written, and out of the Word.
    expect(said(absent, job("COMPLETED", "2026-11-26T09:41:55Z"))).toEqual(["COMPLETED", true, true]);
  });

  it("stay out of the Word when the student said no, until something newer has its say", () => {
    const no = { ...absent, notes_declined: true };
    const waited = job("AWAITING_APPROVAL", "2026-11-26T09:15:00Z");
    expect(said(no, waited)).toEqual(["DECLINED", false, false]);
    // Too long ago for this app to remember the run, or said in the terminal.
    expect(said(no, null)).toEqual(["DECLINED", false, false]);
    expect(said({ ...inWord, notes_declined: true }, waited)).toEqual(["COMPLETED", true, false]); // The version of before.
    expect(said(no, job("FAILED", "2026-11-26T09:15:00Z"))).toEqual(["NEEDS_REVIEW", false, true]);
    expect(said(no, job(null, ""))).toEqual(["CHECKING", false, true]);
  });

  it("no longer miss a transcript that has come since", () => {
    const missing = job("NEEDS_TRANSCRIPT", "2026-11-26T09:10:00Z");
    expect(said(absent, missing)).toEqual(["NEEDS_TRANSCRIPT", false, true]);
    expect(said({ ...absent, transcript_ids: ["t1"] }, missing)).toEqual(["NONE", false, false]);
  });

  it("go by jobs and saved copies with an engine that does not say", () => {
    expect(said({}, null)).toEqual(["NONE", false, false]);
    expect(said({}, null, true)).toEqual(["COMPLETED", true, false]);
    expect(said({}, job("COMPLETED", "2026-11-26T09:10:00Z"))).toEqual(["COMPLETED", true, true]);
  });
});

describe("lesson detail", () => {
  it("is ready with a transcript and shows the latest notes job", async () => {
    const lesson = await lessonFor("default", "STAT-L06");
    expect(lesson).toMatchObject({ state: "ready", courseName: "Statistics", number: 6, transcriptId: "tstat06" });
    expect(lesson?.chips).toEqual({
      recording: { kind: "recording", status: "COMPLETED" },
      transcript: { kind: "transcription", status: "COMPLETED" },
      notes: { kind: "notes", status: "COMPLETED" },
    });
  });

  it("is transcribing while the queue runs its audio", async () => {
    const lesson = await lessonFor("default", "STAT-L07");
    expect(lesson?.state).toBe("transcribing");
    expect(lesson?.transcription?.elapsed_seconds).toBe(412);
    expect(lesson?.chips.transcript?.status).toBe("RUNNING");
  });

  it("asks which recording to use when there are two", async () => {
    const lesson = await lessonFor("course", "CORPFIN-L02");
    expect(lesson?.state).toBe("chooseSource");
    expect(lesson?.recordings).toHaveLength(2);
  });

  it("shows the drop zone for a lesson without audio, even one known only to the calendar", async () => {
    expect((await lessonFor("course", "MICRO-L03"))?.state).toBe("noAudio");
    const fromCalendar = await lessonFor("default", "STAT-L08");
    expect(fromCalendar).toMatchObject({ state: "noAudio", courseName: "Statistics", number: 8 });
    expect(await lessonFor("default", "NOPE-L01")).toBeNull();
  });

  it("answers to the lecture id and to the registry id, and keeps both", async () => {
    const lesson = await lessonFor("default", "STAT-L06");
    expect(lesson).toMatchObject({ id: "STAT-L06", lectureId: "STAT-L06", registryId: expect.stringMatching(/^lesson-[0-9a-f]{32}$/) as string, title: "Statistics" });
    expect(await lessonFor("default", lesson?.registryId ?? "")).toEqual(lesson);
    expect(await lessonFor("default", "STAT-L08")).toMatchObject({ id: "STAT-L08", registryId: null });
  });

  it("reads the start as a moment and the end from the calendar or a local edit", async () => {
    const lesson = await lessonFor("default", "STAT-L06");
    expect([lesson?.startsAt?.toISOString(), lesson?.endsAt?.toISOString()]).toEqual(["2026-11-24T08:00:00.000Z", "2026-11-24T09:30:00.000Z"]);
  });

  it("prefers the lesson in use over a removed one with its number, and still opens the removed one", () => {
    const row = (id: string, hidden: boolean): LibraryLesson => ({ id, course: "STAT", number: 7, title: id, date: null, recording_ids: [], transcript_ids: [], event_ids: [], not_recorded: false, hidden, revision_required: false });
    const input = (lessons: LibraryLesson[]) => ({ library: { recordings: [], transcripts: [], lessons }, queue: null, dashboard: null, config: null, jobs: [], now: NOW });
    expect(deriveLesson("STAT-L07", input([row("lesson-a", true), row("lesson-b", false)]))?.registryId).toBe("lesson-b");
    expect(deriveLesson("STAT-L07", input([row("lesson-a", true)]))).toMatchObject({ registryId: "lesson-a", state: "removed" });
  });

  it("asks for a lesson without a number by its recording", () => {
    const recording: LibraryRecording = { id: "r1", path: "/srv/rec/a.m4a", title: "a", status: "READY", created_at: "2026-11-26T10:55:22.104000+00:00" };
    const lesson: LibraryLesson = { id: "lesson-a", course: null, number: null, title: "Guest talk", date: recording.created_at, recording_ids: ["r1"], transcript_ids: [], event_ids: [], not_recorded: false, hidden: false, revision_required: false };
    const detail = deriveLesson("lesson-a", { library: { recordings: [recording], transcripts: [], lessons: [lesson] }, queue: null, dashboard: null, config: null, jobs: [], now: NOW });
    expect(detail).toMatchObject({ id: "lesson-a", lectureId: null, number: null });
    expect(detail && lessonSource(detail)).toEqual({ recordingId: "r1" });
  });

  it("shows a title only when it adds something", () => {
    const named = (title: string) => ownTitle({ title, courseName: "Statistics", number: 7 });
    expect([named("Statistics"), named("Lezione 7"), named("lesson 7"), named(" ")]).toEqual([null, null, null, null]);
    expect(named("Sampling")).toBe("Sampling");
  });

  it("flags a transcript that needs a closer look", async () => {
    expect((await lessonFor("default", "DIRCOM-L02"))?.state).toBe("transcriptProblem");
  });
});

describe("recording status without audio", () => {
  const event = { id: "e1", sourceID: "s", courseCode: "STAT", lessonNumber: 9, title: "Statistics", startsAt: "2026-11-26T08:00:00Z", endsAt: "2026-11-26T09:30:00Z", timezone: "Europe/Rome", eligibility: "SCHEDULED" };
  const row: LibraryLesson = { id: "lesson-a", course: "STAT", number: 9, title: "Statistics", date: event.startsAt, recording_ids: [], transcript_ids: [], event_ids: ["e1"], not_recorded: false, hidden: false, revision_required: false };

  async function statusAt(now: string, lesson: Partial<LibraryLesson> = {}, change: Partial<typeof event> = {}, live = false, last?: string): Promise<string | undefined> {
    const { app } = mockApp("default");
    await loadAll(app);
    const base = app.store.getState().capture.dashboard;
    if (!base) throw new Error("no dashboard");
    const events = [{ ...base.events[0], ...event, ...change }] as typeof base.events;
    const session = { id: "s1", event: { id: "e1", courseCode: "STAT", lessonNumber: 9, title: "Statistics" }, status: "RECORDING" };
    const dashboard = { ...base, events, running: true, runtime: { ...base.runtime, recording: live, currentSession: live ? session : null, ...(last && { sessions: [{ ...session, status: last }] }) } } as typeof base;
    return deriveLesson("lesson-a", { library: { recordings: [], transcripts: [], lessons: [{ ...row, ...lesson }] }, dashboard, queue: null, config: null, jobs: [], now: new Date(now) })?.chips.recording?.status;
  }

  it("is missed only once the lesson has ended", async () => {
    expect(await statusAt("2026-11-25T12:00:00Z")).toBe("SCHEDULED");
    expect(await statusAt("2026-11-26T07:59:59Z")).toBe("SCHEDULED");
    expect(await statusAt("2026-11-26T09:29:59Z")).toBe("SCHEDULED");
    expect(await statusAt("2026-11-26T09:30:00Z")).toBe("MISSED");
  });

  it("is not missed when the lesson has its text, or is marked as not recorded", async () => {
    expect(await statusAt("2026-11-26T12:00:00Z", { transcript_ids: ["t1"] })).toBe("NONE");
    expect(await statusAt("2026-11-26T12:00:00Z", { not_recorded: true })).toBe("NONE");
  });

  it("compares moments, whatever offset the engine wrote", async () => {
    const shifted = { startsAt: "2026-11-26T09:00:00+01:00", endsAt: "2026-11-26T10:30:00+01:00" };
    expect(await statusAt("2026-11-26T09:29:59Z", { date: shifted.startsAt }, shifted)).toBe("SCHEDULED");
    expect(await statusAt("2026-11-26T09:30:00Z", { date: shifted.startsAt }, shifted)).toBe("MISSED");
  });

  it("follows a local edit over the calendar", async () => {
    expect(await statusAt("2026-11-26T12:00:00Z", { date: "2026-11-27T08:00:00Z", end_override: "2026-11-27T09:30:00Z" })).toBe("SCHEDULED");
  });

  it("is not 'Scheduled' for a lesson that has its transcript", async () => {
    const added = { date: "2026-11-26T09:40:00Z", event_ids: [], transcript_ids: ["t1"] };
    expect(await statusAt("2026-11-26T09:42:00Z", { ...added, transcript_ids: [] })).toBe("SCHEDULED");
    expect(await statusAt("2026-11-26T09:42:00Z", added)).toBe("NONE");
  });

  it("is not missed while its audio is being saved", async () => {
    expect(await statusAt("2026-11-26T09:32:00Z", {}, {}, false, "EXPORTING")).toBe("EXPORTING");
  });

  it("says when it is being recorded, excluded or undated", async () => {
    expect(await statusAt("2026-11-26T08:30:00Z", {}, {}, true)).toBe("RECORDING");
    expect(await statusAt("2026-11-26T08:30:00Z", {}, { eligibility: "CANCELLED" })).toBe("CANCELLED");
    expect(await statusAt("2026-11-26T08:30:00Z", { date: null, event_ids: [] })).toBe("NONE");
  });
});

describe("transcript search", () => {
  const segments = [{ text: "La società per azioni è una società di capitali." }, { text: "Nothing here." }, { text: "Società semplice" }];

  it("ignores case and accents, and maps offsets back to the original text", () => {
    const matches = findMatches(segments, "SOCIETA");
    expect(matches).toEqual([
      { segment: 0, start: 3, end: 10 },
      { segment: 0, start: 28, end: 35 },
      { segment: 2, start: 0, end: 7 },
    ]);
    expect(segments[0]?.text.slice(3, 10)).toBe("società");
  });

  it("needs two characters before it searches", () => {
    expect(findMatches(segments, " a ")).toEqual([]);
  });

  it("steps through matches with wrap-around", () => {
    expect(stepMatch(-1, 3, 1)).toBe(0);
    expect(stepMatch(-1, 3, -1)).toBe(2);
    expect(stepMatch(2, 3, 1)).toBe(0);
    expect(stepMatch(0, 3, -1)).toBe(2);
    expect(stepMatch(0, 0, 1)).toBe(-1);
  });

  it("splits a segment into plain and highlighted parts", () => {
    const matches = findMatches(segments, "società");
    expect(highlightParts(segments[0]?.text ?? "", matches, 0)).toEqual([
      { text: "La ", match: null },
      { text: "società", match: 0 },
      { text: " per azioni è una ", match: null },
      { text: "società", match: 1 },
      { text: " di capitali.", match: null },
    ]);
    expect(highlightParts("Nothing here.", matches, 1)).toEqual([{ text: "Nothing here.", match: null }]);
  });

  it("finds the segment playing at a position", () => {
    const timed = [{ start_seconds: 0 }, { start_seconds: 21 }, { start_seconds: 48 }];
    expect(activeSegment(timed, 0)).toBe(0);
    expect(activeSegment(timed, 30)).toBe(1);
    expect(activeSegment(timed, 500)).toBe(2);
    expect(activeSegment([], 10)).toBe(-1);
    // Header lines and plain text have no timestamp: they never play and never stop the scan.
    expect(activeSegment([{ start_seconds: null }, { start_seconds: 5 }, { start_seconds: 12 }], 6)).toBe(1);
  });
});

describe("transcript text", () => {
  it("parses the lines MyNotes writes (asr.write_transcript_text)", () => {
    const text = [
      "Timestamp indicativi. Trascrizione automatica.",
      "[00:00:05–00:00:20] professor: Good morning: today, hypothesis tests.",
      "[01:02:03–01:02:09] UNKNOWN [passaggio incerto]: maybe a question",
      "",
    ].join("\r\n");
    expect(parseTranscript(text)).toEqual([
      { start_seconds: null, end_seconds: null, speaker: null, text: "Timestamp indicativi. Trascrizione automatica.", uncertain: false },
      { start_seconds: 5, end_seconds: 20, speaker: "professor", text: "Good morning: today, hypothesis tests.", uncertain: false },
      { start_seconds: 3723, end_seconds: 3729, speaker: null, text: "maybe a question", uncertain: true },
    ]);
  });

  it("keeps a plain TXT transcript as untimed lines that search still finds", () => {
    const segments = parseTranscript("Prima riga della lezione.\n\n  Seconda riga: la società.  \n");
    expect(segments.map((segment) => [segment.start_seconds, segment.text])).toEqual([
      [null, "Prima riga della lezione."],
      [null, "Seconda riga: la società."],
    ]);
    expect(findMatches(segments, "societa")).toEqual([{ segment: 1, start: 17, end: 24 }]);
    expect(parseTranscript("")).toEqual([]);
  });
});

describe("audio player", () => {
  it("plays, skips 15 s within bounds and changes speed", () => {
    let state = initialPlayer(100);
    state = playerReducer(state, { type: "toggle" });
    expect(state.playing).toBe(true);
    state = playerReducer(state, { type: "skip", by: -15 });
    expect(state.position).toBe(0);
    state = playerReducer(state, { type: "seek", to: 95 });
    state = playerReducer(state, { type: "skip", by: 15 });
    expect(state.position).toBe(100);
    state = playerReducer(state, { type: "rate", rate: 1.5 });
    expect(state.rate).toBe(1.5);
  });

  it("stops at the end and restarts from the top", () => {
    let state = playerReducer(initialPlayer(60), { type: "toggle" });
    state = playerReducer(state, { type: "tick", position: 61 });
    expect(state).toMatchObject({ position: 60, playing: false });
    state = playerReducer(state, { type: "toggle" });
    expect(state).toMatchObject({ position: 0, playing: true });
  });

  it("maps Space and the arrow keys, and leaves fields and buttons alone", () => {
    expect(playerKey(" ")).toEqual({ type: "toggle" });
    expect(playerKey("ArrowLeft")).toEqual({ type: "skip", by: -15 });
    expect(playerKey("ArrowRight")).toEqual({ type: "skip", by: 15 });
    expect(playerKey("a")).toBeNull();
    const input = document.createElement("input");
    const button = document.createElement("button");
    expect(keyBelongsToControl(input, "ArrowLeft")).toBe(true);
    expect(keyBelongsToControl(button, " ")).toBe(true);
    expect(keyBelongsToControl(button, "ArrowLeft")).toBe(false);
    expect(keyBelongsToControl(document.body, " ")).toBe(false);
  });
});
