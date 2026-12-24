import { CircleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Banner, Button, Card, ChoiceList, Icon } from "../../components";
import { useI18n } from "../../i18n";
import { backendDate, recordingFile } from "../../rpc/lessons";
import { shallowEqual, useActions, useAppState } from "../../state";
import { useWhy } from "../useWhy";
import { LessonTexts } from "./LessonTexts";
import { courseNameOf, type LessonDetail, type NotesBlock } from "./model";
import styles from "./Lesson.module.css";

export interface ReviewSourcesProps {
  lesson: LessonDetail;
  block: NotesBlock;
  /** The one main action of the page, unless something else comes first. */
  primary: boolean;
  onOpen: (path: string) => void;
}

/**
 * Why the engine writes no notes for this lesson, and the way out: after a new number, or with two
 * texts, the student says which of its files is right (`review-sources`).
 */
export function ReviewSources({ lesson, block, primary, onOpen }: ReviewSourcesProps) {
  const { t, format } = useI18n();
  const r = t.lesson.review;
  const actions = useActions();
  const why = useWhy();
  const names = useAppState((state) => ({ config: state.config.config, dashboard: state.capture.dashboard }), shallowEqual);
  const [choice, setChoice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const variant = primary ? "primary" : "soft";

  let title: string;
  let body: string;
  let content: ReactNode;
  if (block.kind === "elsewhere") {
    const other = block.lesson;
    title = r.elsewhereTitle;
    body = r.elsewhereBody(other.number ? t.common.courseLesson(courseNameOf(other.course ?? null, names), other.number) : other.title, lesson.number ?? 0);
    content = (
      <div className={styles.stateActions}>
        <Button variant={variant} onClick={() => actions.ui.navigate({ name: "lesson", id: other.id })}>
          {r.openOther}
        </Button>
      </div>
    );
  } else {
    const { transcripts, recording, from } = block;
    const transcript = transcripts.find((candidate) => candidate.id === choice) ?? transcripts[0];
    const file = transcript ?? recording;
    const source = transcript ? { transcript: transcript.id } : recording ? { recording: recording.id } : null;
    const confirm = async () => {
      if (!source || !lesson.registryId) return;
      setBusy(true);
      setFailed(null);
      const result = await actions.library.confirmSources(lesson.registryId, source);
      setBusy(false);
      if (result.ok) actions.ui.toast({ message: transcript ? r.confirmed : r.confirmedRecording, tone: "success" });
      else setFailed(why(result, r.error));
    };
    const two = from === null && transcripts.length > 1;
    title = two ? r.twoTitle : r.title;
    body = two ? r.twoBody : from !== null && from !== lesson.number && lesson.number !== null ? r.body(from, lesson.number) : r.bodyUnknown;
    content = (
      <>
        {transcripts.length > 1 ? (
          <ChoiceList
            label={r.choose}
            value={transcript?.id ?? ""}
            onChange={setChoice}
            choices={transcripts.map((candidate) => {
              const created = backendDate(candidate.created_at);
              return { value: candidate.id, label: recordingFile(candidate), description: created ? format.dayShort(created) : undefined };
            })}
          />
        ) : file ? (
          <p className={styles.fileName}>{recordingFile(file)}</p>
        ) : (
          <p className={styles.muted}>{r.nothing}</p>
        )}
        {failed && <Banner tone="danger">{failed}</Banner>}
        {source && (
          <div className={styles.stateActions}>
            {transcripts.length > 1 && lesson.registryId && (
              <Button variant="ghost" onClick={() => setJoining(true)}>
                {r.parts}
              </Button>
            )}
            {transcript && (
              <Button variant="ghost" onClick={() => onOpen(transcript.path)}>
                {r.open}
              </Button>
            )}
            <Button variant={variant} loading={busy} onClick={() => void confirm()}>
              {transcript ? r.confirm : r.confirmRecording}
            </Button>
          </div>
        )}
      </>
    );
  }

  return (
    <Card as="section" aria-label={title} className={styles.chooseCard}>
      <div className={styles.removedHead}>
        <span className={styles.stateIconWarning} aria-hidden="true">
          <Icon icon={CircleAlert} size={20} />
        </span>
        <div className={styles.stateText}>
          <p className={styles.stateTitle}>{title}</p>
          <p className={styles.muted}>{body}</p>
        </div>
      </div>
      {content}
      {joining && lesson.registryId && <LessonTexts lesson={lesson} registryId={lesson.registryId} joining onClose={() => setJoining(false)} />}
    </Card>
  );
}
