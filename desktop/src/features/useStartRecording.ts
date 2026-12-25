import { useCallback } from "react";

import { useI18n } from "../i18n";
import { useActions, useAppStore } from "../state";
import { useWhy } from "./useWhy";

/** Records now a lesson that is in no calendar, and says it where the student is when it does not start: then it gives false. */
export function useStartRecording(): () => Promise<boolean> {
  const { t, format } = useI18n();
  const actions = useActions();
  const why = useWhy();
  const { store } = useAppStore();
  return useCallback(async () => {
    const stamp = new Date();
    const result = await actions.capture.start({ unassigned: true, title: t.today.action.recordingTitle(`${format.dayShort(stamp)} ${format.time(stamp)}`), durationMinutes: 180 });
    // Today says it next to its button, until the next try.
    if (!result.ok && store.getState().ui.route.name !== "today") {
      actions.ui.toast({ message: why(result, t.nav.startFailed), tone: "danger", action: { label: t.nav.today, run: () => actions.ui.navigate({ name: "today" }) } });
    }
    return result.ok;
  }, [actions, store, t, format, why]);
}
