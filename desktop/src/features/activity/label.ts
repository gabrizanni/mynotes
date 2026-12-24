import type { Messages } from "../../i18n";
import { jobLessonNumbers } from "../lesson/generate/model";
import type { ActivityLesson, NotesRow } from "./model";

export function activityLessonLabel(t: Messages, lesson: ActivityLesson): string {
  if (lesson.courseName && lesson.lessonNumber) return t.common.courseLesson(lesson.courseName, lesson.lessonNumber);
  return lesson.courseName ?? lesson.title;
}

/** Every lesson of one run: they are always of one course. */
export function notesRowLabel(t: Messages, { lessons }: Pick<NotesRow, "lessons">): string {
  const [first] = lessons;
  if (!first) return t.activity.notesJobs;
  const numbers = lessons.flatMap((lesson) => lesson.lessonNumber ?? []);
  return lessons.length > 1 && first.courseName && numbers.length === lessons.length ? `${first.courseName} · ${t.lesson.lessonsLabel(numbers)}` : activityLessonLabel(t, first);
}

/** Which of the lessons asked for together is being written. */
export const chainNote = (t: Messages, chain: NotesRow["chain"]): string | null =>
  chain ? t.lesson.generate.chain(t.lesson.lessonsLabel(jobLessonNumbers({ lectureIds: [chain.lectureId] })), chain.position, chain.total) : null;
