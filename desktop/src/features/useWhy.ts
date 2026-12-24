import { useCallback } from "react";

import { useI18n, type Lang } from "../i18n";
import { refusalInEnglish } from "../i18n/engine.en";
import { refusalAbout, refusalCode, sentenceOf } from "../rpc/errors";
import type { ActionResult } from "../state/result";

/**
 * What to say when something did not work: the engine's own sentence, which knows the cause and
 * what to do, or ours. The engine speaks Italian only: in English its code has the same sentence.
 */
export function useWhy(): (failure: unknown, ours: string) => string {
  const { lang } = useI18n();
  return useCallback((failure, ours) => whyIn(lang, isFailed(failure) ? failure.cause : failure) || ours, [lang]);
}

/** The engine's reason in the language of the app; null when it gave none. */
export function whyIn(lang: Lang, error: unknown): string | null {
  if (lang === "it") return sentenceOf(error);
  const { name, lesson } = refusalAbout(error);
  return refusalInEnglish(refusalCode(error), name, lesson);
}

function isFailed(value: unknown): value is Extract<ActionResult<unknown>, { ok: false }> {
  return typeof value === "object" && value !== null && "ok" in value && value.ok === false;
}
