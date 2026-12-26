import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

/** Open modal dialogs, the one the student sees last. A modal makes the rest of the page inert. */
let modals: readonly HTMLDialogElement[] = [];
const listeners = new Set<() => void>();

function setModals(next: readonly HTMLDialogElement[]): void {
  modals = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The modal in front, or null: what must be seen and clicked now has to be inside it. */
export function useTopModal(): HTMLDialogElement | null {
  return useSyncExternalStore(subscribe, () => modals.at(-1) ?? null);
}

function show(dialog: HTMLDialogElement): void {
  if (dialog.open) return;
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
}

/** Back to what opened the dialog; to the page when that is gone. Never to nowhere, where Tab starts over. */
function giveFocusBack(dialog: HTMLDialogElement, opener: Element | null): void {
  const lost = () => document.activeElement === null || document.activeElement === document.body || dialog.contains(document.activeElement);
  if (lost() && opener instanceof HTMLElement && opener.isConnected) opener.focus();
  if (lost()) document.querySelector("main")?.focus({ preventScroll: true });
}

/**
 * Drive a native <dialog> from an `open` prop (focus trap, Esc and top layer for free). It opens on the
 * element marked `data-autofocus`, if there is one: the browser alone would start from the X.
 */
export function useNativeDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  // Layout, not passive: a dialog that leaves the page is still in it when it closes, and can give the focus back.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return undefined;
    const opener = document.activeElement;
    show(dialog);
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    setModals([...modals, dialog]);
    return () => {
      setModals(modals.filter((other) => other !== dialog));
      if (dialog.open) {
        if (typeof dialog.close === "function") dialog.close();
        else dialog.removeAttribute("open");
      }
      giveFocusBack(dialog, opener);
    };
  }, [open]);
  // Layout too: closed by us, the dialog must not hear its own late `close`.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return undefined;
    const onCancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    // On Windows a second Esc closes the dialog without asking: whether it may close is for `onClose` to say.
    const onNativeClose = () => {
      if (dialog.open) return;
      show(dialog);
      onClose();
    };
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("close", onNativeClose);
    return () => {
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("close", onNativeClose);
    };
  }, [open, onClose]);
  return ref;
}
