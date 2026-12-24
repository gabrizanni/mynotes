import { useEffect, useRef } from "react";

import { useStartRecording } from "../features/useStartRecording";
import { useStopRecording } from "../features/useStopRecording";
import { liveRecording } from "../rpc/recorder";
import { isTauriRuntime } from "../rpc/transports/tauri";
import { useActions, useAppStore } from "../state";

/**
 * The tray, the global shortcut and `mynotes-desktop --action record-dialog` ask to record: it starts at once, on
 * Today, where it can be seen and stopped. Asked again while a lesson is recorded, it stops.
 */
export function useRecordRequest(): void {
  const actions = useActions();
  const { store } = useAppStore();
  const start = useStartRecording();
  const stop = useStopRecording();
  const asked = async () => {
    if (store.getState().capture.pendingAction) return; // The keys held down ask many times.
    actions.ui.navigate({ name: "today" });
    await actions.capture.refresh(); // A window opened by the request knows nothing of the recorder yet.
    if (store.getState().capture.pendingAction) return;
    await (liveRecording(store.getState().capture.dashboard) ? stop() : start());
  };
  const latest = useRef(asked);
  useEffect(() => {
    latest.current = asked;
  });
  useEffect(() => {
    if (!isTauriRuntime()) return undefined;
    let off: (() => void) | null = null;
    let gone = false;
    const act = (action: string | null) => {
      if (!gone && action === "record-dialog") void latest.current();
    };
    void import("../rpc/native")
      .then(async (native) => {
        if (gone) return;
        off = native.onAppAction(act);
        act(await native.takePendingAction());
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      off?.();
    };
  }, []);
}
