import { useCallback, useEffect, useState } from "react";

import { useI18n } from "../i18n";
import { refusalInEnglish } from "../i18n/engine.en";
import type { DoctorReport, Job } from "../rpc";
import { shallowEqual, useActions, useAppState, type AppState } from "../state";
import { isWindows } from "./settings/platform";

/** `failed`: the last download did not bring it. */
export type SpeechModelState = "missing" | "downloading" | "failed";

export interface SpeechModel {
  /** Null when it is here, or while nothing is known of it. */
  state: SpeechModelState | null;
  /** What stopped the last download, and what to do. */
  why: string;
  /** Goes on from where the last download was. */
  download: () => void;
}

/** The newest download: no other job of the engine is a `setup`. */
const lastDownload = ({ jobs }: AppState): Job | null => jobs.order.map((id) => jobs.byId[id]).find((job) => job?.kind === "setup") ?? null;

export const downloadingSpeechModel = (state: AppState): boolean => lastDownload(state)?.state === "running";

/** `checking`: the setup check is being read again, and what it said before may be old. */
export function speechModelState(check: DoctorReport["checks"][string] | undefined, download: Job | null, checking: boolean): SpeechModelState | null {
  if (download?.state === "running") return "downloading";
  if (!check || check.status === "ready" || check.model_present === true) return null;
  if (download?.state === "succeeded") return checking ? null : "missing";
  return download ? "failed" : "missing";
}

/** The Windows installer carries everything but the speech model: whether it is here, and the one way to get it. */
export function useSpeechModel(): SpeechModel {
  const { t, lang } = useI18n();
  const { settings } = useActions();
  const { known, doctor, last } = useAppState(
    (state) => ({ known: isWindows() && state.jobs.load.status === "ready", doctor: state.settings.doctor, last: lastDownload(state) }),
    shallowEqual,
  );
  const [asked, setAsked] = useState<"running" | "refused" | null>(null);

  const unread = known && doctor.load.status === "idle";
  useEffect(() => {
    if (unread) void settings.loadDoctor();
  }, [unread, settings]);

  const download = useCallback(() => {
    setAsked("running");
    void settings.installSpeechModel().then((result) => setAsked(result.ok ? null : "refused"));
  }, [settings]);

  const found = known ? speechModelState(doctor.value?.checks.transcription, last, doctor.load.status === "loading") : null;
  const state = asked === "running" ? "downloading" : asked === "refused" && found === "missing" ? "failed" : found;
  const said = last?.refusal && last.refusal.code !== "UNEXPECTED" ? (lang === "it" ? last.refusal.message : refusalInEnglish(last.refusal.code)) : null;
  return { state, why: said ?? t.settings.transcription.downloadFailed, download };
}
