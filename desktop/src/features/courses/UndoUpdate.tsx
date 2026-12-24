import { useMemo, useState } from "react";

import { Banner, Button, Dialog } from "../../components";
import { useT } from "../../i18n";
import type { Job } from "../../rpc";
import { shallowEqual, useActions, useAppState } from "../../state";
import { notesSummary, wordRefusal, type WordRefusal } from "./model";

export interface UndoUpdateProps {
  open: boolean;
  onClose: () => void;
  code: string;
  /** Shows the saved copies: the way back when the engine will not replace the Word. */
  onHistory: () => void;
}

/** "Undo the last update": the same question, the same answer and the same reasons wherever it is asked. */
export function UndoUpdate({ open, onClose, code, onHistory }: UndoUpdateProps) {
  const t = useT();
  const n = t.courses.notes;
  const actions = useActions();
  const state = useAppState(({ library, config, jobs }) => ({ library: library.library, config: config.config, byId: jobs.byId, order: jobs.order }), shallowEqual);
  const { lastUpdate, lessons } = useMemo(() => {
    const jobs = state.order.map((id) => state.byId[id]).filter((job): job is Job => job !== undefined);
    return notesSummary(code, { library: state.library, config: state.config, backups: [], jobs });
  }, [code, state]);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<WordRefusal | "unknown" | null>(null);

  const close = () => {
    setRefusal(null);
    onClose();
  };
  const undo = async () => {
    setBusy(true);
    setRefusal(null);
    const result = await actions.jobs.undoLastUpdate(code);
    // Whatever happened, what is in the Word now is the engine's to say.
    await actions.library.refresh();
    setBusy(false);
    if (!result.ok) {
      setRefusal(wordRefusal(result.error) ?? "unknown");
      return;
    }
    actions.ui.toast({ message: result.value.output_exists === false ? n.undoneGone : n.undone, tone: "neutral" });
    close();
  };
  const only = lastUpdate.length > 0 && lastUpdate.length === lessons.length;

  return (
    <Dialog
      open={open}
      onClose={close}
      role="alertdialog"
      title={n.undoTitle}
      description={refusal ? undefined : `${n.undoBody(lastUpdate.length > 0 ? t.lesson.lessonsLabel(lastUpdate) : null)}${only ? ` ${n.undoOnly}` : ""}`}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {refusal ? t.common.close : n.undoKeep}
          </Button>
          {(refusal === null || refusal === "unknown") && (
            <Button variant="primary" loading={busy} onClick={() => void undo()}>
              {refusal ? t.common.retry : n.undoConfirm}
            </Button>
          )}
          {(refusal === "changed" || refusal === "copyGone") && (
            <Button
              variant="primary"
              onClick={() => {
                close();
                onHistory();
              }}
            >
              {n.openHistory}
            </Button>
          )}
        </>
      }
    >
      {refusal && <Banner tone={refusal === "nothing" ? "warning" : "danger"}>{refusal === "unknown" ? n.undoError : n.refused[refusal]}</Banner>}
    </Dialog>
  );
}
