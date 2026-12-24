/** What the student reads when a file does not open: the reason comes from Rust (paths.rs). */
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { mockApp } from "../../../tests/unit/helpers";
import { I18nProvider } from "../../i18n";
import { StoreProvider } from "../../state";
import { useOpenFile } from "./useOpenFile";

const { openPath } = vi.hoisted(() => ({ openPath: vi.fn() }));
vi.mock("./platform", () => ({ openPath, revealPath: vi.fn() }));
afterEach(() => openPath.mockReset());

const PATH = "/Users/student/Library/CloudStorage/OneDrive-Università/Supply Chain/L11 Slide.pptx";

it.each([
  [{ code: -32602, message: "the file no longer exists", data: { reason: "missing" } }, "«L11 Slide.pptx» non è più dov'era: forse è stato spostato o rinominato."],
  [{ code: -32602, message: "this kind of file can't be opened", data: { reason: "kind" } }, "MyNotes apre documenti, immagini e audio: «L11 Slide.pptx» non lo è."],
  [{ code: -32603, message: "could not open the file" }, "Il file non si è aperto. Controlla che esista ancora."],
  [new Error("no bridge"), "Il file non si è aperto. Controlla che esista ancora."],
])("says why a file did not open: %o", async (error, words) => {
  const { app } = mockApp("default");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <StoreProvider value={app}>
      <I18nProvider lang="it">{children}</I18nProvider>
    </StoreProvider>
  );
  const { result } = renderHook(() => useOpenFile(), { wrapper });
  openPath.mockRejectedValueOnce(error);
  await result.current.openFile(PATH);
  expect(openPath).toHaveBeenCalledWith(PATH);
  expect(app.store.getState().ui.toasts.at(-1)).toMatchObject({ message: words, tone: "danger" });
});
