/**
 * "Edit lesson" against `library.editLesson` (lesson_registry.update_lesson), unit-tested in
 * edit.test.ts. The engine saves in two steps: a preview that lists the consequences and gives a
 * token, then the same patch with that token, refused if the library changed in between. The app
 * never asks to swap or merge lessons, so an edit touches this lesson alone.
 */
import type { LessonEditPatch, LessonRename, RpcClient } from "../../rpc";
import { localDay } from "../../rpc/lessons";
import type { LessonDetail } from "./model";

export interface LessonDraft {
  title: string;
  /** `YYYY-MM-DD` in the student's zone; empty while unknown. */
  day: string;
  /** Asked only while the lesson has none: the engine edits numbered lessons only. */
  number: string;
}

type Editable = Pick<LessonDetail, "title" | "startsAt" | "endsAt" | "number">;

export function draftOf(lesson: Editable): LessonDraft {
  return { title: lesson.title, day: localDay(lesson.startsAt) ?? "", number: "" };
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
  if (opened.number === null) patch.number = Number(draft.number);
  const [year, month, date] = draft.day.split("-").map(Number);
  if (draft.day !== (localDay(opened.startsAt) ?? "") && year && month && date) {
    // Another day, same clock time; the end moves along, or it would fall before the start.
    const start = lesson.startsAt ? new Date(lesson.startsAt) : new Date(year, month - 1, date, 12);
    start.setFullYear(year, month - 1, date);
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
  return patch.title !== undefined || patch.number !== undefined;
}

export function validNumber(value: string): boolean {
  return /^\d{1,3}$/.test(value.trim()) && Number(value) >= 1;
}

export type EditPreview =
  | { kind: "conflict" }
  /** `renames`: files that can take the lesson's name, if the student wants. */
  | { kind: "ready"; token: string; renames: LessonRename[] };

export async function previewEdit(rpc: RpcClient, id: string, patch: LessonEditPatch): Promise<EditPreview> {
  const { data } = await rpc.call("library.editLesson", { edit: { action: "update", id, patch, preview: true } });
  if (data.status === "CONFLICT") return { kind: "conflict" };
  if (!data.token) throw new Error("lesson-edit preview without a token");
  return { kind: "ready", token: data.token, renames: data.renames ?? [] };
}

export async function saveEdit(rpc: RpcClient, id: string, patch: LessonEditPatch, token: string, renamePaths: readonly string[]): Promise<void> {
  await rpc.call("library.editLesson", { edit: { action: "update", id, patch, token, ...(renamePaths.length > 0 ? { rename_paths: [...renamePaths] } : {}) } });
}
