import { useCallback, useState } from "react";

import { useI18n, type Lang } from "../i18n";
import { refusalInEnglish } from "../i18n/engine.en";
import { useActions } from "../state";
import type { ToastTone } from "../state/slices/ui";
import { useWhy } from "./useWhy";

const TONES: Readonly<Record<string, ToastTone>> = { AUDIO_RECOVERED: "success", AUDIO_STILL_AT_IT: "neutral", AUDIO_NOTHING_THERE: "neutral", AUDIO_RECORDING_NOW: "warning" };

/** What the engine says of a recording, in the language of the app. */
export function recordingWords(lang: Lang, said: { code: string; message: string }): string {
  return (lang === "it" ? null : refusalInEnglish(said.code)) ?? said.message;
}

/** "Recover saved audio", wherever it is: asks the recorder, and says how it ended. */
export function useRecoverAudio(): { recovering: boolean; recover: (session?: string) => Promise<void> } {
  const { t, lang } = useI18n();
  const actions = useActions();
  const why = useWhy();
  const [recovering, setRecovering] = useState(false);
  const recover = useCallback(
    async (session?: string) => {
      setRecovering(true);
      const result = await actions.capture.recoverAudio(session);
      await actions.capture.refresh();
      setRecovering(false);
      if (!result.ok) actions.ui.toast({ message: why(result, t.settings.recording.recoverFailed), tone: "danger" });
      else if (!result.value) actions.ui.toast({ message: t.settings.recording.recoverStarted, tone: "neutral" });
      else actions.ui.toast({ message: recordingWords(lang, result.value), tone: TONES[result.value.code] ?? "danger" });
    },
    [actions, lang, t, why],
  );
  return { recovering, recover };
}
