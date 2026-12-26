import { useState } from "react";

import { Button, Dialog } from "../../components";
import { useI18n } from "../../i18n";
import { useTranscribeOnly } from "./generate/useTranscribe";
import type { LessonDetail } from "./model";

/** Asks, then has a finished recording heard once more. The text of before stays until the new one is there, and after. */
export function TranscribeAgain({ lesson, onClose }: { lesson: LessonDetail; onClose: () => void }) {
  const { t } = useI18n();
  const a = t.lesson.again;
  const transcribe = useTranscribeOnly();
  const [busy, setBusy] = useState(false);

  const start = async () => {
    setBusy(true);
    // The page keeps showing the text it has: how this one ends is always said.
    await transcribe(lesson, () => false, true);
    onClose();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!busy}
      title={a.title}
      description={a.body}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void start()}>
            {t.lesson.states.transcribeAgain}
          </Button>
        </>
      }
    >
      {lesson.notes.inWord && <p>{a.notesStay}</p>}
    </Dialog>
  );
}
