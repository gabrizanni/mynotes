import { CloudDownload, FileX } from "lucide-react";
import { useState } from "react";

import { Banner, Button, Card, Icon } from "../../components";
import { useT } from "../../i18n";
import type { LibraryRecording } from "../../rpc";
import { useActions } from "../../state";
import { useWhy } from "../useWhy";
import { fileName } from "../courses/model";
import { isInCloud } from "./model";
import styles from "./Lesson.module.css";

/** In place of the player when the recording's file is not on this computer: why, and how to get it. */
export function AbsentAudio({ recording, primary }: { recording: LibraryRecording; primary: boolean }) {
  const t = useT();
  const a = t.lesson.absentAudio;
  const actions = useActions();
  const why = useWhy();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const inCloud = isInCloud(recording);
  const name = fileName(recording.path) ?? recording.title;

  const download = async () => {
    setBusy(true);
    setFailed(null);
    const result = await actions.library.downloadAudio(recording.id);
    setBusy(false);
    if (result.ok) actions.ui.toast({ message: a.downloaded, tone: "success" });
    else setFailed(why(result, a.error));
  };

  return (
    <Card as="section" aria-label={inCloud ? a.cloudTitle : a.lostTitle} className={styles.chooseCard}>
      <div className={styles.stateCard}>
        <span className={inCloud ? styles.stateIcon : styles.stateIconWarning} aria-hidden="true">
          <Icon icon={inCloud ? CloudDownload : FileX} size={20} />
        </span>
        <div className={styles.stateText} role="status">
          <p className={styles.stateTitle}>{inCloud ? a.cloudTitle : a.lostTitle}</p>
          <p className={styles.muted}>{busy ? a.downloading : inCloud ? a.cloudBody(name) : a.lostBody(name)}</p>
        </div>
        {inCloud && (
          <Button variant={primary ? "primary" : "soft"} loading={busy} onClick={() => void download()}>
            {a.download}
          </Button>
        )}
      </div>
      {failed && <Banner tone="danger">{failed}</Banner>}
    </Card>
  );
}
