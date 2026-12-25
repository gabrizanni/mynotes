/**
 * Follow a notes job after the sheet closes: the toast that ends it (which opens the Word of a
 * finished update) appears wherever the student is, because the subscription lives on the RPC
 * client, not on a mounted screen.
 */
import type { Lang, Messages } from "../../../i18n";
import type { Job, RpcClient } from "../../../rpc";
import { finishedFields, jobState } from "../../../rpc/jobs";
import type { CourseWord } from "../../../rpc/lessons";
import type { AppActions } from "../../../state";
import { jobLessonNumbers, lessonsOf, outcomeOf } from "./model";
import { outcomeWords } from "./texts";

export interface WatchContext {
  rpc: RpcClient;
  actions: AppActions;
  t: Messages;
  lang: Lang;
  course: string;
  /** "Lesson 7" / "Lessons 5–7". */
  lessons: string;
  count: number;
  /** Lesson page to open from the toast. */
  lectureId: string;
  assistant: string;
  openWord: (word: CourseWord) => void;
  /** True while the sheet shows this job, so the toast would repeat it. */
  isShown: () => boolean;
}

/** `without`: the lessons it was asked for and could not write. */
export function completedToast({ actions, t, lessons, count, without = [], openWord }: Pick<WatchContext, "actions" | "t" | "lessons" | "count"> & { without?: readonly number[]; openWord: () => void }): void {
  const o = t.lesson.outcome;
  const message = [o.completed(lessons, count), without.length > 0 && o.notReady(t.lesson.lessonsLabel(without), without.length)].filter(Boolean).join(" ");
  actions.ui.toast({ message, tone: without.length > 0 ? "warning" : "success", action: { label: t.lesson.outcome.openInWord, run: openWord } });
}

export function watchNotesJob(jobId: string, ctx: WatchContext): () => void {
  const off = ctx.rpc.on("job.finished", (event) => {
    if (event.jobId !== jobId) return;
    off();
    const ended = { jobId, kind: "notes", startedAt: "", ...finishedFields(event, new Date().toISOString()) };
    const outcome = outcomeOf(ended);
    // The sheet says it better, with the button that goes on.
    if (!outcome || ctx.isShown()) return;
    // Not all those asked for may be written. An engine that names none leaves what was asked.
    const about = jobLessonNumbers({ lectureIds: lessonsOf(ended) });
    const subject = about.length > 0 ? { ...ctx, lessons: ctx.t.lesson.lessonsLabel(about), count: about.length } : ctx;
    if (outcome.kind === "completed" || outcome.kind === "warnings") {
      completedToast({ ...subject, without: outcome.without, openWord: () => ctx.openWord({ path: ended.word ?? null, missing: false }) });
      return;
    }
    if (outcome.kind === "unchanged") {
      ctx.actions.ui.toast({ message: outcomeWords(ctx.t, ctx.lang, outcome, subject).headline, tone: "neutral", action: { label: ctx.t.lesson.outcome.openInWord, run: () => ctx.openWord({ path: ended.word ?? null, missing: false }) } });
      return;
    }
    ctx.actions.ui.toast({
      message: outcomeWords(ctx.t, ctx.lang, outcome, subject).headline,
      tone: outcome.tone === "danger" ? "danger" : "warning",
      action: { label: ctx.t.lesson.rail.seeDetails, run: () => ctx.actions.ui.navigate({ name: "lesson", id: ctx.lectureId }) },
    });
  });
  return off;
}

/** Calls `onReady` once every transcription job succeeded, or `onFail` at the first that did not, with the engine's reason if it gave one. */
export function afterTranscriptions(rpc: RpcClient, jobIds: readonly string[], onReady: () => void, onFail: (refusal: Job["refusal"]) => void): () => void {
  const pending = new Set(jobIds);
  const off = rpc.on("job.finished", (event) => {
    if (!pending.has(event.jobId)) return;
    if (jobState(event.state) !== "succeeded") {
      off();
      onFail(finishedFields(event, "").refusal);
      return;
    }
    pending.delete(event.jobId);
    if (pending.size === 0) {
      off();
      onReady();
    }
  });
  return off;
}
