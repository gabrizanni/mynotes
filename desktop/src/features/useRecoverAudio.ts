import { useCallback, useState } from "react";

import { useI18n, type Lang } from "../i18n";
import { refusalInEnglish } from "../i18n/engine.en";
import { useActions } from "../state";
import type { ToastTone } from "../state/slices/ui";
import { usePlacedError } from "./usePlacedError";
import { useWhy } from "./useWhy";

const TONES: Readonly<Record<string, ToastTone>> = { AUDIO_RECOVERED: "success", AUDIO_STILL_AT_IT: "neutral", AUDIO_NOTHING_THERE: "neutral", AUDIO_RECORDING_NOW: "warning" };

/** What the engine says of a recording, in the language of the app. */
export function recordingWords(lang: Lang, said: { code: string; message: string }): string {
  return (lang === "it" ? null : refusalInEnglish(said.code)) ?? said.message;
}

/** "Recover saved audio", wherever it is: asks the recorder, and says how it ended. `failed` goes next to its button. */
export function useRecoverAudio(): { recovering: boolean; failed: string | null; recover: (session?: string) => Promise<void> } {
  const { t, lang } = useI18n();
  const actions = useActions();
  const why = useWhy();
  const [recovering, setRecovering] = useState(false);
  const [failed, place] = usePlacedError();
  const recover = useCallback(
    async (session?: string) => {
      setRecovering(true);
      place(null);
      const result = await actions.capture.recoverAudio(session);
      await actions.capture.refresh();
      setRecovering(false);
      if (!result.ok) return place(why(result, t.settings.recording.recoverFailed));
      if (!result.value) return void actions.ui.toast({ message: t.settings.recording.recoverStarted, tone: "neutral" });
      const tone = TONES[result.value.code];
      const words = recordingWords(lang, result.value);
      if (tone) actions.ui.toast({ message: words, tone });
      else place(words);
    },
    [actions, lang, place, t, why],
  );
  return { recovering, failed, recover };
}
