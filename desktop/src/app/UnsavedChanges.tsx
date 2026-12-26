import { useEffect, useState } from "react";

import { Button, Dialog } from "../components";
import { useT } from "../i18n";
import { useActions, useAppState } from "../state";

export interface UnsavedChangesProps {
  dirty: boolean;
  /** Saves as the page's own button does, messages included; false when nothing was saved. */
  onSave: () => Promise<boolean>;
}

/** For every page with a Save button: changes are never lost by going elsewhere without a word. */
export function UnsavedChanges({ dirty, onSave }: UnsavedChangesProps) {
  const t = useT();
  const u = t.common.unsaved;
  const { ui } = useActions();
  const leaveTo = useAppState((state) => state.ui.leaveTo);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    ui.holdRoute(dirty);
    return () => ui.holdRoute(false);
  }, [ui, dirty]);

  const save = async () => {
    if (!leaveTo) return;
    setBusy(true);
    const saved = await onSave();
    setBusy(false);
    if (saved) ui.leave(leaveTo);
    else ui.stay();
  };

  return (
    <Dialog
      open={leaveTo !== null}
      onClose={ui.stay}
      dismissible={!busy}
      role="alertdialog"
      title={u.title}
      description={u.body}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={ui.stay}>
            {u.stay}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => leaveTo && ui.leave(leaveTo)}>
            {u.discard}
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            {u.save}
          </Button>
        </>
      }
    />
  );
}
