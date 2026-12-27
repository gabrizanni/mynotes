/** The window around the pages: where each one opens, where the focus goes, and the keys. */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { loadAll, mockApp } from "../../tests/unit/helpers";
import { I18nProvider } from "../i18n";
import { StoreProvider } from "../state";
import { parseRoute } from "../state/routes";
import { Shell } from "./Shell";

afterEach(() => window.history.replaceState(null, "", "/"));

async function open(hash: string, scenario = "default") {
  window.history.replaceState(null, "", hash);
  const { app } = mockApp(scenario);
  await loadAll(app);
  app.actions.ui.navigate(parseRoute(hash));
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <Shell />
      </I18nProvider>
    </StoreProvider>,
  );
  const main = screen.getByRole("main");
  const scroll = (to: number) => {
    main.scrollTop = to;
    fireEvent.scroll(main);
  };
  return { app, main, scroll, user: userEvent.setup() };
}

describe("Shell", () => {
  it("opens a lesson from its top, and the list again where it was", async () => {
    const { app, main, scroll } = await open("#/courses/STAT");
    scroll(640);
    act(() => app.actions.ui.navigate({ name: "lesson", id: "STAT-L07" }));
    expect(main.scrollTop).toBe(0);
    scroll(120);
    act(() => app.actions.ui.navigate({ name: "course", code: "STAT", tab: "lessons" }));
    expect(main.scrollTop).toBe(640);
  });

  it("has a ⋯ beside every course of the sidebar, with its settings", async () => {
    const { app, user } = await open("#/today");
    const sidebar = screen.getByRole("navigation", { name: "Sections" });
    await user.click(within(sidebar).getByRole("button", { name: "More for Statistics" }));
    const menu = screen.getByRole("menu", { name: "More for Statistics" });
    // Drawn over the window: the sidebar scrolls, and would cut it.
    expect(sidebar.contains(menu)).toBe(false);
    await user.click(within(menu).getByRole("menuitem", { name: "Course settings" }));
    expect(app.store.getState().ui.route).toEqual({ name: "course", code: "STAT", tab: "general" });
  });

  it("does not promise the next lesson while recording is paused", async () => {
    await open("#/calendar", "paused");
    expect(screen.getByText("Recording paused")).toBeTruthy();
    expect(screen.queryByText(/^Next: /)).toBeNull();
  });

  it("stays where it is while the student searches the same page", async () => {
    const { app, main, scroll } = await open("#/library");
    scroll(200);
    act(() => app.actions.ui.navigate({ name: "library", course: null, q: "stat", unassigned: false }));
    expect(main.scrollTop).toBe(200);
  });

  it("gives the focus to the new page when the link followed is gone", async () => {
    const { main, user } = await open("#/courses/STAT");
    await user.click(within(main).getByRole("link", { name: /^Lesson 6/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "Lesson 6" })).toBeTruthy();
    expect(document.activeElement).toBe(main);
  });

  it("keeps the page, and what was typed, under an open dialog", async () => {
    const { app, user } = await open("#/calendar");
    await user.click(screen.getByRole("button", { name: "Schedule lesson" }));
    await user.click(screen.getByRole("textbox", { name: /^Title/ }));
    await user.keyboard("Law{Control>}1{/Control}{Control>}k{/Control}{Control>}j{/Control}");
    expect(app.store.getState().ui).toMatchObject({ route: { name: "calendar" }, assistantOpen: false });
    expect(screen.queryByRole("combobox", { name: "Type a command or a course" })).toBeNull();
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: /^Title/ }).value).toBe("Law");
  });
});
