import { useEffect, useRef, useSyncExternalStore } from "react";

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

/** Drive a native <dialog> from an `open` prop (focus trap, Esc and top layer for free). */
export function useNativeDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return undefined;
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    setModals([...modals, dialog]);
    return () => {
      setModals(modals.filter((other) => other !== dialog));
      if (!dialog.open) return;
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    };
  }, [open]);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return undefined;
    const onCancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    dialog.addEventListener("cancel", onCancel);
    return () => dialog.removeEventListener("cancel", onCancel);
  }, [onClose]);
  return ref;
}
