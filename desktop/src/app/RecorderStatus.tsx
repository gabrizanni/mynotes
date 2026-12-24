import { Mic, MicOff } from "lucide-react";

import { Icon } from "../components";
import { cx } from "../design/cx";
import { useI18n } from "../i18n";
import { liveRecording } from "../rpc/recorder";
import { routeToHash, useAppState } from "../state";
import styles from "./Shell.module.css";
import { useNow } from "./useNow";

/** Sidebar recorder row: "Next: Statistics 10:15", the live clock, or the problem. */
export function RecorderStatus() {
  const { t, format } = useI18n();
  const dashboard = useAppState((state) => state.capture.dashboard);
  const now = useNow(1000);
  const href = routeToHash({ name: "settings", section: "recording" });
  if (!dashboard) return null;

  const runtime = dashboard.runtime;
  const underWay = liveRecording(dashboard);
  const live = underWay && !underWay.waiting ? underWay.session : null;
  const blocked = runtime.microphonePermission === "DENIED" || runtime.microphonePermission === "RESTRICTED" || (dashboard.enabled && dashboard.running === false);
  let content;
  let words: string;
  if (live?.actualStart) {
    const elapsed = format.clock((now.getTime() - Date.parse(live.actualStart)) / 1000);
    words = t.nav.recorderLive(elapsed);
    content = (
      <>
        <span className={styles.liveDot} aria-hidden="true" />
        <span className={cx(styles.statusText, styles.statusLive)}>{words}</span>
      </>
    );
  } else if (blocked) {
    words = t.nav.recorderProblem;
    content = (
      <>
        <Icon icon={MicOff} size={20} className={styles.statusProblem} />
        <span className={cx(styles.statusText, styles.statusProblem)}>{words}</span>
      </>
    );
  } else if (underWay) {
    words = t.nav.recorderWaiting;
    content = (
      <>
        <Icon icon={MicOff} size={20} className={styles.statusProblem} />
        <span className={cx(styles.statusText, styles.statusProblem)}>{words}</span>
      </>
    );
  } else if (runtime.exporting) {
    words = t.nav.recorderSaving;
    content = (
      <>
        <Icon icon={Mic} size={20} />
        <span className={styles.statusText}>{words}</span>
      </>
    );
  } else {
    const next = dashboard.events.find((event) => event.eligibility === "SCHEDULED" && Date.parse(event.startsAt) > now.getTime());
    const name = next?.courseCode ? (dashboard.courses.find((course) => course.code === next.courseCode)?.name ?? next.title) : next?.title;
    const start = next ? new Date(next.startsAt) : null;
    const sameDay = start ? start.toDateString() === now.toDateString() : false;
    words = !dashboard.enabled
      ? t.nav.recorderOff
      : dashboard.paused
        ? t.nav.recorderPaused
        : next && name && start
          ? t.nav.recorderNext(name, sameDay ? format.time(start) : `${format.weekday(start)} ${format.time(start)}`)
          : t.nav.recorderIdle;
    content = (
      <>
        <Icon icon={dashboard.enabled && !dashboard.paused ? Mic : MicOff} size={20} />
        <span className={styles.statusText}>{words}</span>
      </>
    );
  }
  return (
    <a className={styles.statusRow} href={href} title={words}>
      <span className="visually-hidden">{t.nav.recorderLabel}: </span>
      {content}
    </a>
  );
}
