import { useCallback, useEffect, useState } from "react";

import { useI18n } from "../i18n";
import { refusalInEnglish } from "../i18n/engine.en";
import type { DoctorReport, Job } from "../rpc";
import { shallowEqual, useActions, useAppState, type AppState } from "../state";
import { isWindows } from "./settings/platform";

/** What the Windows installer does not carry: the speech model, and a LibreOffice for a computer without one. */
export type DownloadId = "speech" | "office";
/** `failed`: the last download did not bring it. */
export type DownloadState = "missing" | "downloading" | "failed";

export interface Download {
  id: DownloadId;
  /** Null when it is here, or while nothing is known of it. */
  state: DownloadState | null;
  /** The first setup starts it by itself: it is missing, or it is a LibreOffice of this computer that MyNotes has not tried yet. */
  due: boolean;
  /** What stopped the last download, and what to do. */
  why: string;
  /** The engine's stage, and how far it is: bytes, or files while it unpacks them. */
  stage: string | null;
  progress: Job["progress"];
  /** Goes on from where the last download was. */
  start: () => void;
}

const KINDS: Record<DownloadId, string> = { speech: "speech-model", office: "office" };
type Check = DoctorReport["checks"][string] | undefined;

const lastJob = ({ jobs }: AppState, id: DownloadId): Job | null => jobs.order.map((job) => jobs.byId[job]).find((job) => job?.kind === KINDS[id]) ?? null;

export const isDownloading = (id: DownloadId) => (state: AppState): boolean => lastJob(state, id)?.state === "running";

/** `checking`: the setup check is being read again, and what it said before may be old. */
export function downloadState(id: DownloadId, check: Check, last: Job | null, checking: boolean): DownloadState | null {
  if (last?.state === "running") return "downloading";
  if (!check || check.status === "ready") return null;
  const stopped = last !== null && last.state !== "succeeded";
  // A LibreOffice that is here can be one that does not start: that is what the last job says.
  if (id === "speech" ? check.model_present === true : typeof check.executable === "string" && !stopped) return null;
  if (last?.state === "succeeded") return checking ? null : "missing";
  return stopped ? "failed" : "missing";
}

export function useDownload(id: DownloadId): Download {
  const { t, lang } = useI18n();
  const { settings } = useActions();
  const { known, doctor, last } = useAppState(
    (state) => ({ known: isWindows() && state.jobs.load.status === "ready", doctor: state.settings.doctor, last: lastJob(state, id) }),
    shallowEqual,
  );
  const [asked, setAsked] = useState<"running" | "refused" | null>(null);

  const unread = known && doctor.load.status === "idle";
  useEffect(() => {
    if (unread) void settings.loadDoctor();
  }, [unread, settings]);

  const start = useCallback(() => {
    setAsked("running");
    void (id === "speech" ? settings.installSpeechModel() : settings.installOffice()).then((result) => setAsked(result.ok ? null : "refused"));
  }, [settings, id]);

  const check = doctor.value?.checks[id === "speech" ? "transcription" : "word"];
  const found = known ? downloadState(id, check, last, doctor.load.status === "loading") : null;
  const state = asked === "running" ? "downloading" : asked === "refused" && found === "missing" ? "failed" : found;
  const untried = known && id === "office" && last === null && check !== undefined && check.status !== "ready";
  const said = last?.refusal && last.refusal.code !== "UNEXPECTED" ? (lang === "it" ? last.refusal.message : refusalInEnglish(last.refusal.code)) : null;
  const running = last?.state === "running" ? last : null;
  return {
    id,
    state,
    due: state === "missing" || state === "failed" || (state === null && untried),
    why: said ?? (id === "speech" ? t.settings.transcription.downloadFailed : t.settings.diagnostics.officeFailed),
    stage: running?.stage ?? null,
    progress: running?.progress ?? null,
    start,
  };
}
