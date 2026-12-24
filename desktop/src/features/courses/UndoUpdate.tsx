import { useMemo, useState } from "react";

import { Banner, Button, Dialog } from "../../components";
import { useI18n } from "../../i18n";
import type { Job } from "../../rpc";
import { shallowEqual, useActions, useAppState } from "../../state";
import { useWhy } from "../useWhy";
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
  const { t, lang } = useI18n();
  const n = t.courses.notes;
  const actions = useActions();
  const why = useWhy();
  const state = useAppState(({ library, config, jobs }) => ({ library: library.library, config: config.config, byId: jobs.byId, order: jobs.order }), shallowEqual);
  const { lastUpdate, lessons } = useMemo(() => {
    const jobs = state.order.map((id) => state.byId[id]).filter((job): job is Job => job !== undefined);
    return notesSummary(code, { library: state.library, config: state.config, backups: [], jobs });
  }, [code, state]);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<{ kind: WordRefusal | "unknown"; words: string } | null>(null);
  const refusal = refused?.kind ?? null;

  const close = () => {
    setRefused(null);
    onClose();
  };
  const undo = async () => {
    setBusy(true);
    setRefused(null);
    const result = await actions.jobs.undoLastUpdate(code);
    // Whatever happened, what is in the Word now is the engine's to say.
    await actions.library.refresh();
    setBusy(false);
    if (!result.ok) {
      const kind = wordRefusal(result.cause);
      setRefused({ kind: kind ?? "unknown", words: lang !== "it" && kind ? n.refused[kind] : why(result, kind ? n.refused[kind] : n.undoError) });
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
      dismissible={!busy}
      title={n.undoTitle}
      description={refusal ? undefined : `${n.undoBody(lastUpdate.length > 0 ? t.lesson.lessonsLabel(lastUpdate) : null)}${only ? ` ${n.undoOnly}` : ""}`}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={close}>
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
      {refused && <Banner tone={refused.kind === "nothing" ? "warning" : "danger"}>{refused.words}</Banner>}
    </Dialog>
  );
}
