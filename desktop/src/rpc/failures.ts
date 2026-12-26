import { refusalCode, type RpcError } from "./errors";
import { refusalOf } from "./outcome";

/** A call that did not work: its method and the code of the reason, never a sentence or what was asked. */
export interface CallFailure {
  method: string;
  code: string;
  at: string;
}

const MAX_KEPT = 10;
const kept: CallFailure[] = [];

/** The last ones, for the report a student may send (features/feedback). */
export const recentFailures: readonly CallFailure[] = kept;

export function keepFailure(error: RpcError): void {
  if (kept.length >= MAX_KEPT) kept.shift();
  kept.push({ method: error.method, code: refusalCode(error) ?? refusalOf(error)?.status ?? String(error.code), at: new Date().toISOString() });
}
