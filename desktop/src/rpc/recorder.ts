import type { CaptureDashboard, CaptureSession } from "./schema";

/**
 * The recording under way, or null. `waiting`: its microphone went away; the recorder tries again by itself until
 * the lesson ends, and the student can stop it as if it were recording (docs/CAPTURE.md, `waitingSession`).
 */
export interface LiveRecording {
  readonly session: CaptureSession;
  readonly waiting: boolean;
}

export function liveRecording(dashboard: CaptureDashboard | null): LiveRecording | null {
  if (dashboard?.running !== true) return null;
  const { recording, currentSession, waitingSession } = dashboard.runtime;
  if (recording === true) return currentSession ? { session: currentSession, waiting: false } : null;
  return waitingSession ? { session: waitingSession, waiting: true } : null;
}

/** The recording chip of the lesson that `live` is about. */
export const liveStatus = (live: LiveRecording): "RECORDING" | "MIC_WAITING" => (live.waiting ? "MIC_WAITING" : "RECORDING");
