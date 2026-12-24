import type { Lang, Messages } from "../i18n";
import { refusalInEnglish } from "../i18n/engine.en";
import type { AudioTrouble } from "../rpc/lessons";

/** Why a recording has no transcript: the engine's own words in Italian, ours otherwise. Null for a cause without words here: the screen says what did not work. */
export function troubleWords(t: Messages, lang: Lang, trouble: AudioTrouble | null): string | null {
  if (!trouble) return null;
  if (lang === "it" && trouble.words) return trouble.words;
  const causes: Readonly<Record<string, string>> = t.activity.causes;
  return causes[trouble.code ?? ""] ?? (lang === "it" ? null : refusalInEnglish(trouble.code));
}
