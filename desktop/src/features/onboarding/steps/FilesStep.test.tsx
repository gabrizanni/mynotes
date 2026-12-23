/** The course folder in the first setup: every answer reaches the engine, which remembers none. */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { loadAll, mockApp } from "../../../../tests/unit/helpers";
import { I18nProvider } from "../../../i18n";
import { StoreProvider } from "../../../state";
import { OnboardingProvider } from "../controller";
import { EMPTY_RECORD } from "../model";
import { saveRecord } from "../storage";
import { FilesStep } from "./FilesStep";

const PATH = "/srv/courses/Statistics";

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

it("keeps the first answer when the folder needs a second one", async () => {
  const asks = (ambiguities: Record<string, string[]>) => ({ exitCode: 1, data: { status: "NEEDS_SELECTION", saved: false, ambiguities } });
  const answers = {
    "course.link": (params: unknown) => {
      const { notes, notesFile, dryRun } = params as { notes?: string; notesFile?: string; dryRun?: boolean };
      if (!notes) return asks({ personal_notes: [`${PATH}/Notes`, `${PATH}/Old notes`] });
      if (!notesFile) return asks({ notes_file: [`${PATH}/Notes/a.docx`, `${PATH}/Notes/b.docx`] });
      return { exitCode: 0, data: { status: dryRun ? "READY" : "LINKED" } };
    },
  };
  saveRecord(window.localStorage, { ...EMPTY_RECORD, courseCode: "STAT", folder: { path: PATH, reviewFirst: false } });
  const { app, rpc } = mockApp("generate", { answers });
  await loadAll(app);
  const call = vi.spyOn(rpc, "call");
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <OnboardingProvider step="files">
          <FilesStep />
        </OnboardingProvider>
      </I18nProvider>
    </StoreProvider>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole("radio", { name: /^Notes/ }));
  await user.click(await screen.findByRole("radio", { name: /^b\.docx/ }));
  await waitFor(() => expect(screen.queryByRole("radio")).toBeNull());
  await user.click(screen.getByRole("button", { name: "Connect" }));
  await waitFor(() =>
    expect(call.mock.calls.filter(([method]) => method === "course.link").at(-1)?.[1]).toEqual({ code: "STAT", path: PATH, notes: `${PATH}/Notes`, notesFile: `${PATH}/Notes/b.docx`, publicationMode: "automatic" }),
  );
});
