import { describe, expect, it, vi } from "vitest";

import type { Job } from "../../rpc";
import { WELCOME_STEPS } from "../../state/routes";
import {
  AUTO_ADVANCE_MS,
  DEFAULT_STYLE,
  EMPTY_RECORD,
  LOGIN_TIMEOUT_MS,
  NETWORK_WAIT_SECONDS,
  NO_BACKEND,
  STEPS,
  applySaved,
  backgroundText,
  calendarProblem,
  continueWith,
  coursePayload,
  defaultCourse,
  defaultPeriod,
  draftChecklist,
  isRecordShortcut,
  keyIntent,
  markStep,
  megabytes,
  micPhase,
  mustWait,
  nextStepId,
  pendingOps,
  prevStepId,
  readySummary,
  redirectFor,
  resumeRecord,
  resumeStep,
  segmentStates,
  setupView,
  shouldOpenOnboarding,
  signInPhase,
  startCourse,
  startingFrom,
  stepState,
  validateCalendarUrl,
  validateCourse,
  type BackendProgress,
  type OnboardingRecord,
  type SetupDetail,
  type StepId,
} from "./model";

const labels = { goalLabel: (goal: string) => goal, goalsPrefix: "Goals:" };
const statistics = { ...defaultCourse("en"), name: "Statistics" };

function through(step: StepId, base: OnboardingRecord = EMPTY_RECORD): OnboardingRecord {
  let record: OnboardingRecord = { ...base, language: "en", provider: "claude", studies: { background: "Economics", goals: [] }, course: statistics, style: DEFAULT_STYLE };
  for (const id of WELCOME_STEPS) {
    if (id === step) break;
    record = markStep(record, id, "done");
  }
  return record;
}

const status = (patch: Partial<SetupDetail>): SetupDetail => ({
  state: "running",
  stage: "components",
  phase: "download",
  title: "LibreOffice",
  bytesDone: 212_000_000,
  bytesTotal: 300_000_000,
  lastDataAt: "2026-11-26T09:41:56Z",
  reason: null,
  overallDone: 624_000_000,
  overallTotal: 1_006_000_000,
  components: [],
  ...patch,
});
const NOW = new Date("2026-11-26T09:42:00Z");

describe("step machine", () => {
  it("lists the 14 steps in route order, three segments, words not numbers", () => {
    expect(STEPS.map((step) => step.id)).toEqual([...WELCOME_STEPS]);
    expect(STEPS.filter((step) => step.required).map((step) => step.id)).toEqual(["language", "assistant", "privacy", "course", "style", "files", "word"]);
  });

  it("moves forward and back through every step", () => {
    WELCOME_STEPS.forEach((id, index) => {
      expect(nextStepId(id, { course: statistics })).toBe(WELCOME_STEPS[index + 1] ?? null);
      expect(prevStepId(id, { course: statistics })).toBe(index === 0 ? null : WELCOME_STEPS[index - 1]);
    });
  });

  it("only skippable steps can be skipped", () => {
    for (const step of STEPS) {
      const marked = markStep(EMPTY_RECORD, step.id, "skipped");
      expect(marked.marks[step.id]).toBe(step.skippable ? "skipped" : undefined);
    }
    expect(STEPS.filter((step) => step.skippable).map((step) => step.id)).toEqual(["sign-in", "studies", "schedule", "microphone", "automatic", "first-notes"]);
  });

  it("marking twice keeps the same object", () => {
    const once = markStep(EMPTY_RECORD, "language", "done");
    expect(markStep(once, "language", "done")).toBe(once);
  });

  it("segments light up in order and all finish on the last step", () => {
    expect(segmentStates("language")).toEqual({ setup: "current", course: "upcoming", recording: "upcoming" });
    expect(segmentStates("style")).toEqual({ setup: "done", course: "current", recording: "upcoming" });
    expect(segmentStates("microphone")).toEqual({ setup: "done", course: "done", recording: "current" });
    expect(segmentStates("ready")).toEqual({ setup: "done", course: "done", recording: "done" });
  });
});

describe("resume", () => {
  it("opens the first step on a fresh install", () => {
    expect(resumeStep(EMPTY_RECORD, NO_BACKEND)).toBe("language");
    expect(shouldOpenOnboarding(EMPTY_RECORD, NO_BACKEND)).toBe(true);
  });

  it("opens the first incomplete required step, even past skipped optional ones", () => {
    const afterAssistant = markStep(markStep(EMPTY_RECORD, "language", "done"), "assistant", "done");
    expect(resumeStep(afterAssistant, NO_BACKEND)).toBe("privacy");
    const skippedSignIn = markStep(afterAssistant, "sign-in", "skipped");
    expect(resumeStep(skippedSignIn, NO_BACKEND)).toBe("privacy");
    const studiesSkipped = markStep(markStep(skippedSignIn, "privacy", "done"), "studies", "skipped");
    expect(resumeStep(studiesSkipped, NO_BACKEND)).toBe("course");
  });

  it("goes back to an earlier required step left open", () => {
    const gap = markStep(markStep(markStep(EMPTY_RECORD, "language", "done"), "assistant", "done"), "course", "done");
    expect(resumeStep(gap, NO_BACKEND)).toBe("privacy");
  });

  it("continues after the furthest visited step once required ones are done", () => {
    expect(resumeStep(through("schedule"), NO_BACKEND)).toBe("schedule");
    const skipped = markStep(through("schedule"), "schedule", "skipped");
    expect(resumeStep(skipped, NO_BACKEND)).toBe("microphone");
    expect(resumeStep(markStep(through("ready"), "ready", "done"), NO_BACKEND)).toBe("ready");
  });

  it("reads completion from config groups and doctor", () => {
    const backend: BackendProgress = { complete: false, completedGroups: ["providers", "courses", "style", "paths"], agentReady: true };
    expect(stepState(EMPTY_RECORD, backend, "assistant")).toBe("done");
    expect(stepState(EMPTY_RECORD, backend, "sign-in")).toBe("done");
    expect(stepState(EMPTY_RECORD, backend, "privacy")).toBe("todo");
    const local = markStep(EMPTY_RECORD, "language", "done");
    expect(resumeStep(local, backend)).toBe("privacy");
  });

  it("an existing install is complete: launch stays on Today", () => {
    const backend: BackendProgress = { complete: true, completedGroups: [], agentReady: false };
    expect(shouldOpenOnboarding(EMPTY_RECORD, backend)).toBe(false);
    expect(stepState(EMPTY_RECORD, backend, "files")).toBe("done");
  });

  it("a finished record never resumes", () => {
    const done = { ...through("ready"), finished: true };
    expect(resumeStep(done, NO_BACKEND)).toBeNull();
    expect(shouldOpenOnboarding(done, NO_BACKEND)).toBe(false);
  });

  it("redirects deep links that miss their prerequisites", () => {
    expect(redirectFor("sign-in", EMPTY_RECORD, NO_BACKEND, false)).toBe("language");
    expect(redirectFor("style", through("course"), NO_BACKEND, false)).toBeNull();
    expect(redirectFor("style", EMPTY_RECORD, NO_BACKEND, true)).toBe("files");
    expect(redirectFor("files", { ...EMPTY_RECORD, provider: "claude" }, NO_BACKEND, false)).toBe("language");
    expect(redirectFor("files", EMPTY_RECORD, NO_BACKEND, true)).toBeNull();
    expect(redirectFor("language", EMPTY_RECORD, NO_BACKEND, false)).toBeNull();
  });
});

describe("draft queue", () => {
  it("queues nothing before answers are final", () => {
    expect(pendingOps(EMPTY_RECORD, labels)).toEqual([]);
    expect(pendingOps({ ...EMPTY_RECORD, language: "it" }, labels)).toEqual([]);
  });

  it("saves language, profile and course in order, each once", () => {
    let record = markStep(through("files"), "studies", "done");
    record = { ...record, studies: { background: "Economics, second year", goals: ["exam"] } };
    const ops = pendingOps(record, labels);
    expect(ops.map((op) => op.id)).toEqual(["language", "profile", "course"]);
    const [language, profile, course] = ops;
    expect(profile).toMatchObject({ background: "Economics, second year\n\nGoals: exam." });
    expect(course).toMatchObject({ mode: "add", code: null });
    record = applySaved(record, language!);
    record = applySaved(record, profile!);
    record = applySaved(record, course!, "STAT");
    expect(record.courseCode).toBe("STAT");
    expect(pendingOps(record, labels)).toEqual([]);
  });

  it("a skipped profile still acknowledges the step (profile --skip)", () => {
    const record = markStep(through("course"), "studies", "skipped");
    expect(pendingOps(record, labels).find((op) => op.id === "profile")).toMatchObject({ background: null });
  });

  it("waits for the style before adding the course", () => {
    const record = markStep(through("style"), "course", "done");
    expect(pendingOps(record, labels).map((op) => op.id)).not.toContain("course");
  });

  it("an answer changed after saving becomes an edit", () => {
    let record = through("files");
    const course = pendingOps(record, labels).find((op) => op.id === "course");
    record = applySaved(record, course!, "STAT");
    record = { ...record, style: { ...DEFAULT_STYLE, detail: "detailed" } };
    expect(pendingOps(record, labels).find((op) => op.id === "course")).toMatchObject({ mode: "edit", code: "STAT" });
  });

  it("lets go of what was saved when the window opens again, and keeps what was not", () => {
    const answers: OnboardingRecord = { ...through("files"), folder: { path: "/srv/Stat", reviewFirst: true } };
    expect(resumeRecord(answers)).toEqual(answers);
    const saved = pendingOps(answers, labels).reduce<OnboardingRecord>((record, op) => applySaved(record, op, "STAT"), answers);
    const reopened = resumeRecord(saved);
    expect(reopened).toMatchObject({ language: null, studies: null, course: null, style: null, courseCode: "STAT", folder: answers.folder, marks: saved.marks });
    expect(pendingOps(reopened, labels)).toEqual([]);
    expect(resumeStep(reopened, NO_BACKEND)).toBe("files");
    // Half of the choices is not linked yet: they stay until the page after.
    expect(resumeRecord(markStep(saved, "files", "done")).folder).toEqual(answers.folder);
    expect(resumeRecord(markStep(markStep(saved, "files", "done"), "word", "done")).folder).toBeNull();
  });

  it("sends the style in the student's own words, and takes it back when they are gone", () => {
    const words = { note_instructions: { "style-in-my-words": "Short sentences" } };
    let record: OnboardingRecord = { ...through("files"), course: { ...statistics, anythingElse: "Many proofs" }, style: { ...DEFAULT_STYLE, ownWords: " Short sentences " } };
    const saveCourse = () => {
      const op = pendingOps(record, labels).at(-1);
      if (op?.id !== "course") throw new Error("nothing to save");
      record = applySaved(record, op, "STAT");
      return op;
    };
    expect(saveCourse().payload).toMatchObject({ contextAnswer: "Many proofs", settingsJson: { preferences: words } });
    record = { ...record, course: statistics, style: DEFAULT_STYLE };
    expect(saveCourse()).toMatchObject({ mode: "edit", payload: { contextAnswer: "", settingsJson: { preferences: { note_instructions: { "style-in-my-words": "" } } } } });
    expect(pendingOps(record, labels).map((op) => op.id)).not.toContain("course");
    // Never there: nothing to take back, and nobody else's words are touched.
    const none = pendingOps(through("files"), labels).at(-1);
    expect(none).toMatchObject({ id: "course" });
    expect(JSON.stringify(none)).not.toMatch(/preferences|contextAnswer/);
  });

  it("starts a course from the languages and the style of the one added last", () => {
    expect(startingFrom(null, "it")).toEqual({ course: defaultCourse("it"), style: DEFAULT_STYLE, from: null });
    const config = {
      onboarding: { status: "complete", completed_groups: [] },
      style: { profile: { question_count: 3, recap: false } },
      courses: [
        { code: "STAT", name: "Statistics", languages: { lesson: "de", notes: "en" } },
        { code: "LAW", name: "Law", kind: "cases", context: "Read the cases", languages: { lesson: "it", notes: "it" }, style: { writing_style: "concise", list_density: "prose_first", image_policy: "none", image_limit: null, recap_language: "en" }, preferences: { note_instructions: { "style-in-my-words": "No lists" } } },
      ],
    };
    expect(startingFrom(config, "en")).toEqual({
      // What the course is like is its own.
      course: { ...defaultCourse("en"), lectureLanguage: "it", notesLanguage: "it" },
      style: { ...DEFAULT_STYLE, detail: "concise", layout: "prose", images: "none", recap: false, recapLanguage: "en", questions: 3, ownWords: "No lists" },
      from: "Law",
    });
    expect(startingFrom(config, "en", "LAW").from).toBe("Statistics");
  });

  it("goes on with a course that was there without saving anything, and starts another from nothing", () => {
    const added = applySaved(through("ready"), pendingOps(through("ready"), labels).at(-1)!, "STAT");
    const other = continueWith({ ...added, folder: { path: "/srv/Stat", reviewFirst: false } }, "MICRO");
    expect(other).toMatchObject({ courseCode: "MICRO", course: null, style: null, folder: null });
    expect(other.marks.files).toBeUndefined();
    expect(pendingOps(other, labels).map((op) => op.id)).not.toContain("course");
    const another = markStep(markStep({ ...startCourse(added, { ...statistics, name: "Law" }), style: DEFAULT_STYLE }, "course", "done"), "style", "done");
    expect(pendingOps(another, labels).at(-1)).toMatchObject({ id: "course", mode: "add", code: null });
  });

  it("does not take a course that was there already for one it added", () => {
    const record = through("files");
    const existed = applySaved(record, pendingOps(record, labels).at(-1)!, "STAT", true);
    expect(existed).toMatchObject({ courseCode: "STAT", course: null, style: null });
  });

  it("maps the style to backend fields", () => {
    const payload = coursePayload({ ...statistics, examUnknown: true, examFormat: "written", anythingElse: " Lots of proofs " }, { ...DEFAULT_STYLE, images: "none", recapLanguage: "it" });
    expect(payload.settingsJson.style).toEqual({
      writing_style: "clear_study",
      list_density: "balanced",
      image_policy: "none",
      image_limit: null,
      question_count: 5,
      recap: true,
      recap_language: "it",
    });
    expect(payload.settingsJson.assessment).toBe("");
    expect(payload.contextAnswer).toBe("Lots of proofs");
    expect(coursePayload(statistics, DEFAULT_STYLE).contextAnswer).toBeUndefined();
  });

  it("writes goals alone when there is no text", () => {
    expect(backgroundText({ background: " ", goals: ["exam", "work"] }, labels.goalLabel, "Goals:")).toBe("Goals: exam, work.");
    expect(backgroundText({ background: "Law", goals: [] }, labels.goalLabel, "Goals:")).toBe("Law");
  });

  it("lists the checklist with the running operation", () => {
    const record = through("files");
    expect(draftChecklist(record, labels, "language")).toEqual([
      { id: "language", state: "running" },
      { id: "profile", state: "waiting" },
      { id: "course", state: "waiting" },
    ]);
  });
});

describe("setup progress", () => {
  it("shows measured percent, stage bytes and data age while running", () => {
    const view = setupView(status({}), NOW);
    expect(view).toMatchObject({ phase: "running", percent: 62, stageTitle: "LibreOffice", secondsSinceData: 4 });
    expect(megabytes(view.bytesDone ?? 0)).toBe(212);
  });

  it("never invents a percent", () => {
    expect(setupView(status({ overallDone: null, overallTotal: null }), NOW).percent).toBeNull();
    // Downloads finished: the install and the test that follow cannot be measured.
    expect(setupView(status({ overallDone: 1_006_000_000 }), NOW).percent).toBeNull();
  });

  it(`switches to waiting for network after ${NETWORK_WAIT_SECONDS} s without data`, () => {
    expect(setupView(status({ lastDataAt: "2026-11-26T09:41:01Z" }), NOW).phase).toBe("running");
    expect(setupView(status({ lastDataAt: "2026-11-26T09:41:00Z" }), NOW).phase).toBe("waiting");
  });

  it("waits for the network only while a component downloads", () => {
    const silent = (patch: Partial<SetupDetail>) => setupView(status({ lastDataAt: "2026-11-26T09:30:00Z", ...patch }), NOW);
    expect(silent({ phase: "retry", bytesDone: null, bytesTotal: null })).toMatchObject({ phase: "waiting", downloading: true });
    for (const patch of [
      { phase: "prepare" },
      { phase: "verify" },
      { bytesDone: 300_000_000 },
      { stage: "starting", phase: null },
      { stage: "installation", phase: null },
      { stage: "installation", phase: "download" },
      { stage: "workspace", phase: null },
      { stage: "verification", phase: null },
    ]) {
      expect(silent(patch), JSON.stringify(patch)).toMatchObject({ phase: "running", downloading: false });
    }
  });

  it("maps failed, paused, complete and idle", () => {
    expect(setupView(status({ state: "failed", reason: "OFFLINE" }), NOW)).toMatchObject({ phase: "failed", reason: "OFFLINE" });
    expect(setupView(status({ state: "paused" }), NOW).phase).toBe("failed");
    expect(setupView(status({ state: "complete" }), NOW)).toMatchObject({ phase: "complete", percent: 100 });
    expect(setupView(status({ state: "idle" }), NOW).phase).toBe("idle");
    expect(setupView(null, NOW).phase).toBe("idle");
  });

  it("holds backend steps until setup and the queue are done", () => {
    const running = setupView(status({}), NOW);
    const complete = setupView(status({ state: "complete" }), NOW);
    expect(mustWait("course", running, 3)).toBe(false);
    expect(mustWait("files", running, 0)).toBe(true);
    expect(mustWait("files", complete, 1)).toBe(true);
    expect(mustWait("files", complete, 0)).toBe(false);
    expect(mustWait("ready", running, 0)).toBe(false);
  });
});

describe("sign-in", () => {
  it("maps each provider state", () => {
    expect(signInPhase(null, null, 0)).toBe("checking");
    for (const state of ["missing", "incompatible", "login_required", "unverified"] as const) expect(signInPhase(state, null, 0)).toBe(state);
    expect(signInPhase("ready", null, 0)).toBe("ready");
    expect(signInPhase("something_new", null, 0)).toBe("login_required");
  });

  it("waits while the browser sign-in runs, then times out after 5 minutes", () => {
    expect(signInPhase("login_required", 1000, 1000 + LOGIN_TIMEOUT_MS - 1)).toBe("waiting");
    expect(signInPhase("login_required", 1000, 1000 + LOGIN_TIMEOUT_MS)).toBe("timeout");
    expect(signInPhase("ready", 1000, 1000 + LOGIN_TIMEOUT_MS)).toBe("ready");
    expect(AUTO_ADVANCE_MS).toBe(800);
  });
});

describe("validation", () => {
  it("requires a course name of reasonable length", () => {
    expect(validateCourse(defaultCourse("en"))).toEqual({ name: "required" });
    expect(validateCourse({ ...statistics, name: "   " })).toEqual({ name: "required" });
    expect(validateCourse({ ...statistics, name: "x".repeat(81) })).toEqual({ name: "tooLong" });
    expect(validateCourse(statistics)).toEqual({});
  });

  it("accepts only HTTPS or webcal calendar links without credentials", () => {
    expect(validateCalendarUrl("")).toBe("empty");
    expect(validateCalendarUrl("not a link")).toBe("invalid");
    expect(validateCalendarUrl("http://example.org/a.ics")).toBe("scheme");
    expect(validateCalendarUrl("https://user:secret@example.org/a.ics")).toBe("credentials");
    expect(validateCalendarUrl("webcal://example.org/a.ics")).toBeNull();
    expect(validateCalendarUrl(" https://calendar.google.com/calendar/ical/x/private-y/basic.ics ")).toBeNull();
  });

  it("maps calendar codes to one fix, unknown codes to retry", () => {
    expect(calendarProblem("GOOGLE_FEED_UNAVAILABLE")).toEqual({ code: "GOOGLE_FEED_UNAVAILABLE", fix: "showGuide" });
    expect(calendarProblem("NETWORK_ERROR").fix).toBe("retry");
    expect(calendarProblem("INVALID_URL").fix).toBe("editLink");
    expect(calendarProblem("NEW_CODE")).toEqual({ code: "INTERNAL_ERROR", fix: "retry" });
  });

  it("proposes a period to the end of the semester", () => {
    expect(defaultPeriod(new Date(2026, 10, 26))).toEqual({ start: "2026-11-26", end: "2027-01-31" });
    expect(defaultPeriod(new Date(2027, 2, 2))).toEqual({ start: "2027-03-02", end: "2027-07-31" });
  });
});

describe("microphone, shortcut and first notes", () => {
  const base = { permission: "AUTHORIZED", requested: true, current: null, exporting: false, sessions: [], requestedAt: Date.parse("2026-11-26T09:40:00Z"), now: Date.parse("2026-11-26T09:40:05Z") };

  it("explains first, then records, saves and offers playback", () => {
    expect(micPhase({ ...base, requested: false }).phase).toBe("intro");
    expect(micPhase(base).phase).toBe("starting");
    expect(micPhase({ ...base, current: { id: "t", status: "RECORDING", isTest: true, actualStart: "2026-11-26T09:40:02Z" } })).toEqual({
      phase: "recording",
      audio: null,
      startedAt: "2026-11-26T09:40:02Z",
    });
    expect(micPhase({ ...base, exporting: true }).phase).toBe("saving");
    const sessions = [{ id: "t", status: "COMPLETED", isTest: true, outputPath: "/tmp/test.m4a", actualStart: "2026-11-26T09:40:02Z" }];
    expect(micPhase({ ...base, sessions })).toMatchObject({ phase: "recorded", audio: "/tmp/test.m4a" });
  });

  it("never takes an earlier test for one that did not start", () => {
    const before = [{ id: "t0", status: "COMPLETED", isTest: true, outputPath: "/tmp/before.m4a", actualStart: "2026-11-26T09:38:40Z" }];
    expect(micPhase({ ...base, sessions: before }).phase).toBe("starting");
    expect(micPhase({ ...base, sessions: before, now: Date.parse("2026-11-26T09:42:00Z") })).toEqual({ phase: "late", audio: null, startedAt: null });
    // Without a new request, the last one can still be heard.
    expect(micPhase({ ...base, sessions: before, requestedAt: null })).toMatchObject({ phase: "recorded", audio: "/tmp/before.m4a" });
  });

  it("says at once why a test failed, and not why an earlier one did", () => {
    // A Windows computer without a microphone: the page waited a minute and a half, then only said to try again.
    const failure = { code: "RECORDING_NO_SOUND", message: "Dal microfono non è arrivato alcun suono.", audioSaved: false };
    const sessions = [{ id: "t", status: "FAILED", isTest: true, actualStart: "2026-11-26T09:40:02Z", failure }];
    expect(micPhase({ ...base, sessions })).toEqual({ phase: "late", audio: null, startedAt: null, failure });
    expect(micPhase({ ...base, sessions, requestedAt: Date.parse("2026-11-26T09:41:00Z"), now: Date.parse("2026-11-26T09:41:05Z") }).phase).toBe("starting");
  });

  it("ignores ordinary recordings and shows the denied state first", () => {
    const sessions = [{ id: "r", status: "COMPLETED", isTest: false, outputPath: "/tmp/lesson.m4a", actualStart: "2026-11-26T09:40:02Z" }];
    expect(micPhase({ ...base, sessions }).phase).toBe("starting");
    expect(micPhase({ ...base, permission: "DENIED", sessions }).phase).toBe("denied");
  });

  it("detects the record keys by physical key, with ⌘ on a Mac only", () => {
    const platform = vi.spyOn(navigator, "platform", "get");
    for (const [system, metaKey] of [["MacIntel", true], ["Win32", false]] as const) {
      platform.mockReturnValue(system);
      const keys = { altKey: true, shiftKey: true, ctrlKey: false, metaKey, code: "KeyR" };
      expect(isRecordShortcut(keys)).toBe(true);
      for (const other of [{ shiftKey: false }, { ctrlKey: true }, { metaKey: !metaKey }, { code: "KeyT" }]) expect(isRecordShortcut({ ...keys, ...other })).toBe(false);
    }
    platform.mockRestore();
  });

  it("summarizes done and finish-later steps", () => {
    const record = markStep(markStep(through("schedule"), "schedule", "skipped"), "sign-in", "done");
    const summary = readySummary(record, NO_BACKEND, null);
    expect(summary.find((item) => item.step === "files")?.state).toBe("done");
    expect(summary.find((item) => item.step === "schedule")?.state).toBe("later");
    expect(summary.find((item) => item.step === "microphone")?.state).toBe("later");
  });

  it("calls the first notes done only once they are written", () => {
    const record = through("ready");
    const job = (change: Partial<Job>): Job => ({ jobId: "job-1", kind: "lesson", state: "running", startedAt: "2026-11-26T09:42:00Z", lectureIds: ["STAT-L01"], ...change });
    const state = (first: Job | null) => readySummary(record, NO_BACKEND, first).find((item) => item.step === "first-notes")?.state;
    expect(state(job({ stage: "GENERATING" }))).toBe("running");
    expect(state(job({ state: "succeeded", result: { status: "COMPLETED" } }))).toBe("done");
    expect(state(job({ state: "succeeded", result: { status: "COMPLETED_WITH_WARNINGS" } }))).toBe("done");
    expect(state(job({ state: "failed", result: { status: "PAUSED_QUOTA" } }))).toBe("later");
    // Opened again on another day: that job is no longer listed, the step stays done.
    expect(state(null)).toBe("done");
  });
});

describe("keyboard", () => {
  const body = { tagName: "BODY", insideDialog: false };

  it("Enter runs the primary action outside controls", () => {
    expect(keyIntent("Enter", body, { defaultPrevented: false, escapeBack: true })).toBe("primary");
    expect(keyIntent("Enter", { tagName: "BUTTON", insideDialog: false }, { defaultPrevented: false, escapeBack: true })).toBeNull();
    expect(keyIntent("Enter", { tagName: "TEXTAREA", insideDialog: false }, { defaultPrevented: false, escapeBack: true })).toBeNull();
    expect(keyIntent("Enter", body, { defaultPrevented: true, escapeBack: true })).toBeNull();
    expect(keyIntent("Enter", body, { defaultPrevented: false, escapeBack: true, composing: true })).toBeNull();
  });

  it("Esc goes back only where safe", () => {
    expect(keyIntent("Escape", body, { defaultPrevented: false, escapeBack: true })).toBe("back");
    expect(keyIntent("Escape", body, { defaultPrevented: false, escapeBack: false })).toBeNull();
    expect(keyIntent("Escape", { tagName: "INPUT", value: "Stat", insideDialog: false }, { defaultPrevented: false, escapeBack: true })).toBeNull();
    expect(keyIntent("Escape", { tagName: "INPUT", value: "", insideDialog: false }, { defaultPrevented: false, escapeBack: true })).toBe("back");
    expect(keyIntent("Escape", { tagName: "DIV", insideDialog: true }, { defaultPrevented: false, escapeBack: true })).toBeNull();
    expect(keyIntent("Tab", body, { defaultPrevented: false, escapeBack: true })).toBeNull();
  });
});
