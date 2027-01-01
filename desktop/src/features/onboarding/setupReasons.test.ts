/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { catalogs } from "../../i18n";
import { setupStopped } from "./SetupStatus";

describe("why setup stopped", () => {
  // Without its own words the page says «choose Retry», which stops again for the same reason.
  it("has words in both languages for every code of setup_runtime.py", () => {
    const script = readFileSync("../scripts/setup_runtime.py", "utf8");
    const bootstrap = readFileSync("../scripts/start_setup.sh", "utf8");
    const found = [...script.matchAll(/(?:return |code=)"([A-Z_]{6,})"/g), ...bootstrap.matchAll(/\bstop ([A-Z_]{6,}) /g)];
    const codes = found.map(([, code]) => code as string).filter((code) => code !== "OTHER");
    expect(codes).toEqual(expect.arrayContaining(["DISK_FULL", "RECORDING", "LIBREOFFICE_MISSING"]));
    for (const t of [catalogs.en, catalogs.it]) {
      expect(codes.filter((code) => setupStopped(t, code) === t.onboarding.setup.failedGeneric)).toEqual([]);
    }
  });

  it("says what to do when the Mac keeps MyNotes from installing", () => {
    for (const t of [catalogs.en, catalogs.it]) {
      for (const code of ["FROM_DISK_IMAGE", "ENGINE_BLOCKED"]) expect(setupStopped(t, code)).not.toBe(t.onboarding.setup.failedGeneric);
    }
    expect(setupStopped(catalogs.en, "FROM_DISK_IMAGE")).toContain("Applications folder");
    expect(setupStopped(catalogs.it, "FROM_DISK_IMAGE")).toContain("cartella Applicazioni");
  });
});
