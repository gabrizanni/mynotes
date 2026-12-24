import { CircleAlert, CircleCheck, LoaderCircle, MicOff } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cx } from "../../design/cx";
import { useT, type Messages } from "../../i18n";
import { Icon } from "../Icon";
import styles from "./RecordingCapsule.module.css";

/** Visual states of the floating recorder (UX-SPEC §3 Recording capsule). No fake level bars. */
export type CapsuleState =
  | { kind: "upcoming"; course: string; minutes: number }
  | { kind: "starting" }
  | { kind: "recording"; elapsed: string; title: string }
  /** The microphone went away: the recorder tries again until the lesson ends. */
  | { kind: "waiting"; title: string }
  | { kind: "saving" }
  | { kind: "saved"; duration: string }
  | { kind: "problem"; problem: "microphone" | "failed" };

export interface RecordingCapsuleProps {
  state: CapsuleState;
  /** Force the expanded layout (gallery, focus) instead of hover-to-expand. */
  expanded?: boolean;
  onStop?: () => void;
  onSkip?: () => void;
  onTranscribe?: () => void;
  onFix?: () => void;
}

/** The state in words, without the running clock. */
function spoken(state: CapsuleState, t: Messages): string {
  switch (state.kind) {
    case "upcoming":
      return t.capture.upcoming(state.course, state.minutes);
    case "starting":
      return t.capture.starting;
    case "recording":
      return `${t.status.recording.live}: ${state.title}`;
    case "waiting":
      return t.capture.micWaiting;
    case "saving":
      return t.capture.saving;
    case "saved":
      return t.capture.saved(state.duration);
    case "problem":
      return state.problem === "microphone" ? t.capture.micBlocked : t.capture.failed;
  }
}

export function RecordingCapsule({ state, expanded = false, onStop, onSkip, onTranscribe, onFix }: RecordingCapsuleProps) {
  const t = useT();
  const c = t.capture;
  // Said once for each state. A clock read aloud every second would also end up in the recording.
  const [said, setSaid] = useState(() => ({ kind: state.kind, words: spoken(state, t) }));
  if (said.kind !== state.kind) setSaid({ kind: state.kind, words: spoken(state, t) });
  let status: ReactNode;
  let details: ReactNode = null;
  let action: ReactNode = null;
  const stop = (
    <button type="button" className={cx(styles.action, styles.stop)} onClick={onStop}>
      <span className={styles.stopGlyph} aria-hidden="true" />
      {c.stop}
    </button>
  );

  switch (state.kind) {
    case "upcoming":
      status = <span>{c.upcoming(state.course, state.minutes)}</span>;
      action = onSkip && (
        <button type="button" className={styles.action} onClick={onSkip}>
          {c.skip}
        </button>
      );
      break;
    case "starting":
      status = (
        <span className={styles.status}>
          <Icon icon={LoaderCircle} size={16} className={styles.spinner} />
          {c.starting}
        </span>
      );
      break;
    case "recording":
      status = (
        <span className={styles.status}>
          <span className={styles.dot} aria-hidden="true" />
          <span className={styles.rec}>{c.rec}</span>
          <span className={styles.time}>{state.elapsed}</span>
        </span>
      );
      details = state.title;
      action = stop;
      break;
    case "waiting":
      status = (
        <span className={styles.status}>
          <Icon icon={MicOff} size={16} className={styles.problem} />
          {c.micWaiting}
        </span>
      );
      details = state.title;
      action = stop;
      break;
    case "saving":
      status = (
        <span className={styles.status}>
          <Icon icon={LoaderCircle} size={16} className={styles.spinner} />
          {c.saving}
        </span>
      );
      break;
    case "saved":
      status = (
        <span className={styles.status}>
          <Icon icon={CircleCheck} size={16} className={styles.ok} />
          {c.saved(state.duration)}
        </span>
      );
      action = onTranscribe && (
        <button type="button" className={styles.action} onClick={onTranscribe}>
          {c.transcribe}
        </button>
      );
      break;
    case "problem":
      status = (
        <span className={styles.status}>
          <Icon icon={state.problem === "microphone" ? MicOff : CircleAlert} size={16} className={styles.problem} />
          {state.problem === "microphone" ? c.micBlocked : c.failed}
        </span>
      );
      action = (
        <button type="button" className={styles.action} onClick={onFix}>
          {state.problem === "microphone" ? c.fix : c.details}
        </button>
      );
      break;
  }

  return (
    <div className={cx(styles.capsule, expanded && styles.expanded)} role="group" aria-label={c.label}>
      <span className="visually-hidden" role="status">
        {said.words}
      </span>
      {status}
      {details && (
        <span className={styles.details}>
          <span className={styles.detailsInner}>· {details}</span>
        </span>
      )}
      {action}
    </div>
  );
}
