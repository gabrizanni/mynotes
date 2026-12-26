/**
 * "Edit lesson" against `library.editLesson` (lesson_registry.update_lesson), unit-tested in
 * edit.test.ts. The engine saves in two steps: a preview that lists the consequences and gives a
 * token, then the same patch with that token, refused if the library changed in between. A number
 * another lesson has is saved only by swapping the two, when the student says so.
 */
import type { LessonEditPatch, LessonRename, LibraryLesson, RpcClient } from "../../rpc";
import { localDay } from "../../rpc/lessons";
import type { LessonDetail } from "./model";

export interface LessonDraft {
  title: string;
  /** `YYYY-MM-DD` in the student's zone; empty while unknown. */
  day: string;
  /** `HH:MM` in the student's zone; empty while unknown. */
  time: string;
  /** Empty while the lesson has none: the engine saves no lesson without them. */
  number: string;
  course: string;
}

type Editable = Pick<LessonDetail, "title" | "startsAt" | "endsAt" | "number" | "courseCode">;

const clockOf = (date: Date | null) => (date ? `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}` : "");

export function draftOf(lesson: Editable): LessonDraft {
  return { title: lesson.title, day: localDay(lesson.startsAt) ?? "", time: clockOf(lesson.startsAt), number: lesson.number === null ? "" : String(lesson.number), course: lesson.courseCode ?? "" };
}

/** UTC with whole seconds, as the engine writes its own times (capture.iso compares them as text). */
function stamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Only what the student changed since the form opened on `opened`; empty when nothing did. `lesson`
 * is how it is now: a title changed meanwhile by another window or the calendar is left alone, and
 * a new day keeps the current clock time.
 */
export function editPatch(opened: Editable, draft: LessonDraft, lesson: Editable = opened): LessonEditPatch {
  const patch: LessonEditPatch = {};
  const title = draft.title.trim();
  if (title !== opened.title) patch.title = title;
  if (Number(draft.number) !== opened.number) patch.number = Number(draft.number);
  if (draft.course !== (opened.courseCode ?? "")) patch.course = draft.course;
  const [year, month, date] = draft.day.split("-").map(Number);
  const [hours, minutes] = draft.time.split(":").map(Number);
  const newTime = draft.time !== clockOf(opened.startsAt) && hours !== undefined && minutes !== undefined;
  if ((newTime || draft.day !== (localDay(opened.startsAt) ?? "")) && year && month && date) {
    // What was not changed stays as it is now; the end moves along, or it would fall before the start.
    const start = lesson.startsAt ? new Date(lesson.startsAt) : new Date(year, month - 1, date, 12);
    if (draft.day !== (localDay(opened.startsAt) ?? "")) start.setFullYear(year, month - 1, date);
    if (newTime) start.setHours(hours, minutes, 0, 0);
    patch.date = stamp(start);
    if (lesson.startsAt && lesson.endsAt) patch.end = stamp(new Date(start.getTime() + lesson.endsAt.getTime() - lesson.startsAt.getTime()));
  }
  return patch;
}

/**
 * Whether the edit changes what the lesson is called. The engine proposes renames at every edit of
 * a lesson with files, whatever changed: after a new day alone they are not worth a question.
 */
export function namesLesson(patch: LessonEditPatch): boolean {
  return patch.title !== undefined || movesLesson(patch);
}

/** Another place in the course notes: what is already in the Word stays under the old one. */
export function movesLesson(patch: LessonEditPatch): boolean {
  return patch.number !== undefined || patch.course !== undefined;
}

export function validNumber(value: string): boolean {
  return /^\d{1,3}$/.test(value.trim()) && Number(value) >= 1;
}

export type EditPreview =
  /** `other` has the number already. */
  | { kind: "conflict"; other: LibraryLesson | null }
  /** `renames`: files that can take the lesson's name, if the student wants. */
  | { kind: "ready"; token: string; renames: LessonRename[] };

/** An edit as the engine takes it, twice: `swap` also gives the lesson that has the number this one's. */
export interface LessonEditRequest {
  id: string;
  patch: LessonEditPatch;
  swap: boolean;
}

const update = ({ id, patch, swap }: LessonEditRequest) => ({ action: "update", id, patch, ...(swap ? { conflict: "swap" as const } : {}) }) as const;

export async function previewEdit(rpc: RpcClient, request: LessonEditRequest): Promise<EditPreview> {
  const { data } = await rpc.call("library.editLesson", { edit: { ...update(request), preview: true } });
  if (data.status === "CONFLICT") return { kind: "conflict", other: data.conflicts?.[0] ?? null };
  if (!data.token) throw new Error("lesson-edit preview without a token");
  return { kind: "ready", token: data.token, renames: data.renames ?? [] };
}

export async function saveEdit(rpc: RpcClient, request: LessonEditRequest, token: string, renamePaths: readonly string[]): Promise<void> {
  await rpc.call("library.editLesson", { edit: { ...update(request), token, ...(renamePaths.length > 0 ? { rename_paths: [...renamePaths] } : {}) } });
}
