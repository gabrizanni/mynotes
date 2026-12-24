/** A two-hour lesson: the clock moves every second, and only the rows it touches are drawn again. */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import { I18nProvider } from "../../i18n";
import type * as Model from "./model";
import type { TranscriptSegment } from "./model";
import { TranscriptPanel } from "./TranscriptPanel";

const drawn = vi.hoisted(() => vi.fn());
vi.mock("./model", async (original) => {
  const model = await original<typeof Model>();
  return {
    ...model,
    highlightParts: (...args: Parameters<typeof model.highlightParts>) => {
      drawn(args[2]);
      return model.highlightParts(...args);
    },
  };
});

const segments: TranscriptSegment[] = Array.from({ length: 1500 }, (_, index) => ({ start_seconds: index * 5, end_seconds: index * 5 + 5, speaker: null, text: `Sentence ${index}`, uncertain: false }));

const panel = (position: number, onSeek = () => {}, rows = segments) => (
  <I18nProvider lang="en">
    <TranscriptPanel status="ready" segments={rows} position={position} onSeek={onSeek} onRetry={() => {}} onOpenFull={null} />
  </I18nProvider>
);

beforeEach(() => drawn.mockClear());

it("draws again only the row that stops playing and the one that starts", () => {
  const view = render(panel(11));
  drawn.mockClear();
  view.rerender(panel(12));
  expect(drawn).not.toHaveBeenCalled();
  view.rerender(panel(16));
  expect(drawn.mock.calls.flat().sort()).toEqual([2, 3]);
  expect(document.querySelector("[aria-current]")?.textContent).toContain("Sentence 3");
});

it("still finds, highlights and seeks", async () => {
  const seek = vi.fn();
  Element.prototype.scrollTo = () => {}; // jsdom scrolls nothing.
  const short = segments.slice(0, 20); // Finding buttons by name among 1500 rows takes seconds here.
  const view = render(panel(0, undefined, short));
  view.rerender(panel(0, seek, short));
  await userEvent.type(screen.getByRole("searchbox"), "sentence 1");
  expect(screen.getByText("1 of 11")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Next match" }));
  expect(document.querySelector('[data-match="1"]')?.className).toMatch(/markCurrent/);
  await userEvent.click(screen.getByRole("button", { name: "Play from 00:10" }));
  expect(seek).toHaveBeenCalledWith(10);
});
