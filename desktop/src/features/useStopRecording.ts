import { useCallback } from "react";

import { useT } from "../i18n";
import { liveRecording } from "../rpc/recorder";
import { useActions, useAppStore } from "../state";
import { useWhy } from "./useWhy";

/** Stops the recording under way, or the one that waits for its microphone, and says how it went. */
export function useStopRecording(): () => Promise<void> {
  const t = useT();
  const actions = useActions();
  const why = useWhy();
  const { store } = useAppStore();
  return useCallback(async () => {
    const waiting = liveRecording(store.getState().capture.dashboard)?.waiting === true;
    const result = await actions.capture.stop();
    actions.ui.toast(result.ok ? { message: waiting ? t.nav.recorderStopped : t.nav.recorderSaving, tone: "neutral" } : { message: why(result, t.nav.stopFailed), tone: "danger" });
  }, [actions, store, t, why]);
}
