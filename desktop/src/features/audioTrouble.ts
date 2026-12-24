import type { Lang, Messages } from "../i18n";
import type { AudioTrouble } from "../rpc/lessons";

/** Why a recording has no transcript: the engine's own words in Italian, ours otherwise; the engine's again for a cause we do not know. */
export function troubleWords(t: Messages, lang: Lang, trouble: AudioTrouble | null): string | null {
  if (!trouble) return null;
  if (lang === "it" && trouble.words) return trouble.words;
  const causes: Readonly<Record<string, string>> = t.activity.causes;
  return (trouble.code && causes[trouble.code]) || trouble.words;
}
