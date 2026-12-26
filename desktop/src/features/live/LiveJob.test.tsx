import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../i18n";
import { LiveJob } from "./LiveJob";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const on = (platform: string) => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  render(
    <I18nProvider lang="en">
      <LiveJob stage="TRANSCRIBING" startedAt={null} />
    </I18nProvider>,
  );
};

describe("how long a transcription takes", () => {
  it("is a few minutes on a Mac", () => {
    on("MacIntel");
    expect(screen.getByText(/a few minutes/)).toBeTruthy();
  });

  // whisper.cpp on the processor: 0.46-0.60 of the length of the audio (docs/LINUX.md).
  it("is not a few minutes where the processor does it all", () => {
    on("Linux x86_64");
    expect(screen.getByText(/from half an hour to two hours/)).toBeTruthy();
    expect(screen.queryByText(/a few minutes/)).toBeNull();
  });
});
