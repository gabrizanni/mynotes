/** Notices of the window: how many are there at once, and which ones wait for the student. */
import { expect, it } from "vitest";

import { mockApp } from "../../tests/unit/helpers";
import type { ToastTone } from "./slices/ui";

function notices() {
  const { app } = mockApp("default");
  return {
    say: (message: string, tone: ToastTone = "neutral") => app.actions.ui.toast({ message, tone }),
    shown: () => app.store.getState().ui.toasts.map((toast) => toast.message),
  };
}

it("shows the same words once, as the last ones", () => {
  const { say, shown } = notices();
  say("Couldn't save.", "danger");
  say("Copied.");
  say("Couldn't save.", "danger");
  expect(shown()).toEqual(["Copied.", "Couldn't save."]);
});

it("never takes an error away to make room", () => {
  const { say, shown } = notices();
  for (const message of ["No space.", "No network.", "No Word."]) say(message, "danger");
  for (const message of ["1", "2", "3", "4"]) say(message);
  expect(shown()).toEqual(["No space.", "No network.", "No Word.", "2", "3", "4"]);
});
