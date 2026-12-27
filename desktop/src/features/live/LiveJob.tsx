import { useState } from "react";

import { isMac } from "../../app/platform";
import { useNow } from "../../app/useNow";
import { useI18n } from "../../i18n";
import styles from "./Live.module.css";

export interface LiveJobProps {
  /** The engine's stage; a queue job is always TRANSCRIBING. */
  stage: string | null;
  /** The one that writes the notes, by name. */
  assistant?: string;
  /** When this stage began. */
  startedAt: string | null;
  elapsedSeconds?: number | null;
  /** Transcription → Notes → Word, for a job that does them all. */
  showSteps?: boolean;
  /** How long a transcription takes: once in a list is enough. */
  hint?: boolean;
}

function LiveElapsed({ startedAt, elapsedSeconds }: { startedAt: string | null; elapsedSeconds: number | null }) {
  const { t, format } = useI18n();
  const now = useNow(1000);
  // Older queue snapshots can report elapsed time without a start timestamp.
  const [sampledAt] = useState(now);
  if (!startedAt && elapsedSeconds === null) return null;
  const seconds = Math.max(0, Math.floor(startedAt
    ? (now.getTime() - Date.parse(startedAt)) / 1000
    : (elapsedSeconds ?? 0) + (now.getTime() - sampledAt.getTime()) / 1000));
  const minutes = Math.floor(seconds / 60) * 60;
  const duration = minutes ? `${format.minutes(minutes)} ${format.minutes(seconds % 60)}` : format.minutes(seconds);
  return <> · <span className={styles.elapsed}>{t.activity.live.elapsed(duration)}</span></>;
}

/** What is working now, and for how long: the same words and bar in Today, Activity and the lesson's page. */
export function LiveJob({ stage, assistant, startedAt, elapsedSeconds = null, showSteps = false, hint = true }: LiveJobProps) {
  const { t } = useI18n();
  const live = t.activity.live;
  const transcribing = stage === "TRANSCRIBING";
  const buildingWord = stage === "BUILDING_WORD" || stage === "UPDATING_WORD";
  const message = transcribing ? live.transcribing
    : buildingWord ? live.word
    : stage === "GENERATING" && assistant ? live.writing(assistant)
    : stage === "WAITING_FOR_OFFICE" ? live.waitingOffice
    : live.checking;
  const step = buildingWord ? "word" : stage === "GENERATING" || stage === "PREPARING" ? "notes" : "transcription";

  return (
    <span className={styles.live}>
      <span>
        <span role="status">{message}</span>
        <LiveElapsed key={startedAt ?? elapsedSeconds} startedAt={startedAt} elapsedSeconds={elapsedSeconds} />
      </span>
      <span className={styles.liveTrack} aria-hidden="true" />
      {transcribing && hint && <span className={styles.liveHint}>{isMac() ? live.transcriptionHint : live.transcriptionHintProcessor}</span>}
      {showSteps && (
        <span className={styles.steps} role="list">
          {(["transcription", "notes", "word"] as const).map((id, index) => (
            <span key={id} role="listitem" aria-current={id === step ? "step" : undefined}>
              {index > 0 && <span aria-hidden="true"> → </span>}
              {live.steps[id]}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
