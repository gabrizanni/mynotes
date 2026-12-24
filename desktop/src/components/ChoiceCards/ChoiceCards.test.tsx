/**
 * The check mark of a chosen card, with the real stylesheet: a mark in the DOM that is painted in
 * its own background would pass a markup test and still be invisible.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ChoiceCards } from ".";
import { contrastRatio, parseColor, readBlock, type TokenMap } from "../../design/contrast";
import tokensCss from "../../design/tokens.css?raw";
import cardsCss from "./ChoiceCards.module.css?raw";

const light = readBlock(tokensCss, ":root");
const THEMES = [
  ["light", light],
  ["dark", { ...light, ...readBlock(tokensCss, ':root[data-theme="dark"]') }],
] as const;

const sheet = document.createElement("style");
const paint = (tokens: TokenMap) => {
  sheet.textContent = `:root { ${Object.entries(tokens).map(([name, value]) => `${name}: ${value};`).join(" ")} }\n${cardsCss}`;
};
beforeEach(() => {
  paint(light);
  document.head.append(sheet);
});
afterEach(() => sheet.remove());

function Cards() {
  const [value, setValue] = useState<"claude" | "codex" | "agy" | null>(null);
  const options = [
    { value: "claude" as const, title: "Claude Code" },
    { value: "codex" as const, title: "Codex" },
    { value: "agy" as const, title: "Antigravity" },
  ];
  return <ChoiceCards label="Assistant" options={options} value={value} onChange={setValue} />;
}

const card = (name: string) => screen.getByRole("radio", { name });
const check = (name: string) => card(name).querySelector("svg");
describe("the check mark of a chosen card", () => {
  it("is on the chosen card only, by click and by arrow keys", async () => {
    const user = userEvent.setup();
    render(<Cards />);
    expect(document.querySelectorAll("svg")).toHaveLength(0);
    await user.click(card("Codex"));
    expect(check("Codex")).toBeTruthy();
    expect(document.querySelectorAll("svg")).toHaveLength(1);
    await user.keyboard("{ArrowRight}");
    expect(check("Antigravity")).toBeTruthy();
    expect(card("Antigravity").getAttribute("aria-checked")).toBe("true");
    expect(document.querySelectorAll("svg")).toHaveLength(1);
  });

  it.each(THEMES)("stands out from its background in the %s theme", async (_theme, tokens) => {
    paint(tokens);
    render(<Cards />);
    await userEvent.setup().click(card("Codex"));
    const mark = check("Codex")?.parentElement;
    if (!mark) throw new Error("no mark");
    const { color, backgroundColor: fill } = getComputedStyle(mark);
    const surface = getComputedStyle(card("Codex")).backgroundColor;
    expect(parseColor(fill).a, "the mark is filled").toBe(1);
    expect(contrastRatio(parseColor(color), parseColor(fill)), `check ${color} on ${fill}`).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(parseColor(fill), parseColor(surface)), `mark ${fill} on ${surface}`).toBeGreaterThanOrEqual(3);
  });
});
