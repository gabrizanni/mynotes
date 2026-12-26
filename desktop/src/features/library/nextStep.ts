/**
 * The one thing to do next with a lesson of the Library. What state a lesson is in is the Lesson page's
 * own answer (`deriveLesson`, `flowView`): here it only becomes one button. Pure; unit-tested.
 */
import type { Job } from "../../rpc";
import { flowView } from "../lesson/generate/model";
import { canProcess, type LessonDetail } from "../lesson/model";
import type { LibraryItem } from "./model";

/** Why only the lesson's own page can settle it. */
export type LessonReason = "inCloud" | "lostAudio" | "chooseSource" | "problem" | "confirmFiles" | "other";

export type NextStep =
  | { readonly kind: "restore" | "course" | "number" | "addAudio" | "word" | "restoreWord" }
  /** Its notes are to be written again, and it has no text to write them from. */
  | { readonly kind: "addText" }
  /** From its audio to the notes in one job, or only its transcript. `again`: an attempt was stopped. */
  | { readonly kind: "process"; readonly again: boolean }
  /** `recordingId`: a file that is not a lesson yet. */
  | { readonly kind: "transcribe"; readonly recordingId?: string }
  /** `update`: its notes are in the Word, but the files changed since. */
  | { readonly kind: "write"; readonly update: boolean }
  /** A run of the notes to look at: under way, waiting for the student's yes, or stopped. */
  | { readonly kind: "notes"; readonly job: Job; readonly view: "progress" | "review" | "details" }
  | { readonly kind: "lesson"; readonly reason: LessonReason }
  /** Nothing for the student to do now: the lesson is still to come, or MyNotes is at work. */
  | { readonly kind: "none"; readonly busy: boolean };

const NONE: NextStep = { kind: "none", busy: false };
const onPage = (reason: LessonReason): NextStep => ({ kind: "lesson", reason });

/** Notes there are, whatever else the run had to say. */
const WRITTEN: ReadonlySet<string> = new Set(["completed", "warnings", "unchanged", "incomplete", "partWritten"]);

function notesStep(lesson: LessonDetail): NextStep {
  const { notes } = lesson;
  const view = flowView(notes.job);
  if (view.view === "running") return { kind: "notes", job: view.job, view: "progress" };
  if (view.view === "outcome" && !notes.kept && !WRITTEN.has(view.outcome.kind)) {
    if (view.outcome.kind === "awaitingApproval") return { kind: "notes", job: view.job, view: "review" };
    return view.outcome.kind === "needsTranscript" ? onPage("other") : { kind: "notes", job: view.job, view: "details" };
  }
  if (notes.undone) return onPage("other");
  if (notes.inWord || view.view === "outcome") {
    if (notes.word.missing) return notes.word.restorable ? { kind: "restoreWord" } : onPage("other");
    if (notes.outdated && lesson.state === "ready" && lesson.lectureId) return { kind: "write", update: true };
    if (notes.outdated && lesson.state === "onlyNotes") return { kind: "addText" };
    return notes.word.path ? { kind: "word" } : onPage("other");
  }
  if (notes.declined) return onPage("other");
  if (lesson.number === null && lesson.registryId) return { kind: "number" };
  return lesson.lectureId ? { kind: "write", update: false } : onPage("other");
}

export function nextStep(item: LibraryItem, lesson: LessonDetail | null): NextStep {
  if (item.hidden) return item.lessonId ? { kind: "restore" } : NONE;
  if (item.unassigned) return item.recordings.length + item.transcripts.length > 0 ? { kind: "course" } : NONE;
  if (!lesson) {
    const ready = item.recordings.find((recording) => recording.can_transcribe === true && (recording.transcription_status ?? "NOT_STARTED") === "NOT_STARTED");
    return ready ? { kind: "transcribe", recordingId: ready.id } : NONE;
  }
  if (lesson.notesBlock) return onPage("confirmFiles");
  if (canProcess(lesson)) return { kind: "process", again: lesson.state === "transcriptProblem" };
  switch (lesson.state) {
    case "removed":
      return NONE;
    case "ready":
    case "onlyNotes":
      return notesStep(lesson);
    case "transcribing":
      // Heard by the job that writes the notes too: its window says how far it is.
      return lesson.transcriptionJob?.kind === "lesson" ? { kind: "notes", job: lesson.transcriptionJob, view: "progress" } : { kind: "none", busy: true };
    case "recording":
      return NONE;
    case "notTranscribed":
      if (lesson.setAside || lesson.leftOut) return onPage("other");
      return lesson.trouble ? onPage("problem") : { kind: "transcribe" };
    case "transcriptProblem":
      return onPage("problem");
    case "noAudio":
      return item.upcoming || lesson.setAside ? NONE : { kind: "addAudio" };
    case "inCloud":
    case "lostAudio":
    case "chooseSource":
      return onPage(lesson.state);
  }
}
