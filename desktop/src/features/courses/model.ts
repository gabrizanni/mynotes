/**
 * Courses view-model (unit-tested in model.test.ts). Pure functions, no strings:
 * - `courseCards`: the course list (next lesson, "Notes updated 2 days ago · Lesson 6");
 * - `courseLessons`: the Lessons table rows with their three chips;
 * - `historyEntries` / `notesSummary`: `notes.history` backups in plain terms;
 * - `courseRecord` / `generalDraft` / `profileDraft` / `styleDraft`: the General, Profile and Style forms;
 * - `linkPreview`: `course.link --dry-run` in one sentence of counts.
 */
import type { CaptureDashboard, Config, CourseLink, Job, Library, NotesBackup, QueueStatus, StyleProfile } from "../../rpc";
import { refusalCode } from "../../rpc/errors";
import { isSelectionRole, ownStyle, ownStylePreferences, type SelectionRole } from "../../rpc/courses";
import { backendDate, courseWord, keepsNotesRecord, lectureIdOf, newestFirst, publishedNotes, type CourseWord } from "../../rpc/lessons";
import { isNotesJob, lessonNumberOf } from "../lesson/generate/model";
import { deriveLesson, type LessonChips, type LessonNotes, type LessonState } from "../lesson/model";
import { linkedWord, type LinkedWord } from "./linkedWord";

// ---------------------------------------------------------------------------------------------
// Notes history
// ---------------------------------------------------------------------------------------------

/** `20261124T105812123456Z` (utils.now_compact_utc) → Date; ISO strings pass too. */
export function parseStamp(value: string | null | undefined): Date | null {
  if (!value) return null;
  const compact = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{0,6})Z$/.exec(value);
  if (compact) {
    const [, y, mo, d, h, mi, s, fraction = ""] = compact;
    const ms = Number((fraction + "000").slice(0, 3));
    return new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), ms));
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

export type BackupKind = "publication" | "undo" | "restore" | "other";

export interface HistoryEntry {
  id: string;
  createdAt: Date | null;
  kind: BackupKind;
  /** The lesson whose publication this copy was saved before. */
  lessonNumber: number | null;
  /** Lessons the saved copy holds. */
  lessonCount: number;
}

function kindOf(reason: string | null | undefined): { kind: BackupKind; lectureId: string | null } {
  const publication = /^before ([A-Z0-9]+-L\d{1,3}) publication$/i.exec(reason ?? "");
  if (publication?.[1]) return { kind: "publication", lectureId: publication[1].toUpperCase() };
  if (/^before undo\b/i.test(reason ?? "")) return { kind: "undo", lectureId: null };
  if (/^before restore\b/i.test(reason ?? "")) return { kind: "restore", lectureId: null };
  return { kind: "other", lectureId: null };
}

/** Newest first. */
export function historyEntries(backups: readonly NotesBackup[]): HistoryEntry[] {
  return backups
    .map((backup) => {
      const { kind, lectureId } = kindOf(backup.reason);
      return {
        id: backup.backup_id,
        createdAt: parseStamp(backup.created_at),
        kind,
        lessonNumber: lectureId ? lessonNumberOf(lectureId) : null,
        lessonCount: backup.publication_state?.lessons?.length ?? 0,
      };
    })
    .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
}

export interface NotesSummary {
  /** When the course notes last received a lesson. */
  updatedAt: Date | null;
  /** The lesson that update added. */
  lessonNumber: number | null;
  /** Every lesson the last update added: what undoing it takes back. */
  lastUpdate: number[];
  /** Lessons known to be in the course notes. */
  lessons: number[];
  word: CourseWord;
  canUndo: boolean;
}

type NotesSources = Pick<CoursesInput, "library" | "config" | "backups" | "jobs">;

const PUBLISHED = new Set(["COMPLETED", "COMPLETED_WITH_WARNINGS", "PARTIALLY_PUBLISHED"]);

/**
 * Course notes status: the engine's record of what is in the Word, whoever put it there. Only an
 * engine without that record leaves it to what the saved copies and this app's jobs can tell.
 */
export function notesSummary(code: string, sources: NotesSources): NotesSummary {
  const word = courseWord(code, sources);
  if (!keepsNotesRecord(sources.library)) return { ...summaryWithoutRecord(code, sources.backups, sources.jobs), word };
  const written = (sources.library?.lessons ?? [])
    .flatMap((lesson) => {
      const notes = lesson.course === code ? publishedNotes(lesson) : null;
      return notes?.inWord ? [{ ...notes, number: lesson.number ?? null }] : [];
    })
    .sort((a, b) => newestFirst(a.updatedAt, b.updatedAt) || (b.number ?? 0) - (a.number ?? 0));
  const newest = written.find((notes) => notes.updatedAt !== null);
  const lessons = [...new Set(written.flatMap((notes) => notes.number ?? []))].sort((a, b) => a - b);
  const lastUpdate = newest ? [...new Set(written.flatMap((notes) => (notes.updatedAt?.getTime() === newest.updatedAt?.getTime() ? (notes.number ?? []) : [])))].sort((a, b) => a - b) : [];
  // Notes without a date came with the student's own Word: MyNotes never added them, so it cannot take them back.
  return { updatedAt: newest?.updatedAt ?? null, lessonNumber: newest?.number ?? null, lastUpdate, lessons, word, canUndo: newest !== undefined && !word.missing };
}

/**
 * From the backups (`before CODE-LNN publication`) and the app's notes jobs. Neither alone is
 * complete: the first publication leaves no backup, jobs only cover this app.
 */
function summaryWithoutRecord(code: string, backups: readonly NotesBackup[], jobs: readonly Job[]): Omit<NotesSummary, "word"> {
  const lessons = new Set<number>();
  let updatedAt: Date | null = null;
  let lessonNumber: number | null = null;
  let lastUpdate: number[] = [];
  const consider = (at: Date | null, numbers: readonly number[]) => {
    for (const n of numbers) lessons.add(n);
    if (at && (!updatedAt || at > updatedAt)) {
      updatedAt = at;
      lessonNumber = numbers.length ? Math.max(...numbers) : lessonNumber;
      lastUpdate = [...numbers].sort((a, b) => a - b);
    }
  };
  let undoable = false;
  for (const backup of backups.filter((item) => item.course === code)) {
    const { kind, lectureId } = kindOf(backup.reason);
    for (const lesson of backup.publication_state?.lessons ?? []) {
      const n = lessonNumberOf(lesson.lecture_id);
      if (n !== null) lessons.add(n);
    }
    if (kind === "publication" && lectureId) {
      undoable = true;
      const n = lessonNumberOf(lectureId);
      consider(parseStamp(backup.created_at), n === null ? [] : [n]);
    }
  }
  for (const job of jobs) {
    // Only writing notes puts them in the Word: a transcription that succeeded does not.
    if (job.courseCode !== code || !isNotesJob(job) || job.state !== "succeeded" || !PUBLISHED.has(job.result?.status ?? "")) continue;
    const numbers = (job.lectureIds ?? []).map(lessonNumberOf).filter((n): n is number => n !== null);
    undoable = true;
    consider(parseStamp(job.finishedAt), numbers);
  }
  return { updatedAt, lessonNumber, lastUpdate, lessons: [...lessons].sort((a, b) => a - b), canUndo: undoable };
}

/** Why the engine would not put an earlier Word back, for the reasons with a way out of their own; null for any other. */
export type WordRefusal = "changed" | "nothing" | "copyGone";

const WORD_REFUSALS: Readonly<Record<string, WordRefusal>> = { WORD_CHANGED: "changed", NOTHING_TO_UNDO: "nothing", BACKUP_GONE: "copyGone" };

export function wordRefusal(error: unknown): WordRefusal | null {
  return WORD_REFUSALS[refusalCode(error) ?? ""] ?? null;
}

// ---------------------------------------------------------------------------------------------
// Course list
// ---------------------------------------------------------------------------------------------

export interface CourseCard {
  code: string;
  name: string;
  lessonCount: number;
  nextLesson: { start: Date; lessonNumber: number | null } | null;
  notes: NotesSummary;
  /** Lessons whose notes or transcript need the student. */
  attention: number;
}

export interface CoursesInput {
  config: Config | null;
  dashboard: CaptureDashboard | null;
  library: Library | null;
  queue: QueueStatus | null;
  jobs: readonly Job[];
  backups: readonly NotesBackup[];
  now: Date;
}

const ATTENTION = new Set(["AWAITING_APPROVAL", "PAUSED_QUOTA", "PAUSED_AUTH", "PAUSED_NETWORK", "PAUSED_SLEEP", "PERSONAL_CONTENT_CONFLICT", "PARTIALLY_PUBLISHED", "INCOMPLETE", "OUTDATED", "COURSE_WORD_MISSING", "NEEDS_REVIEW", "STOPPED", "COMPLETED_WITH_WARNINGS", "NEEDS_TRANSCRIPT", "CANCELLED"]);

/** In the browser preview there is no folder dialog; the mock answers for this sample path. */
export const PREVIEW_FOLDER = "~/Documents/University/Statistics";
export const PREVIEW_FILES: Readonly<Record<FileRow, string>> = {
  materials: PREVIEW_FOLDER,
  recordings: "~/Documents/University/Recordings",
  notes_file: "~/Documents/University/Statistics/Appunti a mano.docx",
  handout_file: "~/Documents/University/Dispensa di Statistica.docx",
};

export function courseList(input: Pick<CoursesInput, "config" | "dashboard">): Array<{ code: string; name: string }> {
  const seen = new Map<string, string>();
  for (const course of input.config?.courses ?? []) seen.set(course.code, course.name);
  for (const course of input.dashboard?.courses ?? []) if (!seen.has(course.code)) seen.set(course.code, course.name);
  return [...seen].map(([code, name]) => ({ code, name }));
}

export function nextLessonOf(code: string, dashboard: CaptureDashboard | null, now: Date): CourseCard["nextLesson"] {
  const event = (dashboard?.events ?? [])
    .filter((candidate) => candidate.courseCode === code && candidate.eligibility !== "CANCELLED" && Date.parse(candidate.startsAt) > now.getTime())
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0];
  return event ? { start: new Date(event.startsAt), lessonNumber: event.lessonNumber } : null;
}

export function courseCards(input: CoursesInput): CourseCard[] {
  return courseList(input).map(({ code, name }) => {
    const rows = courseLessons(code, input);
    return {
      code,
      name,
      lessonCount: rows.length,
      nextLesson: nextLessonOf(code, input.dashboard, input.now),
      notes: notesSummary(code, input),
      attention: rows.filter((row) => ATTENTION.has(row.chips.notes.status) || row.chips.transcript?.status === "NEEDS_REVIEW" || row.chips.transcript?.status === "FAILED").length,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Lessons table
// ---------------------------------------------------------------------------------------------

export interface LessonRow {
  /** Registry id: unique, even if two lessons claim one number. */
  id: string;
  /** `COURSE-LNN`, what the lesson page and notes take; null until the lesson has a number. */
  lectureId: string | null;
  number: number | null;
  title: string;
  date: Date | null;
  state: LessonState;
  chips: LessonChips;
  /** Why notes cannot be written yet; null when they can (or can be written again). `none`: they are written, and there is nothing to write them from again. */
  notesNeed: "none" | "transcript" | "number" | "confirm" | null;
  /** Transcribed, with no notes anywhere yet: not in the Word, not being written, not waiting for a yes, not refused or taken out by the student. */
  notesMissing: boolean;
}

/** Notes of these runs are written already: they wait for the student. */
const NOTES_WAITING = new Set(["AWAITING_APPROVAL", "PARTIALLY_PUBLISHED", "PERSONAL_CONTENT_CONFLICT"]);

const hasNoNotes = ({ inWord, undone, declined, job, chip }: LessonNotes) => !inWord && undone === null && declined === null && job?.state !== "running" && !NOTES_WAITING.has(chip.status);

/** The course's lessons, newest first, hidden ones left out. */
export function courseLessons(code: string, input: CoursesInput): LessonRow[] {
  const inNotes = new Set(notesSummary(code, input).lessons);
  return (input.library?.lessons ?? [])
    .filter((lesson) => lesson.course === code && !lesson.hidden)
    .map((lesson): LessonRow => {
      const detail = deriveLesson(lesson.id, input, lesson.number !== null && lesson.number !== undefined && inNotes.has(lesson.number));
      const notesNeed = detail?.state === "onlyNotes" ? "none" : detail?.state !== "ready" ? "transcript" : !detail.lectureId ? "number" : detail.notesBlock ? "confirm" : null;
      return {
        id: lesson.id,
        lectureId: detail?.lectureId ?? null,
        number: lesson.number ?? null,
        title: lesson.title,
        date: backendDate(lesson.date),
        state: detail?.state ?? "noAudio",
        chips: detail?.chips ?? {
          recording: { kind: "recording", status: "NONE" },
          transcript: { kind: "transcription", status: "NOT_STARTED" },
          notes: { kind: "notes", status: "NONE" },
        },
        notesNeed,
        notesMissing: notesNeed === null && detail !== null && hasNoNotes(detail.notes),
      };
    })
    .sort((a, b) => (b.number ?? 0) - (a.number ?? 0) || newestFirst(a.date, b.date));
}

// ---------------------------------------------------------------------------------------------
// General, profile and style forms
// ---------------------------------------------------------------------------------------------

/** Backend kinds (configuration.COURSE_KINDS), in the order the form shows them. */
export const COURSE_KINDS = ["theoretical", "quantitative", "cases", "programming", "mixed"] as const;
export type CourseKind = (typeof COURSE_KINDS)[number];

export const NOTE_LANGUAGES = ["en", "it"] as const;

export interface ProfileDraft {
  lectureLanguage: string;
  notesLanguage: string;
  kind: CourseKind;
  assessment: string;
  examUnknown: boolean;
  difficultTopics: string[];
  context: string;
}

type CourseRecord = Record<string, unknown>;

const text = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** The full course record from `config.get` (loose objects keep every backend field). */
export function courseRecord(config: Config | null, code: string): CourseRecord | null {
  const course = config?.courses?.find((candidate) => candidate.code === code);
  return course ? { ...course } : null;
}

export function profileDraft(course: CourseRecord): ProfileDraft {
  const languages = record(course.languages);
  const kind = COURSE_KINDS.find((candidate) => candidate === course.kind) ?? "mixed";
  const assessment = text(course.assessment);
  return {
    lectureLanguage: text(languages.lesson, text(course.notes_language, "en")),
    notesLanguage: text(languages.notes, text(course.notes_language, "en")),
    kind,
    assessment,
    examUnknown: assessment === "",
    difficultTopics: texts(course.difficult_topics),
    context: text(course.context),
  };
}

/** One entry per question of the form; the exam is one question with two controls. */
const PROFILE_FIELDS = {
  lectureLanguage: ["lectureLanguage"],
  notesLanguage: ["notesLanguage"],
  kind: ["kind"],
  context: ["context"],
  topics: ["difficultTopics"],
  exam: ["assessment", "examUnknown"],
} as const satisfies Record<string, readonly (keyof ProfileDraft)[]>;

export type ProfileField = keyof typeof PROFILE_FIELDS;

/** `draft` with the answers `source` gives to these questions. */
export function takeFields(draft: ProfileDraft, source: ProfileDraft, fields: readonly ProfileField[]): ProfileDraft {
  return { ...draft, ...Object.fromEntries(fields.flatMap((field) => PROFILE_FIELDS[field]).map((key) => [key, source[key]])) };
}

/** The form being filled in: the saved answers it started from, and what the student has now. */
export interface ProfileForm {
  readonly base: ProfileDraft;
  readonly draft: ProfileDraft;
  /** Answered here and, differently, elsewhere: saving replaces the other answer. */
  readonly clashes: readonly ProfileField[];
}

/** The course was read again: take its new answers, but never over one the student is changing. */
export function rebaseProfile({ base, draft, clashes }: ProfileForm, saved: ProfileDraft): ProfileForm {
  const typed = (a: ProfileDraft, b: ProfileDraft, field: ProfileField) => PROFILE_FIELDS[field].some((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]));
  // As saved: without the spaces around an answer or an exam hidden by "Don't know yet".
  const stored = (value: ProfileDraft) => profileDraft(applyProfile({}, value));
  const differs = (a: ProfileDraft, b: ProfileDraft, field: ProfileField) => typed(stored(a), stored(b), field);
  const fields = Object.keys(PROFILE_FIELDS) as ProfileField[];
  const moved = fields.filter((field) => differs(saved, base, field));
  const kept = fields.filter((field) => typed(draft, base, field) && (!moved.includes(field) || differs(draft, saved, field)));
  return {
    base: saved,
    draft: takeFields(saved, draft, kept),
    clashes: kept.filter((field) => (moved.includes(field) || clashes.includes(field)) && differs(draft, saved, field)),
  };
}

/** The whole record with the edited fields, saved against its revision (rpc/courses.ts). */
export function applyProfile(course: CourseRecord, draft: ProfileDraft): CourseRecord {
  return {
    ...course,
    kind: draft.kind,
    languages: { ...record(course.languages), lesson: draft.lectureLanguage, notes: draft.notesLanguage },
    notes_language: draft.notesLanguage,
    assessment: draft.examUnknown ? "" : draft.assessment.trim(),
    difficult_topics: draft.difficultTopics,
    context: draft.context.trim(),
  };
}

/** The General tab: what the course is called, and what else its calendar may call it. */
export interface GeneralDraft {
  name: string;
  aliases: string[];
}

export type GeneralField = keyof GeneralDraft;

export function generalDraft(course: CourseRecord): GeneralDraft {
  return { name: text(course.name), aliases: texts(course.aliases) };
}

/** The form being filled in, as `ProfileForm`. */
export interface GeneralForm {
  readonly base: GeneralDraft;
  readonly draft: GeneralDraft;
  readonly clashes: readonly GeneralField[];
}

/** The engine keeps the name without the spaces around it. */
const sameGeneral = (a: GeneralDraft, b: GeneralDraft, field: GeneralField) => (field === "name" ? a.name.trim() === b.name.trim() : JSON.stringify(a.aliases) === JSON.stringify(b.aliases));

const generalFields = (a: GeneralDraft, b: GeneralDraft): GeneralField[] => (["name", "aliases"] as const).filter((field) => !sameGeneral(a, b, field));

export function takeGeneral(draft: GeneralDraft, source: GeneralDraft, fields: readonly GeneralField[]): GeneralDraft {
  return { ...draft, ...Object.fromEntries(fields.map((field) => [field, source[field]])) };
}

/** The course was read again: take its new answers, but never over one the student is changing. */
export function rebaseGeneral({ base, draft, clashes }: GeneralForm, saved: GeneralDraft): GeneralForm {
  const kept = generalFields(base, draft);
  const moved = generalFields(base, saved);
  const next = takeGeneral(saved, draft, kept);
  return { base: saved, draft: next, clashes: kept.filter((field) => (moved.includes(field) || clashes.includes(field)) && !sameGeneral(next, saved, field)) };
}

/** What `course.edit` changes: only the answers that differ. With a new name the engine keeps the old one among the aliases. */
export function generalEdit(base: GeneralDraft, draft: GeneralDraft): Record<string, unknown> {
  return Object.fromEntries(generalFields(base, draft).map((field) => [field, field === "name" ? draft.name.trim() : draft.aliases]));
}

export function reviewFirst(course: CourseRecord | null): boolean {
  return record(course?.publication).mode === "review";
}

export function withPublicationMode(course: CourseRecord, review: boolean): CourseRecord {
  return { ...course, publication: { ...record(course.publication), mode: review ? "review" : "automatic" } };
}

export const STYLE_DEFAULTS: StyleDraft = {
  writing_style: "clear_study",
  list_density: "balanced",
  image_policy: "essential",
  image_limit: null,
  question_count: 5,
  recap: true,
  recap_language: "same_as_notes",
};

export interface StyleDraft {
  writing_style: "concise" | "clear_study" | "detailed";
  list_density: "prose_first" | "balanced" | "list_first";
  image_policy: "none" | "essential" | "explanatory";
  image_limit: number | null;
  question_count: number;
  recap: boolean;
  recap_language: "same_as_notes" | "it" | "en";
}

function pick<T extends string>(values: readonly T[], value: unknown, fallback: T): T {
  return values.find((candidate) => candidate === value) ?? fallback;
}

export function styleDraft(profile: StyleProfile | null): StyleDraft {
  if (!profile) return STYLE_DEFAULTS;
  return {
    writing_style: pick(["concise", "clear_study", "detailed"], profile.writing_style, STYLE_DEFAULTS.writing_style),
    list_density: pick(["prose_first", "balanced", "list_first"], profile.list_density, STYLE_DEFAULTS.list_density),
    image_policy: pick(["none", "essential", "explanatory"], profile.image_policy, STYLE_DEFAULTS.image_policy),
    image_limit: profile.image_limit ?? null,
    question_count: Math.min(5, Math.max(1, profile.question_count)),
    recap: profile.recap,
    recap_language: pick(["same_as_notes", "it", "en"], profile.recap_language, STYLE_DEFAULTS.recap_language),
  };
}

/** The Style tab: its choices, and what the student asks for in their own words. */
export interface StyleAnswers extends StyleDraft {
  own: string;
}

export type StyleField = keyof StyleAnswers;

export const OWN_STYLE_MAX = 2000;

export function styleAnswers(profile: StyleProfile | null, course: CourseRecord | null): StyleAnswers {
  return { ...styleDraft(profile), own: ownStyle(course) };
}

/** The form being filled in: the saved answers it started from, and what the student has now. */
export interface StyleForm {
  readonly base: StyleAnswers;
  readonly draft: StyleAnswers;
  /** Answered here and, differently, elsewhere: saving replaces the other answer. */
  readonly clashes: readonly StyleField[];
}

/** The engine keeps the words without the spaces around them. */
const sameAnswer = (a: StyleAnswers, b: StyleAnswers, field: StyleField) => (field === "own" ? a.own.trim() === b.own.trim() : a[field] === b[field]);

export function styleFields(a: StyleAnswers, b: StyleAnswers): StyleField[] {
  return (Object.keys(a) as StyleField[]).filter((field) => !sameAnswer(a, b, field));
}

export function takeStyle(draft: StyleAnswers, source: StyleAnswers, fields: readonly StyleField[]): StyleAnswers {
  return { ...draft, ...Object.fromEntries(fields.map((field) => [field, source[field]])) };
}

/** The course was read again: take its new answers, but never over one the student is changing. */
export function rebaseStyle({ base, draft, clashes }: StyleForm, saved: StyleAnswers): StyleForm {
  const kept = styleFields(base, draft);
  const moved = styleFields(base, saved);
  const next = takeStyle(saved, draft, kept);
  return { base: saved, draft: next, clashes: kept.filter((field) => (moved.includes(field) || clashes.includes(field)) && !sameAnswer(next, saved, field)) };
}

/** What `course.edit` changes: only the answers that differ, all in one save. */
export function styleEdit(base: StyleAnswers, draft: StyleAnswers): Record<string, unknown> {
  const { own, ...choices } = Object.fromEntries(styleFields(base, draft).map((field) => [field, draft[field]])) as Partial<StyleAnswers>;
  return { ...(Object.keys(choices).length > 0 ? { style: choices } : {}), ...(own === undefined ? {} : { preferences: ownStylePreferences(own) }) };
}

// ---------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------

export interface LinkPreview {
  status: "ready" | "needsSelection" | "linked";
  folder: string | null;
  pdfs: number;
  recordings: number;
  transcripts: number;
  notebook: { path: string; name: string; isNew: boolean } | null;
  handout: string | null;
  /** What becomes of the course Word; null with an engine that does not say. */
  word: LinkedWord | null;
  /** The Word that keeps the lessons written so far, when the course goes on in another one. */
  previousWord: string | null;
  /** Where the course looks for its recordings, and how many the folder has. */
  recordingsFolder: string | null;
  heard: { total: number; byCourse: Readonly<Record<string, number>>; unknown: number; whole: boolean | null; unsupported?: Readonly<Record<string, number>> | undefined } | null;
  /** Roles with more than one candidate (one radio question each). */
  choices: Array<{ role: SelectionRole; options: string[] }>;
}

export function fileName(path: string | null | undefined): string | null {
  if (!path) return null;
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? null;
}

export function linkPreview(result: CourseLink): LinkPreview {
  const counts = result.inventory?.file_counts ?? {};
  const materials = result.inventory?.files?.materials ?? [];
  const pdfs = materials.length > 0 ? materials.filter((path) => /\.pdf$/i.test(path)).length : (counts.materials ?? 0);
  const files = result.note_files ?? result.proposed_files;
  const notebookPath = files?.personal_notes ?? null;
  const existingNotes = result.inventory?.files?.personal_notes ?? [];
  const connections = result.connections ?? result.proposed_connections;
  const heard = result.recordings_found;
  const status = result.status === "NEEDS_SELECTION" ? "needsSelection" : result.status === "LINKED" ? "linked" : "ready";
  return {
    status,
    folder: result.inventory?.resolved_folder ?? connections?.materials ?? null,
    pdfs,
    recordings: counts.recordings ?? 0,
    transcripts: counts.transcripts ?? 0,
    notebook: notebookPath ? { path: notebookPath, name: fileName(notebookPath) ?? notebookPath, isNew: !existingNotes.includes(notebookPath) } : null,
    handout: fileName(files?.handout),
    word: linkedWord(result),
    previousWord: result.course_word?.status === "CONTINUES" ? fileName(result.course_word.previous) : null,
    recordingsFolder: connections?.recordings ?? null,
    heard: heard ? { total: heard.total, byCourse: heard.by_course, unknown: heard.unknown, whole: heard.whole === true || (heard.unknown > 0 && !heard.shared ? false : null), unsupported: heard.unsupported } : null,
    choices: Object.entries(result.ambiguities ?? {}).flatMap(([role, options]) => (isSelectionRole(role) && options.length > 0 ? [{ role, options }] : [])),
  };
}

export interface LinkedFolder {
  role: "materials" | "recordings";
  path: string;
}

export function linkedFolders(course: CourseRecord | null): LinkedFolder[] {
  const folders = record(course?.folders);
  const roles: LinkedFolder["role"][] = ["materials", "recordings"];
  return roles.flatMap((role) => {
    const path = text(folders[role]);
    return path ? [{ role, path }] : [];
  });
}

/** The folder of the course, unless the engine says that it is gone. */
export function courseFolder(config: Config | null, code: string): string | null {
  if (config?.courseFolderExists?.[code] === false) return null;
  return linkedFolders(courseRecord(config, code)).find((item) => item.role === "materials")?.path ?? null;
}

/** What the student can point at, one at a time; the names are those of `course.link`, but for the folder itself. */
export const FILE_ROWS = ["materials", "recordings", "notes_file", "handout_file"] as const;
export type FileRow = (typeof FILE_ROWS)[number];

/** Where each thing of the course is. The Word is the one the next lessons go in, not where the last ones went. */
export function courseFiles(course: CourseRecord | null, word: CourseWord): Record<FileRow, string | null> {
  const folder = (role: LinkedFolder["role"]) => linkedFolders(course).find((item) => item.role === role)?.path ?? null;
  return { materials: folder("materials"), recordings: folder("recordings"), notes_file: notebookOf(course), handout_file: handoutOf(course) ?? word.path };
}

export interface Attachment {
  lectureId: string;
  lessonNumber: number | null;
  name: string;
  path: string;
}

/** `lesson_sources`: exact per-lesson files that win over filename discovery. */
export function lessonAttachments(course: CourseRecord | null): Attachment[] {
  const sources = record(course?.lesson_sources);
  return Object.entries(sources)
    .flatMap(([key, value]) => {
      const number = /^l?(\d+)$/i.exec(key)?.[1];
      const lectureId = (number && lectureIdOf(text(course?.code), Number(number))) || key;
      // The engine saves {materials, personal_notes} under the lesson's number.
      const saved = record(value);
      const list = Array.isArray(value) ? value : [...(Array.isArray(saved.materials) ? (saved.materials as unknown[]) : []), saved.personal_notes];
      return list.flatMap((item) => {
        const path = typeof item === "string" ? item : text(record(item).path);
        return path ? [{ lectureId, lessonNumber: lessonNumberOf(lectureId), name: fileName(path) ?? path, path }] : [];
      });
    })
    .sort((a, b) => (a.lessonNumber ?? 0) - (b.lessonNumber ?? 0) || a.name.localeCompare(b.name));
}

/** The student's own notebook; the course Word is `courseWord` (rpc/lessons.ts). */
export function notebookOf(course: CourseRecord | null): string | null {
  return text(record(course?.files).personal_notes) || null;
}

/** The Word the next lessons go in, when the course is linked to one. */
export function handoutOf(course: CourseRecord | null): string | null {
  return text(record(course?.files).handout) || null;
}
