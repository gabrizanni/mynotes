import { Pause, Play, RotateCcw, RotateCw } from "lucide-react";
import { useEffect, useId, useRef, useState, type Dispatch } from "react";

import { Banner, Button, Card, IconButton, Segmented, Slider } from "../../components";
import { useI18n } from "../../i18n";
import type { LibraryRecording } from "../../rpc";
import { isTauriRuntime } from "../../rpc/transports/tauri";
import { releaseUrl } from "../releaseUrl";
import { RATES, SKIP_SECONDS, type PlayerAction, type PlayerState, type Rate } from "./model";
import styles from "./Lesson.module.css";

/**
 * Drives real playback inside the app (an <audio> on the converted file URL). In the browser
 * preview there is no file to play, so a clock advances the position instead: the controls,
 * keys and transcript seeking behave the same.
 */
function useAudioEngine(path: string | null, state: PlayerState, dispatch: Dispatch<PlayerAction>) {
  // State, not a ref: Play can come before the file is open, and must start it once it is.
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  const tauri = isTauriRuntime();

  useEffect(() => {
    if (!tauri || !path) return undefined;
    let element: HTMLAudioElement | null = null;
    let source: string | null = null;
    let cancelled = false;
    // Refused by Rust (outside the recording folders), gone, or a format this computer cannot play.
    const fail = () => {
      if (cancelled) return;
      setFailed(true);
      dispatch({ type: "pause" });
    };
    const attach = (url: string) => {
      if (cancelled) return releaseUrl(url);
      source = url;
      element = new Audio(url);
      element.preload = "metadata";
      element.addEventListener("timeupdate", () => element && !cancelled && dispatch({ type: "tick", position: element.currentTime }));
      element.addEventListener("loadedmetadata", () => element && !cancelled && Number.isFinite(element.duration) && dispatch({ type: "duration", duration: element.duration }));
      element.addEventListener("ended", () => !cancelled && dispatch({ type: "ended" }));
      element.addEventListener("error", fail);
      setAudio(element);
    };
    // Rust allows this one file in the asset scope first.
    void import("../../rpc/native")
      .then((native) => native.playableUrl(path))
      .then(attach)
      .catch(fail);
    return () => {
      cancelled = true;
      element?.pause();
      releaseUrl(source);
      setAudio(null);
      setFailed(false);
    };
  }, [tauri, path, round, dispatch]);

  // Simulated clock for the browser preview.
  const position = useRef(state.position);
  position.current = state.position;
  useEffect(() => {
    if (tauri || !state.playing) return undefined;
    const step = 0.25;
    const timer = setInterval(() => dispatch({ type: "tick", position: position.current + step * state.rate }), step * 1000);
    return () => clearInterval(timer);
  }, [tauri, state.playing, state.rate, dispatch]);

  useEffect(() => {
    if (failed && state.playing) dispatch({ type: "pause" });
    if (!audio || failed) return;
    audio.playbackRate = state.rate;
    if (Math.abs(audio.currentTime - state.position) > 0.75) audio.currentTime = state.position;
    if (state.playing && audio.paused) void audio.play().catch(() => dispatch({ type: "pause" }));
    if (!state.playing && !audio.paused) audio.pause();
  }, [audio, failed, state.playing, state.rate, state.position, dispatch]);

  return { preview: !tauri, failed, retry: () => setRound((value) => value + 1) };
}

export interface AudioPlayerProps {
  recording: LibraryRecording;
  alternatives: readonly LibraryRecording[];
  state: PlayerState;
  dispatch: Dispatch<PlayerAction>;
  onUseForTranscription?: (recording: LibraryRecording) => void;
}

export function AudioPlayer({ recording, alternatives, state, dispatch, onUseForTranscription }: AudioPlayerProps) {
  const { t, format } = useI18n();
  const p = t.lesson.player;
  const { preview, failed, retry } = useAudioEngine(recording.path, state, dispatch);
  const hintId = useId();
  const rowId = useId();
  const position = format.clock(state.position);
  const duration = format.clock(state.duration);

  return (
    <Card padding="none" className={styles.player} aria-label={p.label} as="section">
      <div className={styles.playerMain}>
        <IconButton
          variant="soft"
          label={state.playing ? p.pause : p.play}
          icon={state.playing ? Pause : Play}
          aria-describedby={hintId}
          disabled={failed}
          onClick={() => dispatch({ type: "toggle" })}
        />
        <div className={styles.playerTrack}>
          <div className={styles.playerTimes}>
            <span className={styles.time}>{position}</span>
            <span className={styles.timeMuted}>{duration}</span>
          </div>
          <Slider
            label={p.position}
            value={state.position}
            max={state.duration}
            step={1}
            valueText={p.positionText(position, duration)}
            onChange={(to) => dispatch({ type: "seek", to })}
          />
        </div>
      </div>
      <div className={styles.playerControls}>
        <div className={styles.skips}>
          <IconButton label={p.back} icon={RotateCcw} onClick={() => dispatch({ type: "skip", by: -SKIP_SECONDS })} />
          <IconButton label={p.forward} icon={RotateCw} onClick={() => dispatch({ type: "skip", by: SKIP_SECONDS })} />
        </div>
        <Segmented<`${Rate}`>
          label={p.speed}
          hideLabel
          value={`${state.rate}`}
          onChange={(value) => dispatch({ type: "rate", rate: Number(value) as Rate })}
          options={RATES.map((rate) => ({ value: `${rate}` as const, label: `${rate}×` }))}
        />
        <p id={hintId} className={styles.playerHint}>
          {preview ? p.preview : p.keys}
        </p>
      </div>
      {failed && (
        <Banner tone="danger" action={{ label: t.common.retry, onSelect: retry }}>
          {p.failed}
        </Banner>
      )}
      {alternatives.length > 0 && (
        <div className={styles.alternatives}>
          <p className={styles.alternativesTitle}>{p.alternatives}</p>
          <ul role="list" className={styles.alternativeList}>
            {alternatives.map((alternative) => (
              <li key={alternative.id} className={styles.alternative}>
                <span className={styles.alternativeText}>
                  <span id={`${rowId}${alternative.id}`} className={styles.alternativeName}>
                    {alternative.title}
                  </span>
                  <span className={styles.timeMuted}>{format.clock(alternative.duration ?? 0)}</span>
                </span>
                {onUseForTranscription && (
                  <Button variant="ghost" size="sm" about={`${rowId}${alternative.id}`} onClick={() => onUseForTranscription(alternative)}>
                    {p.useForTranscription}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
