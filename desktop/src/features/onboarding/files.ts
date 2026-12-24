/**
 * What the two pages about a course's files decide: "files" (what MyNotes reads) and "word" (where
 * it writes). Pure: `course.link` remembers no choice between two calls, so each one is sent whole.
 */
import type { CaptureDashboard, Config, CourseLink } from "../../rpc";
import { selectionParams } from "../../rpc/courses";
import type { MethodParams } from "../../rpc/schema";

export interface FilesDraft {
  /** The folder with slides and readings; empty: the course's own, in Documents/MyNotes. */
  path: string;
  /** The notes of a lesson wait to be read before they enter the Word. */
  reviewFirst: boolean;
  /** The folder with the recordings; empty: MyNotes records them. Not set: not chosen yet, we propose. */
  recordings?: string;
  /** The student said whether that folder is all of this course. Not set: as it is now. */
  whole?: boolean;
  /** What the student writes in class; empty: nothing for now. Not set: not chosen yet. */
  notes?: string;
  /** The student's Word the lessons are added to. Not set: a new one, or the one the course has. */
  word?: string;
}

export const NOTE_EXTENSIONS = ["docx", "txt", "md"] as const;

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");
const fieldsOf = (value: unknown): Readonly<Record<string, unknown>> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

export function baseName(path: string): string {
  return path.split(/[\\/]/).findLast(Boolean) ?? path;
}

export function folderOf(path: string): string {
  return path.replace(/[\\/]+[^\\/]*$/, "");
}

function inside(folder: string, name: string): string {
  return `${folder.replace(/[\\/]+$/, "")}${folder.includes("\\") && !folder.includes("/") ? "\\" : "/"}${name}`;
}

/** The end of a long path: where a file is, without the part that is the same for all. */
export function shortFolder(folder: string, parts = 3): string {
  const names = folder.split(/[\\/]/).filter(Boolean);
  return names.length > parts ? `…/${names.slice(-parts).join("/")}` : names.join("/");
}

/** What the course has now, from its settings. Empty: nothing. */
export interface CourseFiles {
  materials: string;
  notesFolder: string;
  recordings: string;
  /** All the recordings of that folder are of this course, by the student's own word. */
  whole: boolean;
  notes: string;
  word: string;
  /** Where a new Word is born. */
  newWord: string;
  review: boolean;
}

export function courseFiles(course: Readonly<Record<string, unknown>> | null | undefined): CourseFiles {
  const folders = fieldsOf(course?.folders);
  const files = fieldsOf(course?.files);
  const handouts = textOf(folders.handout);
  return {
    materials: textOf(folders.materials),
    notesFolder: textOf(folders.personal_notes),
    recordings: textOf(folders.recordings),
    whole: textOf(folders.own_recordings) !== "" && folders.own_recordings === folders.recordings,
    notes: textOf(files.personal_notes),
    word: textOf(files.handout),
    newWord: handouts ? inside(handouts, `${textOf(course?.code)}_COURSE_NOTES.docx`) : "",
    review: fieldsOf(course?.publication).mode === "review",
  };
}

/** Where recordings are on this computer, besides the course folder. */
export interface RecordingPlaces {
  /** Where MyNotes saves the ones it records. */
  recorder: string;
  /** The folder the other courses take theirs from: one can hold those of several courses. */
  shared: string;
}

export function recordingPlaces(config: Config | null, dashboard: Pick<CaptureDashboard, "outputDirectory"> | null, code: string | null): RecordingPlaces {
  const known = fieldsOf(config?.paths).recording_dirs;
  const dirs = Array.isArray(known) ? known.filter((dir): dir is string => typeof dir === "string") : [];
  const output = dashboard?.outputDirectory ?? "";
  // The recorder's folder is made with its first setting, and only then it is among the known ones.
  const recorder = dirs.includes(output) ? output : (dirs[0] ?? output);
  const used = (config?.courses ?? []).filter((course) => course.code !== code).map((course) => courseFiles(course).recordings);
  return { recorder, shared: used.findLast((folder) => folder && folder !== recorder) ?? "" };
}

/** What `course.link` saw in the folder, without changing anything. */
export interface Found {
  materials: number;
  recordings: ReadonlyArray<{ folder: string; count: number }>;
  /** The files that can be the student's own notes, or the Word to go on with. */
  documents: readonly string[];
  /** Copies of the course Word: only the student knows which one is right. */
  copies: readonly string[];
  /** The notes the course uses are no longer where they were. */
  notesMissing: boolean;
  /** The engine will not link this folder and has nothing to ask: too many files, or some it cannot read. */
  stuck: boolean;
}

const NOTES = new RegExp(`\\.(${NOTE_EXTENSIONS.join("|")})$`, "i");

export function foundIn(result: CourseLink): Found {
  const files = result.inventory?.files ?? {};
  const counts = new Map<string, number>();
  for (const path of files.recordings ?? []) counts.set(folderOf(path), (counts.get(folderOf(path)) ?? 0) + 1);
  const asked = result.ambiguities ?? {};
  const open = Object.values(asked).some((options) => options.length > 0);
  return {
    materials: result.inventory?.file_counts?.materials ?? 0,
    recordings: [...counts].map(([folder, count]) => ({ folder, count })).sort((a, b) => b.count - a.count),
    documents: (files.personal_notes ?? []).filter((path) => NOTES.test(path)),
    copies: asked.handout_file ?? [],
    notesMissing: (asked.notes_file?.length ?? 0) > 0,
    stuck: result.status === "NEEDS_SELECTION" && !open,
  };
}

export interface FilesContext {
  code: string;
  files: CourseFiles;
  places: RecordingPlaces;
  /** This window added the course: what it has was chosen here, and can be taken back. */
  added: boolean;
  /** Of the folder in the draft; null until it was looked at. */
  found: Found | null;
}

/** The folder of the recordings, chosen or proposed; empty: MyNotes records them. */
export function recordingsOf(draft: FilesDraft, { files, places, found }: Pick<FilesContext, "files" | "places" | "found">): string {
  const own = files.recordings === places.recorder ? "" : files.recordings;
  return draft.recordings ?? (own || (found?.recordings[0]?.folder ?? places.shared));
}

/** The course has its own notes already, and nobody chose others. */
export function keepsNotes(draft: FilesDraft, { files, added }: Pick<FilesContext, "files" | "added">): boolean {
  return draft.notes === undefined && files.notes !== "" && !added;
}

const NEW_NOTES = "Appunti personali";

/** The empty file for who has no notes yet: never one that is there already, unless it is this course's. */
export function newNotes(draft: FilesDraft, { files, found }: Pick<FilesContext, "files" | "found">): string {
  const folder = draft.path || files.notesFolder;
  if (!folder) return "";
  const taken = new Set((found?.documents ?? []).filter((path) => path !== files.notes).map((path) => path.toLowerCase()));
  for (let n = 1; ; n += 1) {
    const path = inside(folder, `${NEW_NOTES}${n > 1 ? ` ${n}` : ""}.docx`);
    if (!taken.has(path.toLowerCase())) return path;
  }
}

/** The student's files to choose from, without the ones that have another role. */
export function notesChoices(draft: FilesDraft, context: Pick<FilesContext, "files" | "found">): string[] {
  const others = new Set([newNotes(draft, context), context.files.newWord]);
  return (context.found?.documents ?? []).filter((path) => !others.has(path));
}

export function wordChoices(draft: FilesDraft, context: Pick<FilesContext, "files" | "found">): string[] {
  if (context.found && context.found.copies.length > 0) return [...context.found.copies];
  return notesChoices(draft, context).filter((path) => /\.docx$/i.test(path) && path !== draft.notes);
}

export type LinkParams = Omit<MethodParams<"course.link">, "dryRun">;

/** Every choice, as `course.link` takes them. Null when there is no folder to link. */
export function linkParams(draft: FilesDraft, context: FilesContext): LinkParams | null {
  const { code, files, places, found, added } = context;
  const path = draft.path || files.materials;
  if (!path) return null;
  const chosen = recordingsOf(draft, context);
  // Without a word about them the engine takes the recordings it finds in the folder, or asks which.
  const others = (found?.recordings.length ?? 0) > 0 || (files.recordings !== "" && files.recordings !== places.recorder);
  const recordings = chosen || (others ? places.recorder : "");
  return {
    code,
    path,
    ...(chosen && draft.whole !== undefined ? { recordingsOf: draft.whole ? ("course" as const) : ("names" as const) } : {}),
    ...selectionParams({
      recordings,
      notes_file: keepsNotes(draft, context) ? "" : draft.notes || newNotes(draft, context),
      handout_file: draft.word ?? (added && files.word && files.word !== files.newWord ? files.newWord : ""),
    }),
  };
}

/** False when the course has all of it already: there is nothing to tell the engine. */
export function hasChanges(draft: FilesDraft, context: FilesContext): boolean {
  const { files, places, added } = context;
  const notes = keepsNotes(draft, context) ? false : draft.notes ? draft.notes !== files.notes : files.notes !== "" && files.notes !== newNotes(draft, context);
  const word = draft.word ? draft.word !== files.word : added && files.word !== "" && files.word !== files.newWord;
  return (
    (draft.path !== "" && draft.path !== files.materials) ||
    recordingsOf(draft, context) !== (files.recordings === places.recorder ? "" : files.recordings) ||
    (draft.whole !== undefined && draft.whole !== files.whole) ||
    notes ||
    word ||
    draft.reviewFirst !== files.review
  );
}

/** Whose the recordings of the chosen folder are. */
export interface RecordingOwners {
  total: number;
  mine: number;
  others: number;
  unknown: number;
  /** What the student can say of the folder: all of this course, or not. Null when there is nothing to say. */
  whole: boolean | null;
}

export function recordingOwners(result: Pick<CourseLink, "recordings_found">, code: string): RecordingOwners | null {
  const found = result.recordings_found;
  if (!found) return null;
  const mine = found.by_course[code] ?? 0;
  return { total: found.total, mine, others: Object.values(found.by_course).reduce((sum, count) => sum + count, 0) - mine, unknown: found.unknown, whole: found.whole === true || (found.unknown > 0 && !found.shared ? false : null) };
}
