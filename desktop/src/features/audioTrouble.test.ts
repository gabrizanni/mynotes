import { describe, expect, it } from "vitest";

import { en } from "../i18n/en";
import { it as italian } from "../i18n/it";
import { troubleWords } from "./audioTrouble";

describe("why a recording has no transcript", () => {
  it("is told in the engine's words in Italian, in ours in English", () => {
    const refused = { code: "SOURCE_SELECTION", words: "Scegli questa sorgente audio prima di trascriverla" };
    expect(troubleWords(italian, "it", refused)).toBe(refused.words);
    expect(troubleWords(en, "en", refused)).toMatch(/^MyNotes isn't using this audio/);
  });

  it("is never in Italian in English: a cause without words is left to the screen", () => {
    expect(troubleWords(en, "en", { code: "LESSON_REMOVED", words: "La lezione 7 è stata tolta dal corso." })).toMatch(/^This lesson was removed/);
    expect(troubleWords(italian, "it", { code: "REFUSED", words: "La lezione è in uso altrove." })).toBe("La lezione è in uso altrove.");
    expect(troubleWords(en, "en", { code: "REFUSED", words: "La lezione è in uso altrove." })).toBeNull();
    expect(troubleWords(en, "en", { code: "REFUSED", words: null })).toBeNull();
  });
});
