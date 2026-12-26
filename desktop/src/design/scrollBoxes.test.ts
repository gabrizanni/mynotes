import { describe, expect, it } from "vitest";

const styles = import.meta.glob<string>("../**/*.module.css", { query: "?raw", import: "default", eager: true });

describe("boxes that scroll", () => {
  // The labels read only by a screen reader are `position: absolute`: in a box that is not their container they
  // stay where the content would be and make the whole window scroll, with an empty strip at its bottom.
  it("hold the hidden labels that are in them", () => {
    const loose = Object.entries(styles).flatMap(([path, css]) =>
      [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(([, , rule = ""]) => /overflow(-y)?: (auto|scroll);/.test(rule) && !/position: (relative|sticky|fixed|absolute);/.test(rule))
        .map(([, selector = ""]) => `${path.split("/").at(-1)} ${selector.replace(/\/\*[\s\S]*?\*\//g, "").trim()}`),
    );
    expect(loose).toEqual(["Dialog.module.css .dialog"]); // The browser itself places an open dialog.
  });
});
