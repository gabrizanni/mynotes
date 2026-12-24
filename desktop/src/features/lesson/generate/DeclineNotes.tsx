import { useState } from "react";

import { Button, Dialog, Toggle } from "../../../components";
import { useI18n } from "../../../i18n";
import { jobLessonNumbers } from "./model";
import styles from "./Generate.module.css";

/** One Word waits with several lessons: the student says which stay out, and the others go on waiting. */
export function DeclineNotes({ lectureIds, onClose, onDecline }: { lectureIds: readonly string[]; onClose: () => void; onDecline: (lectureIds: string[]) => void }) {
  const { t } = useI18n();
  const o = t.lesson.outcome;
  const [out, setOut] = useState<readonly string[]>(lectureIds);
  return (
    <Dialog
      open
      onClose={onClose}
      title={o.declineTitle}
      description={o.declineBody}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button variant="primary" disabled={out.length === 0} onClick={() => onDecline(lectureIds.filter((id) => out.includes(id)))}>
            {o.decline}
          </Button>
        </>
      }
    >
      <div className={styles.stack}>
        {lectureIds.map((id) => (
          <Toggle key={id} label={t.lesson.lessonsLabel(jobLessonNumbers({ lectureIds: [id] }))} checked={out.includes(id)} onChange={(on) => setOut(on ? [...out, id] : out.filter((other) => other !== id))} />
        ))}
      </div>
    </Dialog>
  );
}
