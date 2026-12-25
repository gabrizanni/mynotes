import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadAll, mockApp } from "../../../tests/unit/helpers";
import { I18nProvider } from "../../i18n";
import { StoreProvider } from "../../state";
import { CommandPalette } from ".";

afterEach(() => vi.restoreAllMocks());

describe("the command palette", () => {
  it.each([
    ["Linux x86_64", "{Control>}k{/Control}", 0],
    ["Win32", "{Control>}k{/Control}", 0],
    ["MacIntel", "{Meta>}k{/Meta}", 1],
  ])("shows the ⌘ of the Mac keyboard only on a Mac (%s)", async (platform, keys, symbols) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const { app } = mockApp();
    await loadAll(app);
    const { container } = render(
      <StoreProvider value={app}>
        <I18nProvider lang="en">
          <CommandPalette />
        </I18nProvider>
      </StoreProvider>,
    );
    await userEvent.keyboard(keys);
    await screen.findByPlaceholderText("Search commands…");
    expect(container.querySelectorAll(".lucide-command")).toHaveLength(symbols);
  });
});
