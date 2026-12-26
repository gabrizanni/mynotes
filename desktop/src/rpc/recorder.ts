import type { RpcClient } from "./client";
import { RpcCode, RpcError } from "./errors";
import type { CaptureDashboard, CaptureSession, MethodParams, NotificationParams } from "./schema";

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

/** What the recorder did, oldest first, so that the last one of a lesson stands: every recorder writes the newest first. */
export const attempts = (dashboard: CaptureDashboard | null): CaptureSession[] =>
  [...(dashboard?.runtime.sessions ?? [])].sort((a, b) => (Date.parse(a.actualStart ?? "") || 0) - (Date.parse(b.actualStart ?? "") || 0));

/** The attempt at one of these calendar events that failed, when it is the last one the recorder made. */
export function failedAttempt(eventIds: readonly string[], dashboard: CaptureDashboard | null): CaptureSession | null {
  const last = attempts(dashboard).findLast((session) => eventIds.includes(session.event.id));
  return last?.status === "FAILED" || last?.status === "INTERRUPTED" ? last : null;
}

type Answer = NotificationParams<"capture.requestCompleted">;

/** The server gives up on the recorder after 70 seconds, and says so: longer than that, its word was lost. */
const ANSWER_MS = 75_000;

/** What the recorder answered to a request: the call only says that it was asked. Undefined when it says nothing in time. */
async function recorderAnswer(rpc: RpcClient, ask: () => Promise<{ data: { requestID?: string | null } }>): Promise<Answer | undefined> {
  const heard = new Map<string, Answer>();
  let wake: () => void = () => undefined;
  const off = rpc.on("capture.requestCompleted", (event) => {
    heard.set(event.requestId, event);
    wake();
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const id = (await ask()).data.requestID;
    if (!id) return undefined;
    return await new Promise<Answer | undefined>((resolve) => {
      wake = () => {
        if (heard.has(id)) resolve(heard.get(id));
      };
      timer = setTimeout(() => resolve(undefined), ANSWER_MS);
      wake();
    });
  } finally {
    clearTimeout(timer);
    off();
  }
}

const refused = (answer: Answer | undefined) => answer?.response?.status === "REJECTED" || answer?.response?.status === "FAILED";

/** Throws when the recorder refused, could not start, or never answered. */
export async function startRecording(rpc: RpcClient, params: MethodParams<"capture.start">): Promise<void> {
  const answer = await recorderAnswer(rpc, () => rpc.call("capture.start", params));
  if (!answer?.response || refused(answer)) throw new RpcError("capture.start", answer?.response ? RpcCode.NotDone : RpcCode.Timeout, "The recorder did not start");
}

/**
 * Asks the recorder for the audio of what was interrupted. Ends with how it went, in the engine's words; null when
 * nobody said it: an older engine, or an answer that was lost.
 */
export async function recoverAudio(rpc: RpcClient, session?: string): Promise<{ code: string; message: string } | null> {
  return (await recorderAnswer(rpc, () => rpc.call("capture.recover", session === undefined ? undefined : { session })))?.recovery ?? null;
}
