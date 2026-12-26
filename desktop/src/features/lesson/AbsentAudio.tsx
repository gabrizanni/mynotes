import { CloudDownload, FileSearch, FileX } from "lucide-react";
import { useState } from "react";

import { Banner, Button, Card, Icon } from "../../components";
import { useI18n, useT } from "../../i18n";
import type { CaptureSession, LibraryRecording } from "../../rpc";
import { refusalCode } from "../../rpc/errors";
import { useActions } from "../../state";
import { recordingWords, useRecoverAudio } from "../useRecoverAudio";
import { useWhy } from "../useWhy";
import { fileName } from "../courses/model";
import { useAudioExtensions } from "../library/useAudioExtensions";
import { LinkRecording } from "./LinkRecording";
import type { LessonDetail } from "./model";
import { pickFiles } from "./platform";
import styles from "./Lesson.module.css";

/** Over the ways to add an audio: why the recorder has none, and what is left of it. */
export function FailedRecording({ attempt }: { attempt: CaptureSession }) {
  const { t, lang } = useI18n();
  const { recovering, failed, recover } = useRecoverAudio();
  if (!attempt.failure) return null;
  if (recovering) return <Banner tone="info">{t.lesson.absentAudio.recovering}</Banner>;
  return (
    <>
      <Banner tone="warning" action={attempt.failure.audioSaved ? { label: t.settings.recording.recover, onSelect: () => void recover(attempt.id) } : undefined}>
        {recordingWords(lang, attempt.failure)}
      </Banner>
      {failed && <Banner tone="danger">{failed}</Banner>}
    </>
  );
}

/** In place of the player while the recording is only in the cloud: how to bring it here. */
export function AbsentAudio({ recording, primary }: { recording: LibraryRecording; primary: boolean }) {
  const t = useT();
  const a = t.lesson.absentAudio;
  const actions = useActions();
  const why = useWhy();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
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
    <Card as="section" aria-label={a.cloudTitle} className={styles.chooseCard}>
      <div className={styles.stateCard}>
        <span className={styles.stateIcon} aria-hidden="true">
          <Icon icon={CloudDownload} size={20} />
        </span>
        <div className={styles.stateText} role="status">
          <p className={styles.stateTitle}>{a.cloudTitle}</p>
          <p className={styles.muted}>{busy ? a.downloading : a.cloudBody(name)}</p>
        </div>
        <Button variant={primary ? "primary" : "soft"} loading={busy} onClick={() => void download()}>
          {a.download}
        </Button>
      </div>
      {failed && <Banner tone="danger">{failed}</Banner>}
    </Card>
  );
}

/**
 * In place of the player when the file is not where MyNotes saved it: the student shows where it is.
 * The engine takes only the same audio, in the folder of the recordings; any other file can still
 * join the lesson as a copy. With a transcript nothing waits for the audio, and the card is quieter.
 */
export function LostAudio({ lesson, recordingId }: { lesson: LessonDetail; recordingId: string }) {
  const t = useT();
  const a = t.lesson.absentAudio;
  const actions = useActions();
  const why = useWhy();
  const extensions = useAudioExtensions();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ path: string; words: string } | null>(null);
  const notThisOne: Partial<Record<string, (name: string) => string>> = { OUTSIDE_COLLECTION: a.outside, OTHER_AUDIO: a.another, REFUSED: a.notTheFile };
  const waiting = lesson.state === "lostAudio";

  const find = async () => {
    setBusy(true);
    setFailed(null);
    setRefused(null);
    try {
      const [path] = await pickFiles({ title: a.find, multiple: false, extensions });
      if (!path) return;
      const result = await actions.library.relinkAudio(recordingId, path);
      if (result.ok) {
        actions.ui.toast({ message: a.found, tone: "success" });
        return;
      }
      const words = notThisOne[refusalCode(result.cause) ?? ""];
      if (words) setRefused({ path, words: words(fileName(path) ?? path) });
      else setFailed(why(result, a.findError));
    } catch {
      setFailed(t.common.chooseError);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card as="section" aria-label={a.lostTitle} className={styles.chooseCard}>
      <div className={styles.stateCard}>
        <span className={waiting ? styles.stateIconWarning : styles.stateIcon} aria-hidden="true">
          <Icon icon={waiting ? FileX : FileSearch} size={20} />
        </span>
        <div className={styles.stateText} role="status">
          <p className={styles.stateTitle}>{a.lostTitle}</p>
          <p className={styles.muted}>{waiting ? a.lostBody : a.lostReady}</p>
        </div>
        <Button variant={waiting ? "primary" : "ghost"} loading={busy} onClick={() => void find()}>
          {a.find}
        </Button>
      </div>
      {failed && <Banner tone="danger">{failed}</Banner>}
      {refused && (
        <>
          <Banner tone="warning">{refused.words}</Banner>
          <LinkRecording
            key={refused.path}
            lesson={lesson}
            title={t.lesson.states.lostAudioTitle}
            body={t.lesson.states.noAudioBody}
            offer={{ path: refused.path, onCancel: () => setRefused(null) }}
            onLinked={() => setRefused(null)}
          />
        </>
      )}
    </Card>
  );
}
