import { useState } from "react";

import { Button, Dialog } from "../../components";
import { useI18n } from "../../i18n";
import type { CaptureDashboard, LibraryLesson } from "../../rpc";
import { publishedNotes } from "../../rpc/lessons";
import { useActions, useAppState } from "../../state";
import { useWhy } from "../useWhy";

/** Added by hand, with no file and no notes: nothing is lost with it. Any other lesson is only hidden. */
export function canDelete(lesson: LibraryLesson, dashboard: CaptureDashboard | null): boolean {
  const byHand = lesson.manual === true || (lesson.event_ids.length > 0 && lesson.event_ids.every((id) => dashboard?.events.find((event) => event.id === id)?.special === true));
  return byHand && lesson.recording_ids.length === 0 && lesson.transcript_ids.length === 0 && !publishedNotes(lesson)?.inWord;
}

/** Asks, then takes a lesson out of the lists; the notice that says so can bring it back. */
export function RemoveLesson({ lesson, onClose, onRemoved }: { lesson: LibraryLesson; onClose: () => void; onRemoved?: () => void }) {
  const { t } = useI18n();
  const actions = useActions();
  const why = useWhy();
  const dashboard = useAppState((state) => state.capture.dashboard);
  const [busy, setBusy] = useState(false);
  /** The engine found files of its own: there is something to keep after all. */
  const [kept, setKept] = useState(false);
  const deleting = !kept && canDelete(lesson, dashboard);
  const words = deleting ? t.lesson.remove.empty : t.lesson.remove;

  /** From the notice, when the page may be gone: its answer is another notice. */
  const undo = async () => {
    const result = await actions.library.restoreLesson(lesson.id);
    await actions.capture.refresh();
    if (result.ok && result.value.kind === "restored") actions.ui.toast({ message: t.lesson.removed.restored, tone: "success" });
    else actions.ui.toast({ message: result.ok && result.value.kind === "taken" ? t.lesson.removed.taken(result.value.lesson.number ?? 0) : why(result, t.lesson.removed.error), tone: "danger" });
  };

  const remove = async () => {
    setBusy(true);
    const result = await actions.library.removeLesson(lesson.id, deleting);
    if (result.ok && result.value === "hasFiles") {
      setKept(true);
      setBusy(false);
      return;
    }
    if (!result.ok) {
      actions.ui.toast({ message: why(result, t.lesson.remove.error), tone: "danger" });
      setBusy(false);
      return;
    }
    await actions.capture.refresh();
    actions.ui.toast({ message: words.removed, tone: "neutral", action: { label: t.common.undo, run: () => void undo() } });
    onClose();
    onRemoved?.();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      role="alertdialog"
      dismissible={!busy}
      title={words.title}
      description={kept ? `${t.lesson.remove.hasFiles} ${words.body}` : words.body}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button variant="destructive" loading={busy} onClick={() => void remove()}>
            {words.confirm}
          </Button>
        </>
      }
    />
  );
}
