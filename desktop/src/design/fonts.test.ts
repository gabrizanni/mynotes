/// <reference types="node" />
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";

/** The characters a WOFF2 file draws, from its `cmap` table (format 4, the one of these files). */
function characters(path: string): Set<number> {
  const file = readFileSync(path);
  const tables = file.readUInt16BE(12);
  let at = 48;
  const number = () => {
    let value = 0;
    for (;;) {
      const byte = file.readUInt8(at++);
      value = value * 128 + (byte & 0x7f);
      if (byte < 0x80) return value;
    }
  };
  let offset = 0;
  let start = -1;
  for (let index = 0; index < tables; index++) {
    const flags = file.readUInt8(at++);
    const known = flags & 0x3f;
    if (known === 0x3f) at += 4;
    const plain = number();
    const transformed = (known === 10 || known === 11) === (flags >> 6 === 0); // glyf and loca are, unless they say no.
    const size = transformed ? number() : plain;
    if (known === 0) start = offset;
    offset += size;
  }
  const cmap = brotliDecompressSync(file.subarray(at, at + file.readUInt32BE(20))).subarray(start);
  const found = new Set<number>();
  for (let index = 0; index < cmap.readUInt16BE(2); index++) {
    const table = cmap.subarray(cmap.readUInt32BE(4 + index * 8 + 4));
    if (table.readUInt16BE(0) !== 4) continue;
    const double = table.readUInt16BE(6);
    for (let segment = 0; segment < double; segment += 2) {
      const [end, first] = [table.readUInt16BE(14 + segment), table.readUInt16BE(16 + double + segment)];
      const delta = table.readUInt16BE(16 + double * 2 + segment);
      const range = 16 + double * 3 + segment;
      const jump = table.readUInt16BE(range);
      for (let code = first; code <= end && code < 0xffff; code++) {
        // A letter can be listed with glyph 0, which means that there is none.
        const glyph = jump === 0 ? code + delta : table.readUInt16BE(range + jump + (code - first) * 2);
        if (glyph % 65536 !== 0) found.add(code);
      }
    }
  }
  return found;
}

describe("bundled fonts", () => {
  // Without a letter the system draws it with another font, heavier or thinner than the word it is in.
  it.each(["figtree/Figtree-Variable", "eb-garamond/EBGaramond-Medium", "jetbrains-mono/JetBrainsMono-Regular"])("%s draws every letter of the two languages", (name) => {
    const drawn = characters(`src/assets/fonts/${name}.woff2`);
    const needed = [...Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index)), ..."àèéìòùÀÈÉÌÒÙ’“”«»–—…·€×"];
    expect(needed.filter((letter) => !drawn.has(letter.codePointAt(0) ?? 0))).toEqual([]);
  });
});
