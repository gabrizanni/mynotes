/** JSON-RPC error codes shared with `src-tauri/src/backend/protocol.rs` and `mynotes serve`. */
export const RpcCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  /** The CLI printed `mynotes: …`. */
  CliError: -32001,
  Busy: -32002,
  NeedsReview: -32003,
  /** `job.*` with an unknown job id. */
  UnknownJob: -32004,
  /** `system.hello` with a protocol the server does not speak. */
  UnsupportedProtocol: -32005,
  ShuttingDown: -32006,
  /** `assistant.*` with an unknown session id. */
  UnknownAssistantSession: -32007,
  /** A reply is still running in this conversation, or three already run. */
  AssistantBusy: -32008,
  /** `library.transcript`: an unknown recording, or no transcript yet. */
  NoTranscript: -32009,
  /** Cancelled before it started (`$/cancelRequest`, or the server stopping). */
  RequestCancelled: -32800,
  BackendRestarted: -32010,
  BackendUnavailable: -32011,
  MethodNotAllowed: -32012,
  /** App-side: no answer within the method's time limit (the server may still finish). */
  Timeout: -32013,
  /** App-side: the command answered, but not that it did what it was asked (rpc/outcome.ts). */
  NotDone: -32091,
  /** App-side: the result did not match its zod schema. */
  InvalidResult: -32090,
} as const;

export type RpcCodeValue = (typeof RpcCode)[keyof typeof RpcCode];

export class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  readonly method: string;

  constructor(method: string, code: number, message: string, data?: unknown) {
    super(message);
    this.name = "RpcError";
    this.method = method;
    this.code = code;
    this.data = data;
  }

  /** Errors worth retrying without asking the student. */
  get transient(): boolean {
    return this.code === RpcCode.Busy || this.code === RpcCode.BackendRestarted || this.code === RpcCode.BackendUnavailable;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The engine's stable name for a refusal (`error.data.code`); null when it has none. Its words can change, this cannot. */
export function refusalCode(error: unknown): string | null {
  const data = isRecord(error) ? error.data : null;
  return isRecord(data) && typeof data.code === "string" ? data.code : null;
}

/** What a refusal is about: the first file, folder or course the engine names, and the lesson's number. */
export function refusalAbout(error: unknown): { name: string | null; lesson: number | null } {
  const data = isRecord(error) && isRecord(error.data) ? error.data : {};
  const name: unknown = Array.isArray(data.names) ? data.names[0] : null;
  return { name: typeof name === "string" ? name : null, lesson: typeof data.lesson === "number" ? data.lesson : null };
}

/** The engine's sentence for the student (docs/SERVE.md, "What the student reads"): it has one ready for each refusal it names. */
export function sentenceOf(error: unknown): string | null {
  return error instanceof RpcError && refusalCode(error) !== null && error.message ? error.message : null;
}

/** Normalize whatever a transport threw into an RpcError. */
export function toRpcError(method: string, error: unknown): RpcError {
  if (error instanceof RpcError) return error;
  if (isRecord(error) && typeof error.code === "number" && typeof error.message === "string") {
    return new RpcError(method, error.code, error.message, error.data);
  }
  const message = error instanceof Error ? error.message : String(error);
  return new RpcError(method, RpcCode.InternalError, message);
}
