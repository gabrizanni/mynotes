import { ProgressBar } from "../components";
import { useT, type Messages } from "../i18n";
import { megabytes } from "./onboarding/model";
import type { Download, DownloadId } from "./useDownload";

export function downloadPercent({ stage, progress }: Pick<Download, "stage" | "progress">): number | null {
  return stage === "DOWNLOADING" && progress ? Math.floor((progress.done / progress.total) * 100) : null;
}

const stepLabel = (t: Messages, stage: string | null): string | null => (stage !== null && t.onboarding.setup.steps[stage]) || null;

type Running = Pick<Download, "stage" | "progress"> & ({ id: DownloadId } | { label: string });

/** How far a running download is: the megabytes while they arrive, then the step it is at. */
export function DownloadProgress({ download }: { download: Running }) {
  const t = useT();
  const s = t.onboarding.setup;
  const { stage, progress } = download;
  const label = "label" in download ? download.label : s[download.id];
  if (progress && stage === "DOWNLOADING") {
    return <ProgressBar label={label} value={progress.done} max={progress.total} valueText={s.bytes(megabytes(progress.done), megabytes(progress.total))} />;
  }
  if (progress && stage === "UNPACKING") {
    return <ProgressBar label={stepLabel(t, stage) ?? label} value={progress.done} max={progress.total} valueText={`${Math.floor((progress.done / progress.total) * 100)}%`} />;
  }
  return <p className="type-body">{stepLabel(t, stage) ?? label}</p>;
}
