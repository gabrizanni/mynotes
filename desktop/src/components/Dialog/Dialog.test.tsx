/** What the native <dialog> does not do by itself for a dialog that React mounts and unmounts. */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Dialog, type DialogProps } from ".";
import { I18nProvider } from "../../i18n";

function Page({ keepsOpener = true, ...props }: Partial<DialogProps> & { keepsOpener?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <I18nProvider lang="en">
      <main tabIndex={-1}>
        {(keepsOpener || !open) && <button onClick={() => setOpen(true)}>Edit</button>}
        {open && (
          <Dialog open title="Edit lesson" onClose={() => setOpen(false)} {...props}>
            <input aria-label="Title" data-autofocus />
          </Dialog>
        )}
      </main>
    </I18nProvider>
  );
}

const opened = async (page: React.ReactElement) => {
  const user = userEvent.setup();
  render(page);
  await user.click(screen.getByRole("button", { name: "Edit" }));
  return { user, dialog: screen.getByRole<HTMLDialogElement>("dialog") };
};

describe("Dialog", () => {
  it("starts from the field to fill in", async () => {
    await opened(<Page />);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Title" }));
  });

  it("gives the focus back to what opened it", async () => {
    const { user } = await opened(<Page />);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit" }));
  });

  it("gives the focus to the page when what opened it is gone", async () => {
    const { user } = await opened(<Page keepsOpener={false} />);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  // WebView2 closes a dialog at the second Esc, whatever the first one was answered.
  it("comes back when the system closes one that must stay", async () => {
    const onClose = vi.fn();
    const { dialog } = await opened(<Page dismissible={false} onClose={onClose} />);
    dialog.removeAttribute("open");
    dialog.dispatchEvent(new Event("close"));
    expect(dialog.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("tells the app when the system closes one that may close", async () => {
    const { dialog } = await opened(<Page />);
    dialog.removeAttribute("open");
    dialog.dispatchEvent(new Event("close"));
    expect(await screen.findByRole("button", { name: "Edit" })).toBeTruthy();
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
