/** The library's search is part of where the student is: a lesson opened from it leads back to the same list. */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { loadAll, mockApp } from "../../../tests/unit/helpers";
import { useHashRoute } from "../../app/useHashRoute";
import { I18nProvider } from "../../i18n";
import { StoreProvider, useAppState } from "../../state";
import { LibraryPage } from ".";

function Pages() {
  useHashRoute();
  const route = useAppState((state) => state.ui.route);
  return route.name === "library" ? <LibraryPage route={route} /> : <p>Elsewhere</p>;
}

it("finds the same search again after a lesson, and Back does not undo it letter by letter", async () => {
  window.location.hash = "#/library";
  const { app } = mockApp("workspace");
  await loadAll(app);
  act(() => app.actions.ui.navigate({ name: "library", course: null, q: "", unassigned: false }));
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <Pages />
      </I18nProvider>
    </StoreProvider>,
  );
  const entries = window.history.length;
  const search = () => screen.getByRole<HTMLInputElement>("searchbox");
  await userEvent.type(search(), "stat");
  expect(window.history.length).toBe(entries);
  act(() => app.actions.ui.navigate({ name: "lesson", id: "STAT-L07" }));
  expect(screen.getByText("Elsewhere")).toBeTruthy();
  act(() => window.history.back());
  await waitFor(() => expect(search().value).toBe("stat"));
});
