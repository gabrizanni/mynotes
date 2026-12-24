/** The app of 0.4 is called MyNotes too: the student reads that it is there, and only they remove it. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n";
import type { OldApp } from "../rpc/native";
import { OldApps } from "./OldApps";

afterEach(() => localStorage.clear());

const native = { name: "MyNotes", version: "0.4.1" };

function show(load: () => Promise<OldApp[]>, reveal = vi.fn(() => Promise.resolve(null))) {
  const view = render(
    <I18nProvider lang="en">
      <OldApps load={load} reveal={reveal} />
    </I18nProvider>,
  );
  return { reveal, view };
}

it("names the old app, shows it in the Finder and goes away once it is in the Trash", async () => {
  let there = [native];
  const { reveal } = show(() => Promise.resolve(there));
  expect((await screen.findByRole("status")).textContent).toContain("MyNotes 0.4.1");
  await userEvent.click(screen.getByRole("button", { name: "Show in Finder" }));
  expect(reveal).toHaveBeenCalledTimes(1);
  there = [];
  fireEvent.focus(window);
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
});

it("stays quiet after it was dismissed, until another old app appears", async () => {
  const { view } = show(() => Promise.resolve([native]));
  await userEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("status")).toBeNull();
  view.unmount();
  const load = vi.fn(() => Promise.resolve([native]));
  const again = show(load).view;
  await waitFor(() => expect(load).toHaveBeenCalled());
  expect(screen.queryByRole("status")).toBeNull();
  again.unmount();
  show(() => Promise.resolve([native, { name: "MyNotes Desktop Preview", version: "0.1.0" }]));
  expect((await screen.findByRole("status")).textContent).toContain("MyNotes Desktop Preview 0.1.0");
});

it("says nothing when there is none, or when the Mac does not answer", async () => {
  const none = vi.fn(() => Promise.resolve<OldApp[]>([]));
  show(none);
  const silent = vi.fn(() => Promise.reject(new Error("no")));
  show(silent);
  await waitFor(() => expect(none).toHaveBeenCalled());
  await waitFor(() => expect(silent).toHaveBeenCalled());
  expect(screen.queryByRole("status")).toBeNull();
});
