import { LoaderCircle, Mic } from "lucide-react";
import { useState } from "react";

import { Banner, Card, Icon } from "../../../components";
import { useI18n } from "../../../i18n";
import { runJob } from "../../../rpc/jobs";
import { shallowEqual, useActions, useAppState, useRpc } from "../../../state";
import { recordingWords } from "../../useRecoverAudio";
import { useWhy } from "../../useWhy";
import { useOnboarding } from "../controller";
import { MIC_TEST_SECONDS, micPhase, type CaptureSessionLike } from "../model";
import styles from "../Onboarding.module.css";
import { openSystemSettings, osFamily } from "../platform";
import { StepLayout } from "../StepLayout";
import { TestPlayer, usePlayback } from "../TestPlayer";

/** 10 · Microphone: explain before the OS prompt, record, play back, confirm. */
export function MicrophoneStep() {
  const { t, lang, format } = useI18n();
  const rpc = useRpc();
  const { ui, capture } = useActions();
  const why = useWhy();
  const { record, update, complete, skip, now } = useOnboarding();
  const m = t.onboarding.microphone;
  const runtime = useAppState((state) => state.capture.dashboard?.runtime ?? null, shallowEqual);
  const automatic = useAppState((state) => state.capture.dashboard?.enabled === true && !state.capture.dashboard.paused);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const sessions: readonly CaptureSessionLike[] = runtime?.sessions ?? [];
  const { phase, audio, startedAt, failure } = micPhase({
    permission: runtime?.microphonePermission,
    requested: record.micTestAt !== null,
    current: runtime?.currentSession ?? null,
    exporting: runtime?.exporting === true,
    sessions,
    requestedAt: record.micTestAt,
    now: now.getTime(),
  });
  const playback = usePlayback(phase === "recorded" ? audio : null);

  const start = async () => {
    setError(null);
    setStarting(true);
    try {
      // Recorder on with the schedule paused, then a fixed 60 s test (UX-SPEC §2 step 10).
      // Lessons that already record by themselves go on doing so: a test never turns that off.
      if (!automatic) {
        await runJob(rpc, "capture.enable", undefined);
        await rpc.call("capture.pause");
      }
      // From before the call: an earlier test must never pass for this one.
      const micTestAt = Date.now();
      await rpc.call("capture.test");
      update((current) => ({ ...current, micTestAt }));
    } catch (error) {
      setError(why(error, m.failed));
    } finally {
      setStarting(false);
      void capture.refresh();
    }
  };

  const confirm = async () => {
    if (!audio) return;
    if (!playback.played) {
      setError(m.listenFirst);
      return;
    }
    setConfirming(true);
    try {
      await rpc.call("capture.confirmTest", { audio, audibleConfirmed: true });
      complete("microphone");
    } catch (error) {
      setError(why(error, m.confirmFailed));
    } finally {
      setConfirming(false);
    }
  };

  const openSettings = async (pane: "privacy" | "sound") => {
    const opened = await openSystemSettings(pane);
    if (!opened) ui.toast({ message: m.settingsOutsideApp, tone: "neutral" });
  };

  const elapsed = startedAt ? Math.max(0, (now.getTime() - Date.parse(startedAt)) / 1000) : 0;
  const remaining = Math.max(0, MIC_TEST_SECONDS - elapsed);
  const skipAction = { label: t.onboarding.window.skip, onSelect: () => skip("microphone") };

  let primary: { label: string; onSelect: () => void; loading?: boolean } | null = { label: m.test, onSelect: () => void start(), loading: starting };
  let secondary = [skipAction];
  if (phase === "recording" || phase === "saving" || phase === "starting") {
    primary = null;
  } else if (phase === "recorded") {
    primary = { label: m.yes, onSelect: () => void confirm(), loading: confirming };
    secondary = [
      // A computer that cannot play it would keep the student here: nothing is confirmed without listening.
      ...(playback.failed ? [skipAction] : []),
      { label: m.change, onSelect: () => void openSettings("sound") },
      { label: m.tryAgain, onSelect: () => void start() },
    ];
  } else if (phase === "denied") {
    primary = { label: m.tryAgain, onSelect: () => void start(), loading: starting };
  }

  const prompt = m.prompt[osFamily()];

  return (
    <StepLayout title={t.onboarding.steps.microphone} lede={m.lede} primary={primary} secondary={secondary} escapeBack={phase !== "recording" && phase !== "starting"}>
      {phase === "denied" && (
        <Banner tone="danger" action={{ label: m.openPrivacy, onSelect: () => void openSettings("privacy") }}>
          {m.denied}
        </Banner>
      )}
      <Card padding="lg">
        <div className={styles.micCard} aria-live="polite">
          <span className={styles.micIcon}>
            <Icon icon={Mic} size={24} />
          </span>
          <h2 className="type-heading">{m.cardTitle}</h2>
          {(phase === "intro" || phase === "denied" || phase === "late") && (
            <>
              <p className="type-body">{prompt}</p>
              <p className={styles.note}>{m.testBody}</p>
            </>
          )}
          {phase === "starting" && (
            <p className={styles.liveLine}>
              <Icon icon={LoaderCircle} size={20} className={styles.spin} />
              {m.starting}
            </p>
          )}
          {phase === "recording" && (
            <>
              <span className={styles.live}>
                <span className={styles.liveDot} aria-hidden="true" />
                {m.recording}
              </span>
              <p className={styles.timer}>
                <span className={styles.timerValue} role="timer" aria-label={m.remaining(format.clock(remaining))}>
                  {format.clock(remaining)}
                </span>
                <span className="text-muted" aria-hidden="true">
                  {m.left}
                </span>
              </p>
              <p className={styles.note}>{m.testBody}</p>
            </>
          )}
          {phase === "saving" && (
            <p className={styles.liveLine}>
              <Icon icon={LoaderCircle} size={20} className={styles.spin} />
              {m.saving}
            </p>
          )}
          {phase === "recorded" && (
            <>
              <TestPlayer playback={playback} />
              <p className={styles.question}>{m.question}</p>
            </>
          )}
        </div>
      </Card>
      {(error !== null || phase === "late") && <Banner tone="danger">{error ?? (failure ? recordingWords(lang, failure) : m.failed)}</Banner>}
    </StepLayout>
  );
}
