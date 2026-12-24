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

  it("is never left out for want of a translation", () => {
    expect(troubleWords(en, "en", { code: "REFUSED", words: "La lezione è in uso altrove." })).toBe("La lezione è in uso altrove.");
    expect(troubleWords(en, "en", { code: "REFUSED", words: null })).toBeNull();
  });
});
