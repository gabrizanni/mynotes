import { Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Banner, Button } from "../../components";
import { useI18n } from "../../i18n";
import { isTauriRuntime } from "../../rpc/transports/tauri";
import { releaseUrl } from "../releaseUrl";
import { MIC_TEST_SECONDS } from "./model";
import styles from "./Onboarding.module.css";
import { playableUrl } from "./platform";

export interface Playback {
  playing: boolean;
  position: number;
  duration: number;
  /** It was heard: the sound started, not only the button. */
  played: boolean;
  /** The file cannot be opened, or the computer does not play it. */
  failed: boolean;
  toggle: () => void;
}

const SILENT = { playing: false, position: 0, duration: MIC_TEST_SECONDS, played: false, failed: false };

/**
 * In-app player for the microphone test. Inside Tauri it plays the real file through the asset
 * protocol; in the browser mock there is no file, so time advances without sound.
 */
export function usePlayback(path: string | null): Playback {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [state, setState] = useState(SILENT);

  useEffect(() => {
    let cancelled = false;
    let source: string | null = null;
    audio.current = null;
    setState(SILENT);
    if (!path) return undefined;
    void playableUrl(path).then((url) => {
      if (cancelled) return releaseUrl(url);
      source = url;
      if (!url) {
        if (isTauriRuntime()) setState({ ...SILENT, failed: true });
        return;
      }
      const element = new Audio(url);
      element.addEventListener("timeupdate", () => setState((current) => ({ ...current, position: element.currentTime })));
      element.addEventListener("loadedmetadata", () => setState((current) => ({ ...current, duration: Number.isFinite(element.duration) ? element.duration : current.duration })));
      element.addEventListener("playing", () => setState((current) => ({ ...current, playing: true, played: true, failed: false })));
      element.addEventListener("pause", () => setState((current) => ({ ...current, playing: false })));
      element.addEventListener("ended", () => setState((current) => ({ ...current, playing: false, position: 0 })));
      element.addEventListener("error", () => setState((current) => ({ ...current, playing: false, failed: true })));
      audio.current = element;
    });
    return () => {
      cancelled = true;
      audio.current?.pause();
      releaseUrl(source);
    };
  }, [path]);

  // Mock: no audio element, so advance the clock while "playing".
  useEffect(() => {
    if (!state.playing || audio.current) return undefined;
    const timer = setInterval(() => {
      setState((current) => {
        const position = current.position + 0.25;
        return position >= current.duration ? { ...current, playing: false, position: 0 } : { ...current, position };
      });
    }, 250);
    return () => clearInterval(timer);
  }, [state.playing]);

  const toggle = () => {
    const element = audio.current;
    if (element) {
      if (!element.paused) element.pause();
      else void element.play().catch(() => setState((current) => ({ ...current, playing: false, failed: true })));
    } else if (isTauriRuntime()) {
      // Still opening: nothing sounds, so nothing was heard.
    } else setState((current) => ({ ...current, playing: !current.playing, played: true }));
  };
  return { ...state, toggle };
}

export function TestPlayer({ playback }: { playback: Playback }) {
  const { t, format } = useI18n();
  const m = t.onboarding.microphone;
  return (
    <>
      <div className={styles.player} role="group" aria-label={m.player}>
        <Button variant="soft" icon={playback.playing ? Pause : Play} disabled={playback.failed} onClick={playback.toggle}>
          {playback.playing ? m.pause : m.play}
        </Button>
        <span className={styles.playerTime}>
          {format.clock(playback.position)} / {format.clock(playback.duration)}
        </span>
      </div>
      {playback.failed && <Banner tone="danger">{m.playFailed}</Banner>}
    </>
  );
}
