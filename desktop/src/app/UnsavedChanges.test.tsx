/** Leaving a page with a Save button of its own: nothing chosen there is lost without a word. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadAll, mockApp, type Answers } from "../../tests/unit/helpers";
import type { Route } from "../state/routes";
import { App } from "./App";

const NOW = new Date("2026-11-26T09:42:00Z");
const STYLE: Route = { name: "course", code: "STAT", tab: "style" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  window.location.hash = "";
});

async function open(route: Route, answers: Answers = {}) {
  const { app, rpc } = mockApp("default", { now: NOW, answers });
  app.actions.ui.navigate(route);
  await loadAll(app);
  const call = vi.spyOn(rpc, "call");
  render(<App app={app} />);
  return {
    app,
    user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }),
    route: () => app.store.getState().ui.route,
    sent: (method: string) => call.mock.calls.filter(([name]) => name === method).map(([, params]) => params),
  };
}

describe("leaving with changes not saved", () => {
  const change = async (user: ReturnType<typeof userEvent.setup>) => user.click(await screen.findByRole("radio", { name: "Concise" }));
  const follow = (name: string) => act(() => {
    window.location.hash = screen.getByRole("link", { name }).getAttribute("href") ?? "";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });

  it("asks, stays on the page with the choice, and saves it on the way out", async () => {
    const page = await open(STYLE);
    await change(page.user);
    follow("Files");
    let dialog = await screen.findByRole("alertdialog", { name: "Save before you go?" });
    expect(page.route()).toEqual(STYLE);
    await waitFor(() => expect(window.location.hash).toBe("#/courses/STAT/style"));
    await page.user.click(within(dialog).getByRole("button", { name: "Stay here" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("radio", { name: "Concise" }).getAttribute("aria-checked")).toBe("true");

    follow("Files");
    dialog = await screen.findByRole("alertdialog");
    await page.user.click(within(dialog).getByRole("button", { name: "Save and leave" }));
    await waitFor(() => expect(page.route()).toMatchObject({ tab: "files" }));
    expect(page.sent("course.edit")).toEqual([{ code: "STAT", course: { style: { writing_style: "concise" } }, expectedRevision: expect.any(String) as string }]);
    // Nothing holds the next page.
    follow("Back to the course");
    expect(page.route()).toMatchObject({ tab: "lessons" });
  });

  it("counts the student's own words about the style", async () => {
    const page = await open(STYLE);
    await page.user.type(await screen.findByLabelText(/^In your own words/), "- few lists");
    follow("Files");
    await page.user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Save and leave" }));
    await waitFor(() => expect(page.route()).toMatchObject({ tab: "files" }));
    expect(page.sent("course.edit")).toHaveLength(1);
  });

  it("leaves without saving only when told to", async () => {
    const page = await open(STYLE);
    await change(page.user);
    act(() => page.app.actions.ui.navigate({ name: "courses" }));
    expect(page.route()).toEqual(STYLE);
    await page.user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Leave without saving" }));
    expect(page.route()).toEqual({ name: "courses" });
    expect(page.sent("course.edit")).toEqual([]);
  });

  it("stays when the save fails, with the reason in sight", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const page = await open(STYLE, {
      "course.edit": () => {
        throw new Error("disk full");
      },
    });
    await change(page.user);
    act(() => page.app.actions.ui.navigate({ name: "today" }));
    await page.user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Save and leave" }));
    const reason = await screen.findByRole("alert");
    expect(reason.textContent).not.toBe("");
    expect(scrolled.mock.contexts.some((element) => (element as HTMLElement).contains(reason))).toBe(true);
    expect(page.route()).toEqual(STYLE);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("radio", { name: "Concise" }).getAttribute("aria-checked")).toBe("true");
  });

  it("does the same for the profile of the course and for Settings", async () => {
    const page = await open({ name: "course", code: "STAT", tab: "profile" });
    await page.user.type(await screen.findByLabelText(/^What is the course like/), " And tables.");
    act(() => page.app.actions.ui.navigate({ name: "settings", section: "profile" }));
    await page.user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Save and leave" }));
    await waitFor(() => expect(page.route()).toEqual({ name: "settings", section: "profile" }));
    expect(page.sent("course.edit")).toHaveLength(1);

    await page.user.type(await screen.findByRole("textbox"), "Law, third year");
    act(() => page.app.actions.ui.navigate({ name: "today" }));
    await page.user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Save and leave" }));
    await waitFor(() => expect(page.route()).toEqual({ name: "today" }));
    expect(page.sent("profile.save")).toHaveLength(1);
  });

  it("asks nothing when nothing changed", async () => {
    const page = await open(STYLE);
    await screen.findByRole("radio", { name: "Concise" });
    act(() => page.app.actions.ui.navigate({ name: "today" }));
    expect(page.route()).toEqual({ name: "today" });
  });
});
