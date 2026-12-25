/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { catalogs } from "../../i18n";
import { setupStopped } from "./SetupStatus";

describe("why setup stopped", () => {
  // Without its own words the page says «choose Retry», which stops again for the same reason.
  it("has words in both languages for every code of setup_runtime.py", () => {
    const script = readFileSync("../scripts/setup_runtime.py", "utf8");
    const codes = [...script.matchAll(/(?:return |code=)"([A-Z_]{6,})"/g)].map(([, code]) => code as string).filter((code) => code !== "OTHER");
    expect(codes).toEqual(expect.arrayContaining(["DISK_FULL", "RECORDING", "LIBREOFFICE_MISSING"]));
    for (const t of [catalogs.en, catalogs.it]) {
      expect(codes.filter((code) => setupStopped(t, code) === t.onboarding.setup.failedGeneric)).toEqual([]);
    }
  });
});
