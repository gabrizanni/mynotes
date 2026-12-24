import { useCallback } from "react";

import { useI18n } from "../i18n";
import { sentenceOf } from "../rpc/errors";
import type { ActionResult } from "../state/result";

/**
 * What to say when something did not work: the engine's own sentence, which knows the cause and
 * what to do, or ours. The engine speaks Italian only.
 */
export function useWhy(): (failure: unknown, ours: string) => string {
  const { lang } = useI18n();
  return useCallback((failure, ours) => (lang === "it" && sentenceOf(isFailed(failure) ? failure.cause : failure)) || ours, [lang]);
}

function isFailed(value: unknown): value is Extract<ActionResult<unknown>, { ok: false }> {
  return typeof value === "object" && value !== null && "ok" in value && value.ok === false;
}
