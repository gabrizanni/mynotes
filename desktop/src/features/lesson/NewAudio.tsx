import { useRef } from "react";

import { Banner } from "../../components";
import { useT } from "../../i18n";
import { recordingFile } from "../../rpc/lessons";
import { useActions } from "../../state";
import { useTranscribeParts } from "./generate/useTranscribe";
import type { LessonDetail } from "./model";

/**
 * For a lesson that has a text already: the audio its notes do without, and what to do with it. The
 * lesson's page and Library say it with the same words. Once it is transcribed, ReviewSources asks which text to use.
 */
export function NewAudio({ lesson }: { lesson: LessonDetail }) {
  const t = useT();
  const n = t.lesson.newAudio;
  const actions = useActions();
  const transcribeParts = useTranscribeParts();
  const busy = useRef(false);
  const { ready, hearing, failed } = lesson.unheard;

  const transcribe = async () => {
    if (busy.current) return;
    busy.current = true;
    await transcribeParts(ready);
    busy.current = false;
  };
  const activity = { label: t.lesson.generate.openActivity, onSelect: () => actions.ui.navigate({ name: "activity" }) };

  return (
    <>
      {ready.length > 0 && (
        <Banner tone="info" action={{ label: t.lesson.generate.transcribe, onSelect: () => void transcribe() }}>
          {n.ready(ready.map(recordingFile))}
        </Banner>
      )}
      {hearing.length > 0 && (
        <Banner tone="info" action={activity}>
          {n.hearing(hearing.map(recordingFile))}
        </Banner>
      )}
      {failed.length > 0 && (
        <Banner tone="warning" action={activity}>
          {n.failed(failed.map(recordingFile))}
        </Banner>
      )}
    </>
  );
}
