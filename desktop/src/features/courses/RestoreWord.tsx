import { FileText, RotateCcw } from "lucide-react";
import { useState } from "react";

import { Banner, Button, Dialog } from "../../components";
import { useI18n } from "../../i18n";
import type { WordRestore } from "../../rpc";
import { useActions } from "../../state";
import { useOpenFile } from "../lesson/useOpenFile";
import { useWhy } from "../useWhy";

export interface RestoreWordProps {
  open: boolean;
  onClose: () => void;
  code: string;
}

/** Puts back a course Word that is gone: only when the student asks, for nothing, and never over a file. */
export function RestoreWord({ open, onClose, code }: RestoreWordProps) {
  const { t, lang } = useI18n();
  const r = t.courses.restoreWord;
  const actions = useActions();
  const why = useWhy();
  const { openWord } = useOpenFile();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [done, setDone] = useState<WordRestore | null>(null);

  const close = () => {
    setFailed(null);
    setDone(null);
    onClose();
  };
  const restore = async () => {
    setBusy(true);
    setFailed(null);
    const result = await actions.jobs.bringBackWord(code);
    await Promise.all([actions.library.refresh(), actions.config.refresh()]);
    setBusy(false);
    // The engine says which copy, what it added and what is not there any more, in Italian.
    if (result.ok) setDone(result.value);
    else setFailed((lang === "it" && result.error) || why(result, r.failed));
  };
  const missing = done?.not_restored?.length ?? 0;
  const words = done && ((lang === "it" && done.message) || `${done.status === "ALREADY_THERE" ? r.alreadyThere : done.status === "REBUILT" ? r.rebuilt : r.restored}${missing > 0 ? ` ${r.notAll(missing)}` : ""}`);

  return (
    <Dialog
      open={open}
      onClose={close}
      role="alertdialog"
      dismissible={!busy}
      title={done ? r.doneTitle : r.title}
      description={words ?? (failed ? undefined : r.body)}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={close}>
            {done || failed ? t.common.close : t.common.cancel}
          </Button>
          {done ? (
            <Button
              variant="primary"
              icon={FileText}
              disabled={!done.output}
              onClick={() => {
                openWord({ path: done.output ?? null, missing: false });
                close();
              }}
            >
              {t.courses.openInWord}
            </Button>
          ) : (
            <Button variant="primary" loading={busy} onClick={() => void restore()}>
              {failed ? t.common.retry : r.confirm}
            </Button>
          )}
        </>
      }
    >
      {failed && <Banner tone="danger">{failed}</Banner>}
    </Dialog>
  );
}

export interface RestoreWordButtonProps {
  code: string | null;
  /** The Word is gone and can come back. Mount this either way: the dialog says how it went after the Word is there again. */
  show: boolean | undefined;
  variant?: "primary" | "soft";
  size?: "sm";
  fullWidth?: boolean;
}

/** The button next to "the Word is not where it was", with its question. */
export function RestoreWordButton({ code, show, variant = "soft", size, fullWidth }: RestoreWordButtonProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  if (!code) return null;
  return (
    <>
      {show && (
        <Button variant={variant} size={size} icon={RotateCcw} fullWidth={fullWidth} onClick={() => setOpen(true)}>
          {t.courses.restoreWord.open}
        </Button>
      )}
      <RestoreWord open={open} onClose={() => setOpen(false)} code={code} />
    </>
  );
}
