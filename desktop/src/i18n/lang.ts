export const LANGS = ["en", "it"] as const;
export type Lang = (typeof LANGS)[number];

export function isLang(value: unknown): value is Lang {
  return value === "en" || value === "it";
}

/** OS language first (UX-SPEC §2 step "language"), English otherwise. */
export function detectLang(languages: readonly string[]): Lang {
  for (const tag of languages) {
    const base = tag.toLowerCase().split("-")[0];
    if (isLang(base)) return base;
  }
  return "en";
}

/** BCP 47 tag used by Intl formatters for each UI language. */
export function localeFor(lang: Lang, preferred: readonly string[] = []): string {
  const match = preferred.find((tag) => tag.toLowerCase().startsWith(`${lang}-`));
  if (match) return match;
  return lang === "it" ? "it-IT" : "en-GB";
}

export const LANG_STORAGE_KEY = "mynotes.lang";

/** The language chosen on this computer; without one the app follows the system. */
export function readStoredLang(storage: Pick<Storage, "getItem"> | undefined): Lang | null {
  try {
    const value = storage?.getItem(LANG_STORAGE_KEY);
    return isLang(value) ? value : null;
  } catch {
    return null;
  }
}

export function storeLang(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, lang: Lang, system: Lang): void {
  try {
    if (lang === system) storage?.removeItem(LANG_STORAGE_KEY);
    else storage?.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // Private mode or blocked storage: the choice simply lasts for this session.
  }
}
