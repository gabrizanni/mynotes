/**
 * Onboarding view-model (UX-SPEC §2): pure functions only, no React, no RPC.
 *
 * - Step machine: 14 named steps in order, grouped in three header segments.
 * - Record: the app's own `onboarding.json` (answers kept as a draft, step marks, what was saved).
 * - Draft queue: answers are saved in order once the `mynotes` command exists.
 * - Resume: the first incomplete required step, else where the student left off.
 * - Validation and small mappers for setup progress, sign-in, calendars and imports.
 * What the pages about the files decide is in files.ts.
 */
import { isMac } from "../../app/platform";
import { isLang, type Lang } from "../../i18n/lang";
import type { Config, Job } from "../../rpc";
import { ownStyle, ownStylePreferences } from "../../rpc/courses";
import type { RecordingFailure } from "../../rpc/recorder";
import { NEW_COURSE_STEPS, WELCOME_STEPS, type NewCourseStep, type WelcomeStep } from "../../state/routes";
import { outcomeOf } from "../lesson/generate/model";
import type { FilesDraft } from "./files";

export type StepId = WelcomeStep;
export type Segment = "setup" | "course" | "recording";

export const PROVIDERS = ["claude", "codex", "agy"] as const;
export type Provider = (typeof PROVIDERS)[number];

export function isProvider(value: unknown): value is Provider {
  return typeof value === "string" && (PROVIDERS as readonly string[]).includes(value);
}

export interface StepSpec {
  id: StepId;
  segment: Segment;
  /** Resume opens the first required step that is not done. */
  required: boolean;
  /** Offers Skip / Do this later / Not now; skipped steps become "Finish later". */
  skippable: boolean;
  /** Needs the installed `mynotes` command and every drafted answer saved first. */
  needsBackend: boolean;
}

export const STEPS: readonly StepSpec[] = [
  { id: "language", segment: "setup", required: true, skippable: false, needsBackend: false },
  { id: "assistant", segment: "setup", required: true, skippable: false, needsBackend: false },
  { id: "sign-in", segment: "setup", required: false, skippable: true, needsBackend: false },
  { id: "privacy", segment: "setup", required: true, skippable: false, needsBackend: false },
  { id: "studies", segment: "course", required: false, skippable: true, needsBackend: false },
  { id: "course", segment: "course", required: true, skippable: false, needsBackend: false },
  { id: "style", segment: "course", required: true, skippable: false, needsBackend: false },
  { id: "files", segment: "course", required: true, skippable: false, needsBackend: true },
  { id: "word", segment: "course", required: true, skippable: false, needsBackend: true },
  { id: "schedule", segment: "recording", required: false, skippable: true, needsBackend: true },
  { id: "microphone", segment: "recording", required: false, skippable: true, needsBackend: true },
  { id: "automatic", segment: "recording", required: false, skippable: true, needsBackend: true },
  { id: "first-notes", segment: "recording", required: false, skippable: true, needsBackend: true },
  { id: "ready", segment: "recording", required: false, skippable: false, needsBackend: false },
];

export const SEGMENTS: readonly Segment[] = ["setup", "course", "recording"];

export function stepSpec(id: StepId): StepSpec {
  const spec = STEPS.find((step) => step.id === id);
  if (!spec) throw new Error(`Unknown onboarding step ${id}`);
  return spec;
}

export function stepIndex(id: StepId): number {
  return WELCOME_STEPS.indexOf(id);
}

/** The style is asked for the course being added: one that was there already has its own. */
const asked = (record: Pick<OnboardingRecord, "course">) => (id: StepId) => id !== "style" || record.course !== null;

export function nextStepId(id: StepId, record: Pick<OnboardingRecord, "course">): StepId | null {
  return WELCOME_STEPS.slice(stepIndex(id) + 1).find(asked(record)) ?? null;
}

export function prevStepId(id: StepId, record: Pick<OnboardingRecord, "course">): StepId | null {
  return WELCOME_STEPS.slice(0, stepIndex(id)).findLast(asked(record)) ?? null;
}

// ---------------------------------------------------------------------------------------------
// Draft answers
// ---------------------------------------------------------------------------------------------

export const GOALS = ["exam", "understanding", "exercises", "work", "personal"] as const;
export type Goal = (typeof GOALS)[number];

/** Spec labels → backend `kind` (configuration.COURSE_KINDS). */
export const COURSE_KINDS = ["theoretical", "quantitative", "cases", "programming", "mixed"] as const;
export type CourseKind = (typeof COURSE_KINDS)[number];

export const LECTURE_LANGUAGES = ["en", "it", "fr", "de", "es"] as const;
export type LectureLanguage = (typeof LECTURE_LANGUAGES)[number];

export interface StudiesDraft {
  background: string;
  goals: Goal[];
}

export interface CourseDraft {
  name: string;
  lectureLanguage: LectureLanguage;
  notesLanguage: Lang;
  kind: CourseKind;
  examFormat: string;
  examUnknown: boolean;
  hardTopics: string[];
  anythingElse: string;
}

export const DETAILS = ["concise", "clear", "detailed"] as const;
export const LAYOUTS = ["prose", "balanced", "lists"] as const;
export const IMAGE_POLICIES = ["none", "essential", "explained"] as const;
export const RECAP_LANGUAGES = ["same", "en", "it"] as const;

export interface StyleDraft {
  detail: (typeof DETAILS)[number];
  layout: (typeof LAYOUTS)[number];
  images: (typeof IMAGE_POLICIES)[number];
  /** Max images per lesson; 0 means "no limit" is not offered: the stepper runs 1–8. */
  imageLimit: number;
  recap: boolean;
  recapLanguage: (typeof RECAP_LANGUAGES)[number];
  /** Review questions per lesson, 1–5. */
  questions: number;
  /** How the student wants the notes, in their own words. */
  ownWords: string;
}

export const OWN_WORDS_MAX = 2000;
export const IMAGE_LIMIT = { min: 1, max: 8 } as const;
export const QUESTIONS = { min: 1, max: 5 } as const;
export const COURSE_NAME_MAX = 80;

export function defaultCourse(lang: Lang): CourseDraft {
  return {
    name: "",
    lectureLanguage: lang,
    notesLanguage: lang,
    kind: "mixed",
    examFormat: "",
    examUnknown: false,
    hardTopics: [],
    anythingElse: "",
  };
}

/** Backend defaults (configuration.STYLE_PROFILE_DEFAULTS): clear study notes, balanced, essential images. */
export const DEFAULT_STYLE: StyleDraft = {
  detail: "clear",
  layout: "balanced",
  images: "essential",
  imageLimit: 4,
  recap: true,
  recapLanguage: "same",
  questions: 5,
  ownWords: "",
};

export type StepMark = "done" | "skipped";
export type OpId = "language" | "profile" | "course";

/**
 * The app's own onboarding.json. Answers live here until the backend saves them, and no longer than
 * the window they were given in (`resumeRecord`): from then on the saved ones may have changed.
 * So `course` next to `courseCode` is always the course this very window added, the only one it edits.
 */
export interface OnboardingRecord {
  version: 1;
  language: Lang | null;
  provider: Provider | null;
  studies: StudiesDraft | null;
  course: CourseDraft | null;
  style: StyleDraft | null;
  marks: Partial<Record<StepId, StepMark>>;
  /** Fingerprint of the payload each operation last saved. */
  saved: Partial<Record<OpId, string>>;
  /** The course the next steps are about: the one just added, or one that was there already. */
  courseCode: string | null;
  /** What was chosen on "files" and "word", kept until it is linked so that it survives a restart. */
  folder: FilesDraft | null;
  /** Calendar connected on "Add your class schedule" (`capture.connect` source id). */
  calendar: { url: string; sourceID: string } | null;
  /** The lesson whose notes were asked for on "First notes". */
  firstLecture: string | null;
  /** When the last microphone test was requested (epoch ms), to find its recording. */
  micTestAt: number | null;
  /** Set by "Open MyNotes" on the last step: launch no longer opens onboarding. */
  finished: boolean;
}

export const EMPTY_RECORD: OnboardingRecord = {
  version: 1,
  language: null,
  provider: null,
  studies: null,
  course: null,
  style: null,
  marks: {},
  saved: {},
  courseCode: null,
  folder: null,
  calendar: null,
  firstLecture: null,
  micTestAt: null,
  finished: false,
};

export function markStep(record: OnboardingRecord, step: StepId, mark: StepMark): OnboardingRecord {
  if (mark === "skipped" && !stepSpec(step).skippable) return record;
  if (record.marks[step] === mark) return record;
  return { ...record, marks: { ...record.marks, [step]: mark } };
}

/** An answer being changed: it is saved again when Continue confirms it, not at every key. */
export function reopenStep(record: OnboardingRecord, step: StepId): OnboardingRecord {
  if (record.marks[step] === undefined) return record;
  const { [step]: _open, ...marks } = record.marks;
  return { ...record, marks };
}

/**
 * The record when the window opens again, perhaps months later. What was saved is not kept as a
 * draft: it belongs to the engine, and Courses and Settings may have changed it since.
 */
export function resumeRecord(record: OnboardingRecord): OnboardingRecord {
  return {
    ...record,
    language: record.saved.language ? null : record.language,
    studies: record.saved.profile ? null : record.studies,
    ...(record.courseCode || record.saved.course ? { course: null, style: null, folder: record.marks.word === "done" ? null : record.folder } : {}),
  };
}

const COURSE_STEPS: readonly StepId[] = ["course", "style", "files", "word", "first-notes"];

/** Another course: nothing chosen for the one before goes to it. */
export function startCourse(record: OnboardingRecord, course: CourseDraft): OnboardingRecord {
  const { course: _saved, ...saved } = record.saved;
  return { ...COURSE_STEPS.reduce(reopenStep, record), saved, course, style: null, courseCode: null, folder: null, firstLecture: null };
}

/** Goes on with a course that was there already: nothing about it is written. */
export function continueWith(record: OnboardingRecord, code: string): OnboardingRecord {
  const other = record.courseCode !== null && record.courseCode !== code;
  return { ...(other ? startCourse(record, defaultCourse("en")) : record), course: null, style: null, courseCode: code };
}

// ---------------------------------------------------------------------------------------------
// A course added later: the same pages, by themselves
// ---------------------------------------------------------------------------------------------

export function isNewCourseStep(step: StepId): step is NewCourseStep {
  return (NEW_COURSE_STEPS as readonly StepId[]).includes(step);
}

/**
 * Opened again on what was left half-written, to be confirmed page by page. Once added, a course has
 * its own page; and a lesson that waits for its course (`name`) does not get the draft of another.
 */
export function resumeNewCourse(record: OnboardingRecord, step: StepId, name = ""): OnboardingRecord {
  if (step !== "course") return record;
  const other = name !== "" && record.course !== null && record.course.name !== name;
  return other || record.courseCode || record.saved.course ? EMPTY_RECORD : COURSE_STEPS.reduce(reopenStep, record);
}

/** Null shows the page. The course is added after "style": the files need it. */
export function newCourseRedirect(step: StepId, record: OnboardingRecord): StepId | null {
  if (step === "course") return null;
  if (record.courseCode) return step === "style" && !record.course ? "files" : null;
  if (!record.course || record.marks.course !== "done") return "course";
  return step !== "style" && record.marks.style !== "done" ? "style" : null;
}

/** Whether leaving now would lose something the student chose. */
export function hasDraft({ course, style, courseCode, folder }: OnboardingRecord): boolean {
  if (!courseCode) return course !== null || style !== null;
  return Boolean(folder && (folder.path || folder.recordings || folder.notes || folder.word || folder.reviewFirst));
}

// ---------------------------------------------------------------------------------------------
// Backend progress (config show, doctor) and resume
// ---------------------------------------------------------------------------------------------

export interface BackendProgress {
  /** `config.onboarding.status === "complete"` (an existing MyNotes install). */
  complete: boolean;
  /** `onboarding.completed_groups`: personal · paths · courses · style · providers. */
  completedGroups: readonly string[];
  /** `doctor --json` checks.agent.status === "ready". */
  agentReady: boolean;
}

export const NO_BACKEND: BackendProgress = { complete: false, completedGroups: [], agentReady: false };

const GROUP_FOR_STEP: Partial<Record<StepId, string>> = {
  assistant: "providers",
  studies: "personal",
  course: "courses",
  style: "style",
  files: "paths",
  word: "paths",
};

export type StepState = "done" | "skipped" | "todo";

export function stepState(record: OnboardingRecord, backend: BackendProgress, step: StepId): StepState {
  const mark = record.marks[step];
  if (mark) return mark;
  const group = GROUP_FOR_STEP[step];
  if (group && backend.completedGroups.includes(group)) return "done";
  if (step === "style" && !record.course && stepState(record, backend, "course") === "done") return "done";
  if (step === "sign-in" && backend.agentReady) return "done";
  if (backend.complete && stepSpec(step).required) return "done";
  return "todo";
}

/** Where launch opens onboarding, or `null` when it is finished. */
export function resumeStep(record: OnboardingRecord, backend: BackendProgress): StepId | null {
  if (record.finished) return null;
  const firstRequired = STEPS.find((step) => step.required && stepState(record, backend, step.id) === "todo");
  if (firstRequired) return firstRequired.id;
  let furthest = -1;
  STEPS.forEach((step, index) => {
    if (record.marks[step.id]) furthest = index;
  });
  const after = STEPS.slice(furthest + 1).find((step) => stepState(record, backend, step.id) === "todo");
  return after?.id ?? "ready";
}

/** Whether launch should leave Today and open onboarding. */
export function shouldOpenOnboarding(record: OnboardingRecord, backend: BackendProgress): boolean {
  return !record.finished && !backend.complete;
}

/** A step that cannot be shown yet redirects here (deep links, stale URLs). `null` = show it. */
export function redirectFor(step: StepId, record: OnboardingRecord, backend: BackendProgress, hasCourse: boolean): StepId | null {
  const needsProvider: readonly StepId[] = ["sign-in", "privacy"];
  const needsCourse: readonly StepId[] = ["style", "files", "word", "schedule", "first-notes"];
  if (needsProvider.includes(step) && !record.provider && !backend.complete) return resumeStep(record, backend) ?? "assistant";
  if (needsCourse.includes(step) && !record.course && !hasCourse) return resumeStep(record, backend) ?? "course";
  if (step === "style" && !record.course) return "files";
  return null;
}

export type SegmentState = "done" | "current" | "upcoming";

export function segmentStates(step: StepId): Record<Segment, SegmentState> {
  const current = SEGMENTS.indexOf(stepSpec(step).segment);
  const last = step === "ready";
  return {
    setup: segmentState(0, current, last),
    course: segmentState(1, current, last),
    recording: segmentState(2, current, last),
  };
}

function segmentState(index: number, current: number, last: boolean): SegmentState {
  if (last || index < current) return "done";
  return index === current ? "current" : "upcoming";
}

// ---------------------------------------------------------------------------------------------
// Draft queue: saved in order once the command is installed
// ---------------------------------------------------------------------------------------------

export interface CourseSettings {
  kind: CourseKind;
  languages: { lesson: LectureLanguage; notes: Lang };
  assessment: string;
  difficult_topics: string[];
  style: {
    writing_style: "concise" | "clear_study" | "detailed";
    list_density: "prose_first" | "balanced" | "list_first";
    image_policy: "none" | "essential" | "explanatory";
    image_limit: number | null;
    question_count: number;
    recap: boolean;
    recap_language: "same_as_notes" | "en" | "it";
  };
  /** Only when there are any words. */
  preferences?: ReturnType<typeof ownStylePreferences>;
}

export interface CoursePayload {
  name: string;
  notesLanguage: Lang;
  settingsJson: CourseSettings;
  /** Empty: it was there, and the student took it away. */
  contextAnswer?: string;
}

export type SaveOp =
  | { id: "language"; fingerprint: string; language: Lang }
  | { id: "profile"; fingerprint: string; background: string | null }
  | { id: "course"; fingerprint: string; mode: "add" | "edit"; code: string | null; payload: CoursePayload };

const WRITING: Record<StyleDraft["detail"], CourseSettings["style"]["writing_style"]> = { concise: "concise", clear: "clear_study", detailed: "detailed" };
const DENSITY: Record<StyleDraft["layout"], CourseSettings["style"]["list_density"]> = { prose: "prose_first", balanced: "balanced", lists: "list_first" };
const IMAGES: Record<StyleDraft["images"], CourseSettings["style"]["image_policy"]> = { none: "none", essential: "essential", explained: "explanatory" };
const RECAP: Record<StyleDraft["recapLanguage"], CourseSettings["style"]["recap_language"]> = { same: "same_as_notes", en: "en", it: "it" };

export function coursePayload(course: CourseDraft, style: StyleDraft): CoursePayload {
  const context = course.anythingElse.trim();
  return {
    name: course.name.trim(),
    notesLanguage: course.notesLanguage,
    settingsJson: {
      kind: course.kind,
      languages: { lesson: course.lectureLanguage, notes: course.notesLanguage },
      assessment: course.examUnknown ? "" : course.examFormat.trim(),
      difficult_topics: course.hardTopics,
      style: {
        writing_style: WRITING[style.detail],
        list_density: DENSITY[style.layout],
        image_policy: IMAGES[style.images],
        image_limit: style.images === "none" ? null : style.imageLimit,
        question_count: style.questions,
        recap: style.recap,
        recap_language: RECAP[style.recapLanguage],
      },
      ...(style.ownWords.trim() ? { preferences: ownStylePreferences(style.ownWords) } : {}),
    },
    ...(context ? { contextAnswer: context } : {}),
  };
}

const keyOf = <K extends string>(map: Readonly<Record<K, string>>, value: unknown): K | undefined => (Object.keys(map) as K[]).find((key) => map[key] === value);
const fieldsOf = (value: unknown): Readonly<Record<string, unknown>> => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});

/** The course added last: a new one starts from its languages and its style. */
export interface Starting {
  course: CourseDraft;
  style: StyleDraft;
  /** Whose they are; null when there is no course yet, and they are the usual ones. */
  from: string | null;
}

export function startingFrom(config: Config | null, lang: Lang, except: string | null = null): Starting {
  const last = (config?.courses ?? []).findLast((course) => course.code !== except);
  if (!last) return { course: defaultCourse(lang), style: DEFAULT_STYLE, from: null };
  const languages = fieldsOf(last.languages);
  const style = { ...fieldsOf(fieldsOf(config?.style).profile), ...fieldsOf(last.style) };
  const count = (value: unknown, { min, max }: { min: number; max: number }, usual: number) => (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : usual);
  return {
    course: {
      ...defaultCourse(lang),
      lectureLanguage: LECTURE_LANGUAGES.find((value) => value === languages.lesson) ?? lang,
      notesLanguage: langOrNull(languages.notes) ?? lang,
    },
    style: {
      detail: keyOf(WRITING, style.writing_style) ?? DEFAULT_STYLE.detail,
      layout: keyOf(DENSITY, style.list_density) ?? DEFAULT_STYLE.layout,
      images: keyOf(IMAGES, style.image_policy) ?? DEFAULT_STYLE.images,
      imageLimit: count(style.image_limit, IMAGE_LIMIT, DEFAULT_STYLE.imageLimit),
      recap: typeof style.recap === "boolean" ? style.recap : DEFAULT_STYLE.recap,
      recapLanguage: keyOf(RECAP, style.recap_language) ?? DEFAULT_STYLE.recapLanguage,
      questions: count(style.question_count, QUESTIONS, DEFAULT_STYLE.questions),
      ownWords: ownStyle(last),
    },
    from: last.name,
  };
}

/** One free-form background answer (`profile --background`), goals first in the student's words. */
export function backgroundText(studies: StudiesDraft, goalLabel: (goal: Goal) => string, goalsPrefix: string): string {
  const text = studies.background.trim();
  if (studies.goals.length === 0) return text;
  const goals = `${goalsPrefix} ${studies.goals.map(goalLabel).join(", ")}.`;
  return text ? `${text}\n\n${goals}` : goals;
}

export interface QueueLabels {
  goalLabel: (goal: Goal) => string;
  goalsPrefix: string;
}

/** Words that were saved and are gone now are sent empty: that is how the engine forgets them. */
function withoutOldWords(payload: CoursePayload, saved = ""): CoursePayload {
  const forget = payload.settingsJson.preferences === undefined && saved.includes('"preferences"');
  return {
    ...payload,
    settingsJson: { ...payload.settingsJson, ...(forget ? { preferences: ownStylePreferences("") } : {}) },
    ...(payload.contextAnswer === undefined && saved.includes('"contextAnswer"') ? { contextAnswer: "" } : {}),
  };
}

/** Operations whose answers are final and not yet saved, in the order they must run. */
export function pendingOps(record: OnboardingRecord, labels: QueueLabels): SaveOp[] {
  const ops: SaveOp[] = [];
  if (record.language && record.marks.language === "done") {
    const fingerprint = `language:${record.language}`;
    if (record.saved.language !== fingerprint) ops.push({ id: "language", fingerprint, language: record.language });
  }
  const studiesMark = record.marks.studies;
  // Done without a draft: the studies on record, left as they are.
  if (studiesMark === "skipped" || (studiesMark && record.studies)) {
    const background = studiesMark === "done" && record.studies ? backgroundText(record.studies, labels.goalLabel, labels.goalsPrefix) : null;
    const fingerprint = `profile:${background === null ? "skip" : JSON.stringify(background)}`;
    if (record.saved.profile !== fingerprint) ops.push({ id: "profile", fingerprint, background: background || null });
  }
  if (record.course && record.style && record.marks.course === "done" && record.marks.style === "done") {
    const payload = withoutOldWords(coursePayload(record.course, record.style), record.saved.course);
    const fingerprint = `course:${JSON.stringify(payload)}`;
    if (record.saved.course !== fingerprint) {
      ops.push({ id: "course", fingerprint, mode: record.courseCode ? "edit" : "add", code: record.courseCode, payload });
    }
  }
  return ops;
}

/** `existed`: a course with that name was there already, so nothing was written. */
export function applySaved(record: OnboardingRecord, op: SaveOp, courseCode?: string | null, existed = false): OnboardingRecord {
  if (existed && courseCode) return { ...continueWith(record, courseCode), saved: { ...record.saved, [op.id]: op.fingerprint } };
  return {
    ...record,
    saved: { ...record.saved, [op.id]: op.fingerprint },
    courseCode: op.id === "course" && courseCode ? courseCode : record.courseCode,
  };
}

/** Labels of the "Almost there" checklist, in queue order (done, running or waiting). */
export function draftChecklist(record: OnboardingRecord, labels: QueueLabels, running: OpId | null): Array<{ id: OpId; state: "done" | "running" | "waiting" }> {
  const pending = new Set(pendingOps(record, labels).map((op) => op.id));
  const relevant: OpId[] = [];
  if (record.marks.language === "done") relevant.push("language");
  if (record.marks.studies) relevant.push("profile");
  if (record.marks.course === "done" && record.marks.style === "done") relevant.push("course");
  return relevant.map((id) => ({ id, state: id === running ? "running" : pending.has(id) ? "waiting" : "done" }));
}

// ---------------------------------------------------------------------------------------------
// Setup progress (setup.status) → header and checklist
// ---------------------------------------------------------------------------------------------

export interface SetupComponent {
  id: string;
  title: string;
  /** waiting · running · done */
  state: string;
  bytesDone: number | null;
  bytesTotal: number | null;
}

export interface SetupDetail {
  /** idle · running · paused · failed · complete */
  state: string;
  stage: string | null;
  phase: string | null;
  title: string | null;
  bytesDone: number | null;
  bytesTotal: number | null;
  lastDataAt: string | null;
  /** Code of what stopped it; the words are in `onboarding.setup.reasons`. */
  reason: string | null;
  overallDone: number | null;
  overallTotal: number | null;
  components: SetupComponent[];
}

export type SetupPhase = "idle" | "running" | "waiting" | "failed" | "complete";

export interface SetupView {
  phase: SetupPhase;
  /** Measured share of all downloads, 0–99 while running; `null` when nothing is measured. */
  percent: number | null;
  /** installer stage: components · installation · workspace · verification · ready */
  stage: string | null;
  stageTitle: string | null;
  /** A component is downloading, or about to try again: the only time the network can keep it waiting. */
  downloading: boolean;
  bytesDone: number | null;
  bytesTotal: number | null;
  overallDone: number | null;
  overallTotal: number | null;
  secondsSinceData: number | null;
  reason: string | null;
  components: SetupComponent[];
}

/** UX-SPEC §2: after 60 s with no data while downloading, "Waiting for network". */
export const NETWORK_WAIT_SECONDS = 60;

export function setupView(status: SetupDetail | null, now: Date): SetupView {
  const base: SetupView = {
    phase: "idle",
    percent: null,
    stage: null,
    stageTitle: null,
    downloading: false,
    bytesDone: null,
    bytesTotal: null,
    overallDone: null,
    overallTotal: null,
    secondsSinceData: null,
    reason: null,
    components: [],
  };
  if (!status) return base;
  const lastData = status.lastDataAt ? Date.parse(status.lastDataAt) : Number.NaN;
  const secondsSinceData = Number.isFinite(lastData) ? Math.max(0, Math.floor((now.getTime() - lastData) / 1000)) : null;
  const measured = status.overallTotal !== null && status.overallTotal > 0 && status.overallDone !== null;
  // Unpacking, checking, installing and testing say nothing for minutes, and need no network.
  const complete = status.bytesTotal !== null && status.bytesDone !== null && status.bytesDone >= status.bytesTotal;
  const downloading = status.stage === "components" && (status.phase === "download" || status.phase === "retry") && !complete;
  const view: SetupView = {
    ...base,
    stage: status.stage,
    stageTitle: status.title,
    downloading,
    bytesDone: status.bytesDone,
    bytesTotal: status.bytesTotal,
    overallDone: status.overallDone,
    overallTotal: status.overallTotal,
    secondsSinceData,
    reason: status.reason,
    components: status.components,
  };
  switch (status.state) {
    case "complete":
      return { ...view, phase: "complete", percent: 100 };
    case "failed":
    case "paused":
      return { ...view, phase: "failed", percent: measured ? percentOf(status.overallDone ?? 0, status.overallTotal ?? 1) : null };
    case "running": {
      // Only the downloads are measured: after them a percent that stays at 99 for minutes would look stuck.
      const downloadsLeft = measured && (status.overallDone ?? 0) < (status.overallTotal ?? 0);
      const percent = downloadsLeft ? percentOf(status.overallDone ?? 0, status.overallTotal ?? 1) : null;
      const waiting = downloading && secondsSinceData !== null && secondsSinceData >= NETWORK_WAIT_SECONDS;
      return { ...view, phase: waiting ? "waiting" : "running", percent };
    }
    default:
      return base;
  }
}

function percentOf(done: number, total: number): number {
  return Math.min(99, Math.max(0, Math.floor((done / total) * 100)));
}

/** "212 / 300 MB" in decimal megabytes, like the download sizes in setup-components.json. */
export function megabytes(bytes: number): number {
  return Math.round(bytes / 1_000_000);
}

export function commandReady(view: SetupView): boolean {
  return view.phase === "complete";
}

/** Steps that need the backend show "Almost there" until setup and the draft queue are done. */
export function mustWait(step: StepId, view: SetupView, pending: number): boolean {
  return stepSpec(step).needsBackend && (!commandReady(view) || pending > 0);
}

// ---------------------------------------------------------------------------------------------
// Sign-in (provider.status, provider.login)
// ---------------------------------------------------------------------------------------------

export type SignInPhase = "checking" | "missing" | "incompatible" | "login_required" | "unverified" | "waiting" | "timeout" | "ready";

export const LOGIN_POLL_MS = 3000;
export const LOGIN_TIMEOUT_MS = 5 * 60_000;
export const AUTO_ADVANCE_MS = 800;

export function signInPhase(status: string | null, loginStartedAt: number | null, now: number): SignInPhase {
  if (status === null) return "checking";
  if (status === "ready") return "ready";
  if (loginStartedAt !== null) {
    if (now - loginStartedAt >= LOGIN_TIMEOUT_MS) return "timeout";
    if (status === "login_required" || status === "unverified") return "waiting";
  }
  if (status === "missing" || status === "incompatible" || status === "unverified" || status === "login_required") return status;
  return "login_required";
}

// ---------------------------------------------------------------------------------------------
// Course form and calendar link validation
// ---------------------------------------------------------------------------------------------

export interface CourseErrors {
  name?: "required" | "tooLong" | "taken";
}

/** `sameName`: another course is called like this one already (rpc/courses.ts `courseNamed`). */
export function validateCourse(course: Pick<CourseDraft, "name">, sameName = false): CourseErrors {
  const name = course.name.trim();
  if (!name) return { name: "required" };
  if (name.length > COURSE_NAME_MAX) return { name: "tooLong" };
  if (sameName) return { name: "taken" };
  return {};
}

export type CalendarUrlError = "empty" | "scheme" | "credentials" | "invalid";

/** HTTPS or webcal only, no credentials in the URL (capture_links INVALID_URL rules). */
export function validateCalendarUrl(raw: string): CalendarUrlError | null {
  const value = raw.trim();
  if (!value) return "empty";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "invalid";
  }
  if (url.protocol !== "https:" && url.protocol !== "webcal:") return "scheme";
  if (url.username || url.password) return "credentials";
  if (!url.hostname) return "invalid";
  return null;
}

/** capture_links codes → one problem and one fix (UX-SPEC §2 Errors). */
export const CALENDAR_CODES = [
  "INVALID_URL",
  "GOOGLE_MULTIPLE_CALENDARS",
  "GOOGLE_LINK_UNSUPPORTED",
  "WEBPAGE_NOT_CALENDAR",
  "GOOGLE_FEED_UNAVAILABLE",
  "ACCESS_DENIED",
  "FEED_UNAVAILABLE",
  "NETWORK_ERROR",
  "TIMEOUT",
  "TLS_ERROR",
  "INVALID_CALENDAR",
  "FEED_TOO_LARGE",
  "INSECURE_REDIRECT",
  "RECORDER_INCOMPATIBLE",
  "SOURCE_CHANGED",
  "INVALID_SOURCE",
  "INTERNAL_ERROR",
] as const;
export type CalendarCode = (typeof CALENDAR_CODES)[number];
export type CalendarFix = "editLink" | "showGuide" | "retry";

const CALENDAR_FIX: Record<CalendarCode, CalendarFix> = {
  INVALID_URL: "editLink",
  GOOGLE_MULTIPLE_CALENDARS: "showGuide",
  GOOGLE_LINK_UNSUPPORTED: "showGuide",
  WEBPAGE_NOT_CALENDAR: "showGuide",
  GOOGLE_FEED_UNAVAILABLE: "showGuide",
  ACCESS_DENIED: "showGuide",
  FEED_UNAVAILABLE: "editLink",
  NETWORK_ERROR: "retry",
  TIMEOUT: "retry",
  TLS_ERROR: "retry",
  INVALID_CALENDAR: "showGuide",
  FEED_TOO_LARGE: "editLink",
  INSECURE_REDIRECT: "editLink",
  RECORDER_INCOMPATIBLE: "retry",
  SOURCE_CHANGED: "editLink",
  INVALID_SOURCE: "editLink",
  INTERNAL_ERROR: "retry",
};

export function calendarProblem(code: string | null | undefined): { code: CalendarCode; fix: CalendarFix } {
  const known = CALENDAR_CODES.find((candidate) => candidate === code) ?? "INTERNAL_ERROR";
  return { code: known, fix: CALENDAR_FIX[known] };
}

/** Default period: today to the end of the current semester (31 Jan or 30 Jun / 31 Jul). */
export function defaultPeriod(now: Date): { start: string; end: string } {
  const year = now.getFullYear();
  const month = now.getMonth();
  const end = month >= 8 ? new Date(Date.UTC(year + 1, 0, 31)) : month <= 0 ? new Date(Date.UTC(year, 0, 31)) : new Date(Date.UTC(year, 6, 31));
  const pad = (value: number) => String(value).padStart(2, "0");
  const start = `${year}-${pad(month + 1)}-${pad(now.getDate())}`;
  return { start, end: end.toISOString().slice(0, 10) };
}

// ---------------------------------------------------------------------------------------------
// Microphone test and first notes
// ---------------------------------------------------------------------------------------------

/** `capture test` records a fixed 60 s sample (UX-SPEC §7 gap 5). */
export const MIC_TEST_SECONDS = 60;

export interface CaptureSessionLike {
  id: string;
  status: string;
  outputPath?: string | null;
  actualStart?: string | null;
  isTest?: unknown;
  failure?: RecordingFailure | null;
}

/** `late`: asked for, and nothing was recorded in time: it did not start. */
export type MicPhase = "intro" | "denied" | "starting" | "late" | "recording" | "saving" | "recorded";

/** Long enough to answer the system's question about the microphone. */
const MIC_START_MS = 90_000;

export function micPhase(input: {
  permission: string | null | undefined;
  requested: boolean;
  current: CaptureSessionLike | null | undefined;
  exporting: boolean;
  /** Oldest first (`attempts`). */
  sessions: readonly CaptureSessionLike[];
  requestedAt: number | null;
  now: number;
}): { phase: MicPhase; audio: string | null; startedAt: string | null; failure?: RecordingFailure } {
  if (input.permission === "DENIED" || input.permission === "RESTRICTED") return { phase: "denied", audio: null, startedAt: null };
  if (!input.requested) return { phase: "intro", audio: null, startedAt: null };
  const current = input.current;
  if (current && current.isTest === true && current.status === "RECORDING") return { phase: "recording", audio: null, startedAt: current.actualStart ?? null };
  if (input.exporting) return { phase: "saving", audio: null, startedAt: null };
  const tests = [...input.sessions]
    .reverse()
    .filter((session) => session.isTest === true && (input.requestedAt === null || Date.parse(session.actualStart ?? "") >= input.requestedAt - 2_000));
  const done = tests.find((session) => session.status === "COMPLETED" && session.outputPath);
  if (done?.outputPath) return { phase: "recorded", audio: done.outputPath, startedAt: done.actualStart ?? null };
  // The recorder has said why, for example that there is no microphone: nothing more to wait for.
  const failure = input.requestedAt !== null && !(current?.isTest === true) ? tests[0]?.failure : null;
  if (failure) return { phase: "late", audio: null, startedAt: null, failure };
  // The recording and a second to save it are not a start that never came.
  const late = input.requestedAt !== null && input.now - input.requestedAt > MIC_START_MS && !(current?.isTest === true);
  return { phase: late ? "late" : "starting", audio: null, startedAt: null };
}

/** ⌥⇧⌘R / Alt+Shift+R, matched on the physical key so layouts with dead keys still work. */
export function isRecordShortcut(event: { altKey: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; code: string }): boolean {
  return event.altKey && event.shiftKey && !event.ctrlKey && event.metaKey === isMac() && event.code === "KeyR";
}

// ---------------------------------------------------------------------------------------------
// "You're ready" summary
// ---------------------------------------------------------------------------------------------

export const SUMMARY_STEPS: readonly StepId[] = ["sign-in", "studies", "course", "style", "files", "word", "schedule", "microphone", "automatic", "first-notes"];

export interface SummaryItem {
  step: StepId;
  state: "done" | "running" | "later";
}

/** `firstNotes`: the job that writes them. The step is done once it started, the notes only when they are there. */
export function readySummary(record: OnboardingRecord, backend: BackendProgress, firstNotes: Job | null): SummaryItem[] {
  return SUMMARY_STEPS.map((step): SummaryItem => {
    if (stepState(record, backend, step) !== "done") return { step, state: "later" };
    if (step !== "first-notes" || !firstNotes) return { step, state: "done" };
    const outcome = outcomeOf(firstNotes)?.kind;
    return { step, state: !outcome ? "running" : outcome === "completed" || outcome === "warnings" || outcome === "unchanged" ? "done" : "later" };
  });
}

/** What Today lists under "Finish setup". Not "studies": skipping it is an answer for the engine, so it is in Settings. */
export const TODAY_SETUP: ReadonlySet<StepId> = new Set(["schedule", "microphone", "automatic"]);

// ---------------------------------------------------------------------------------------------
// Keyboard: Enter = primary action, Esc = back where safe
// ---------------------------------------------------------------------------------------------

export interface KeyTarget {
  tagName: string;
  type?: string;
  isContentEditable?: boolean;
  value?: string;
  insideDialog: boolean;
}

export type KeyIntent = "primary" | "back" | null;

/** What a window-level key press means on an onboarding step. */
export function keyIntent(key: string, target: KeyTarget, options: { defaultPrevented: boolean; escapeBack: boolean; composing?: boolean }): KeyIntent {
  if (options.defaultPrevented || options.composing) return null;
  const tag = target.tagName.toUpperCase();
  const editable = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable === true;
  if (key === "Escape") {
    if (!options.escapeBack || target.insideDialog) return null;
    if (editable && (target.value ?? "") !== "") return null;
    return "back";
  }
  if (key === "Enter") {
    // Buttons, links, text areas and selects keep their own Enter; text inputs submit the form natively.
    if (tag === "BUTTON" || tag === "A" || tag === "TEXTAREA" || tag === "SELECT" || tag === "INPUT" || target.isContentEditable) return null;
    if (target.insideDialog) return null;
    return "primary";
  }
  return null;
}

export function langOrNull(value: unknown): Lang | null {
  return isLang(value) ? value : null;
}
