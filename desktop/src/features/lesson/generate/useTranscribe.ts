import { useCallback, useEffect, useMemo, useRef } from "react";

import { useI18n } from "../../../i18n";
import { lectureIdOfLesson, recordingsOf } from "../../../rpc/lessons";
import { shallowEqual, useActions, useAppState, useRpc } from "../../../state";
import { troubleWords } from "../../audioTrouble";
import { useWhy } from "../../useWhy";
import { isLocal, transcribingLectures } from "../model";
import { jobLessonNumbers } from "./model";
import { afterTranscriptions } from "./watch";

export interface Transcribe {
  /** It is being heard now, whoever asked for it. */
  hearing: (lectureId: string) => boolean;
  /** There is no audio here to hear: a file has to be added first. */
  silent: (lectureId: string) => boolean;
  start: (lectureIds: readonly string[]) => Promise<void>;
}

/** Transcribing the lessons that miss it. Notes never start by themselves afterwards: a toast says they can. `watched`: the sheet is open, and shows it. */
export function useTranscribe(watched: boolean): Transcribe {
  const { t, lang } = useI18n();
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
      const o = t.lesson.outcome;
      const numbers = jobLessonNumbers({ lectureIds: [...lectureIds] });
      const lessons = t.lesson.lessonsLabel(numbers);
      try {
        const ids: string[] = [];
        for (const lectureId of lectureIds) ids.push((await rpc.call("transcription.run", { lectureId })).jobId);
        actions.ui.toast({ message: t.lesson.states.started, tone: "neutral" });
        const [first] = lectureIds;
        afterTranscriptions(
          rpc,
          ids,
          () => {
            if (!shown.current) actions.ui.toast({ message: o.transcriptReady(lessons, numbers.length), tone: "success", ...(first ? { action: { label: t.lesson.generateNotes, run: () => actions.ui.navigate({ name: "lesson", id: first }) } } : {}) });
          },
          (refusal) => actions.ui.toast({ message: troubleWords(t, lang, refusal ? { code: refusal.code, words: refusal.message } : null) ?? o.transcriptFailed(lessons), tone: "danger", action: { label: t.lesson.generate.openActivity, run: () => actions.ui.navigate({ name: "activity" }) } }),
        );
      } catch (error) {
        actions.ui.toast({ message: why(error, t.lesson.states.startError), tone: "danger" });
      }
    },
    [rpc, actions, t, lang, why],
  );

  return useMemo(() => {
    const silent = (lectureId: string) => {
      const lesson = library?.lessons?.find((row) => !row.hidden && lectureIdOfLesson(row) === lectureId);
      return lesson !== undefined && !recordingsOf(lesson, library).some(isLocal);
    };
    return { hearing: (lectureId: string) => active.includes(lectureId), silent, start };
  }, [active, library, start]);
}
