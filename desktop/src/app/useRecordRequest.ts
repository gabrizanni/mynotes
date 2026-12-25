import { useEffect, useRef } from "react";

import { useStartRecording } from "../features/useStartRecording";
import { useStopRecording } from "../features/useStopRecording";
import { useT } from "../i18n";
import { liveRecording } from "../rpc/recorder";
import { isTauriRuntime } from "../rpc/transports/tauri";
import { useActions, useAppStore } from "../state";

/** As long as a request waits for the window (`PENDING_FOR` in actions.rs): later, nobody wants that recording any more. */
export const REQUEST_MS = 30_000;

/**
 * The tray, the global shortcut and `mynotes-desktop --action record-dialog` ask to record: it starts at once, on
 * Today, where it can be seen and stopped. While something is recorded they only show it; the shortcut, pressed again,
 * stops what the student started by hand, and never a lesson of the timetable: the recorder would not take it up again.
 * `stay`: the page has something half done, so the student is told there.
 */
export function useRecordRequest({ stay = false }: { stay?: boolean } = {}): void {
  const t = useT();
  const actions = useActions();
  const { store } = useAppStore();
  const start = useStartRecording();
  const stop = useStopRecording();
  const asked = async (byKeys: boolean) => {
    if (store.getState().capture.pendingAction) return; // The keys held down ask many times.
    const at = Date.now();
    if (!stay) actions.ui.navigate({ name: "today" });
    await actions.capture.refresh(); // A window opened by the request knows nothing of the recorder yet.
    const { pendingAction, dashboard } = store.getState().capture;
    if (pendingAction || Date.now() - at > REQUEST_MS) return;
    const live = liveRecording(dashboard);
    if (byKeys && live?.session.event.sourceID === "manual") return stop();
    const say = () => void (stay && actions.ui.toast({ message: live?.waiting ? t.nav.recorderWaiting : t.nav.recorderRunning, tone: "neutral" }));
    if (live) say();
    else await start(say);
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
      if (!gone && (action === "record-dialog" || action === "record-shortcut")) void latest.current(action === "record-shortcut");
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
