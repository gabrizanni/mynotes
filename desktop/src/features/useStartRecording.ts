import { useCallback } from "react";

import { useI18n } from "../i18n";
import { liveRecording } from "../rpc/recorder";
import { useActions, useAppStore } from "../state";
import { recordingStart, startsByItself } from "./calendar/model";
import { useWhy } from "./useWhy";

/**
 * Records now a lesson that is in no calendar, and says it where the student is when it does not start. Just before a
 * lesson that starts by itself it asks first: this recording would take its place, and leave it without its own.
 * `started`: when something is being recorded, also if the student insisted.
 */
export function useStartRecording(): (started?: () => void) => Promise<void> {
  const { t, format } = useI18n();
  const actions = useActions();
  const why = useWhy();
  const { store } = useAppStore();
  return useCallback(
    async (started) => {
      const record = async () => {
        if (liveRecording(store.getState().capture.dashboard)) return started?.(); // It began while the student was deciding.
        const stamp = new Date();
        const result = await actions.capture.start({ unassigned: true, title: t.today.action.recordingTitle(`${format.dayShort(stamp)} ${format.time(stamp)}`), durationMinutes: 180 });
        if (result.ok) return started?.();
        // Today says it next to its button, until the next try.
        if (store.getState().ui.route.name !== "today") {
          actions.ui.toast({ message: why(result, t.nav.startFailed), tone: "danger", action: { label: t.nav.today, run: () => actions.ui.navigate({ name: "today" }) } });
        }
      };
      const { dashboard } = store.getState().capture;
      const lesson = startsByItself(dashboard, new Date());
      if (!lesson) return record();
      const name = dashboard?.courses.find((course) => course.code === lesson.courseCode)?.name ?? lesson.title;
      const start = recordingStart(lesson);
      const message = start > new Date() ? t.nav.startsByItself(name, format.time(start)) : t.nav.aboutToStart(name);
      actions.ui.toast({ message, tone: "neutral", action: { label: t.nav.recordAnyway, run: () => void record() } });
    },
    [actions, store, t, format, why],
  );
}
