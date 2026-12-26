import { useCallback, useEffect, useMemo, useRef } from "react";

import { useI18n } from "../../../i18n";
import type { LibraryRecording } from "../../../rpc";
import { lectureIdOfLesson, recordingsOf } from "../../../rpc/lessons";
import { shallowEqual, useActions, useAppState, useRpc } from "../../../state";
import { troubleWords } from "../../audioTrouble";
import { useWhy } from "../../useWhy";
import { isLocal, lessonSource, transcribingLectures, type LessonDetail } from "../model";
import { jobLessonNumbers } from "./model";
import { afterTranscriptions } from "./watch";

export interface Transcribe {
  /** It is being heard now, whoever asked for it. */
  hearing: (lectureId: string) => boolean;
  /** There is no audio here to hear: a file has to be added first. */
  silent: (lectureId: string) => boolean;
  start: (lectureIds: readonly string[]) => Promise<void>;
}

/**
 * Says how these transcriptions end wherever the student is, since notes never start by themselves afterwards.
 * `isShown`: the screen shows it already.
 */
export function useFollowTranscriptions() {
  const { t, lang } = useI18n();
  const actions = useActions();
  const rpc = useRpc();
  return useCallback(
    (jobIds: readonly string[], about: { lessons: string; count: number; pageId: string | undefined; ready?: string }, isShown: () => boolean, failureShown: () => boolean = () => false) => {
      const o = t.lesson.outcome;
      const { lessons, count, pageId, ready } = about;
      afterTranscriptions(
        rpc,
        jobIds,
        () => {
          if (ready) actions.ui.toast({ message: ready, tone: "success" });
          else if (!isShown()) actions.ui.toast({ message: o.transcriptReady(lessons, count), tone: "success", ...(pageId ? { action: { label: t.lesson.generateNotes, run: () => actions.ui.navigate({ name: "lesson", id: pageId }) } } : {}) });
        },
        (refusal) => {
          if (!failureShown()) actions.ui.toast({ message: troubleWords(t, lang, refusal ? { code: refusal.code, words: refusal.message } : null) ?? o.transcriptFailed(lessons), tone: "danger", action: { label: t.lesson.generate.openActivity, run: () => actions.ui.navigate({ name: "activity" }) } });
        },
      );
    },
    [rpc, actions, t, lang],
  );
}

/** Only transcribes this lesson, from its page or from Library. `isShown`: the student is looking at it, and sees how it goes. `again`: it has a text already. */
export function useTranscribeOnly() {
  const { t } = useI18n();
  const follow = useFollowTranscriptions();
  const actions = useActions();
  const why = useWhy();
  const rpc = useRpc();
  return useCallback(
    async (lesson: LessonDetail, isShown: () => boolean, again = false) => {
      const source = lessonSource(lesson);
      if (!source) return;
      try {
        const { jobId } = await rpc.call("transcription.run", again ? { ...source, again } : source);
        const name = lesson.number !== null ? t.common.lesson(lesson.number) : lesson.title;
        actions.ui.toast({ message: t.lesson.states.started, tone: "neutral" });
        follow([jobId], { lessons: name, count: 1, pageId: lesson.id, ...(again ? { ready: t.lesson.again.ready(name) } : {}) }, isShown, isShown);
      } catch (error) {
        actions.ui.toast({ message: why(error, t.lesson.states.startError), tone: "danger" });
      }
    },
    [rpc, actions, t, why, follow],
  );
}

/** Has these recordings heard, by name: the parts of one lesson, or what was added to one that has a text. The texts are chosen or joined later (LessonTexts). */
export function useTranscribeParts() {
  const { t } = useI18n();
  const actions = useActions();
  const why = useWhy();
  return useCallback(
    async (recordings: readonly LibraryRecording[]) => {
      const result = await actions.queue.enqueue(recordings.map((recording) => recording.id));
      actions.ui.toast(result.ok ? { message: t.activity.done.enqueued(result.value.added, result.value.skipped), tone: "success" } : { message: why(result, t.lesson.states.startError), tone: "danger" });
    },
    [actions, t, why],
  );
}

/** Transcribing the lessons that miss it. `watched`: the sheet is open, and shows it. */
export function useTranscribe(watched: boolean): Transcribe {
  const { t } = useI18n();
  const follow = useFollowTranscriptions();
  const actions = useActions();
  const why = useWhy();
  const rpc = useRpc();
  const library = useAppState((state) => state.library.library);
  const active = useAppState((state) => transcribingLectures(Object.values(state.jobs.byId), state.queue.status, state.library.library), shallowEqual);
  const shown = useRef(watched);
  useEffect(() => {
    shown.current = watched;
    return () => {
      shown.current = false;
    };
  }, [watched]);

  const start = useCallback(
    async (lectureIds: readonly string[]) => {
      const numbers = jobLessonNumbers({ lectureIds: [...lectureIds] });
      try {
        const ids: string[] = [];
        for (const lectureId of lectureIds) ids.push((await rpc.call("transcription.run", { lectureId })).jobId);
        actions.ui.toast({ message: t.lesson.states.started, tone: "neutral" });
        follow(ids, { lessons: t.lesson.lessonsLabel(numbers), count: numbers.length, pageId: lectureIds[0] }, () => shown.current);
      } catch (error) {
        actions.ui.toast({ message: why(error, t.lesson.states.startError), tone: "danger" });
      }
    },
    [rpc, actions, t, why, follow],
  );

  return useMemo(() => {
    const silent = (lectureId: string) => {
      const lesson = library?.lessons?.find((row) => !row.hidden && lectureIdOfLesson(row) === lectureId);
      return lesson !== undefined && !recordingsOf(lesson, library).some(isLocal);
    };
    return { hearing: (lectureId: string) => active.includes(lectureId), silent, start };
  }, [active, library, start]);
}
