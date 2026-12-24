import type { RpcClient } from "./client";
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

export type RecordingFailure = NonNullable<CaptureSession["failure"]>;

/** The attempt at one of these calendar events that failed, when it is the last one the recorder made. */
export function failedAttempt(eventIds: readonly string[], dashboard: CaptureDashboard | null): CaptureSession | null {
  const last = dashboard?.runtime.sessions?.findLast((session) => eventIds.includes(session.event.id));
  return last?.status === "FAILED" || last?.status === "INTERRUPTED" ? last : null;
}

/** After this long the engine has answered, or it never will (it gives up after 70 s: docs/SERVE.md). */
const ANSWER_MS = 90_000;

/**
 * Asks the recorder for the audio of what was interrupted, and waits for how it went.
 * Null when it was asked, and an older engine did not say how it ended.
 */
export async function recoverAudio(rpc: RpcClient, session?: string): Promise<{ code: string; message: string } | null> {
  const answers = new Map<string, { code: string; message: string } | null>();
  let settle = () => {};
  // Heard from before the question: a quick answer can come first.
  const off = rpc.on("capture.requestCompleted", ({ requestId, recovery }) => {
    answers.set(requestId, recovery ?? null);
    settle();
  });
  try {
    const { data } = await rpc.call("capture.recover", session === undefined ? undefined : { session });
    const id = data.requestID;
    if (!id) return null;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ANSWER_MS);
      settle = () => {
        if (!answers.has(id)) return;
        clearTimeout(timer);
        resolve();
      };
      settle();
    });
    return answers.get(id) ?? null;
  } finally {
    off();
  }
}
