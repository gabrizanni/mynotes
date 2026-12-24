import { CircleDashed } from "lucide-react";
import { useState } from "react";

import { Banner, Button, Card, Icon } from "../../components";
import { useT } from "../../i18n";
import { useActions } from "../../state";
import { useWhy } from "../useWhy";
import styles from "./Lesson.module.css";

export interface SetAsideProps {
  registryId: string;
  mark: "cancelled" | "notRecorded";
  /** Something is missing because of the mark: taking it back is the next step. */
  waiting: boolean;
  /** There is no audio either: the page asks for a text under this card. */
  noAudio: boolean;
}

/** Why a lesson marked as cancelled, or as not recorded, goes no further, and how to take that back. */
export function SetAside({ registryId, mark, waiting, noAudio }: SetAsideProps) {
  const t = useT();
  const s = t.lesson.setAside;
  const actions = useActions();
  const why = useWhy();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const takeBack = async () => {
    setBusy(true);
    setFailed(null);
    const result = await actions.library.markLesson(registryId, mark, false);
    if (result.ok) await actions.capture.refresh(); // The calendar shows the mark, and the recorder follows it.
    setBusy(false);
    if (result.ok) actions.ui.toast({ message: s.done, tone: "success" });
    else setFailed(why(result, s.error));
  };

  return (
    <Card as="section" aria-label={s[mark]} className={styles.chooseCard}>
      <div className={styles.stateCard}>
        <span className={styles.stateIcon} aria-hidden="true">
          <Icon icon={CircleDashed} size={20} />
        </span>
        <div className={styles.stateText}>
          <p className={styles.stateTitle}>{s[mark]}</p>
          <p className={styles.muted}>{waiting ? s.waiting : noAudio && mark === "notRecorded" ? s.noAudio : s.ready}</p>
        </div>
        <Button variant={waiting ? "primary" : "soft"} loading={busy} onClick={() => void takeBack()}>
          {s.takeBack[mark]}
        </Button>
      </div>
      {failed && <Banner tone="danger">{failed}</Banner>}
    </Card>
  );
}
