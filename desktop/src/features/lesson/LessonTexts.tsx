import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useId, useState } from "react";

import { Banner, Button, Dialog, IconButton } from "../../components";
import { useI18n } from "../../i18n";
import type { LibraryTranscript } from "../../rpc";
import { backendDate, recordingFile, recordingsOf } from "../../rpc/lessons";
import { shallowEqual, useActions, useAppState } from "../../state";
import { LessonSelect, lessonName } from "./LessonSelect";
import { registryLesson, usedTranscript, type LessonDetail } from "./model";
import { useChange } from "./useChange";
import { useOpenFile } from "./useOpenFile";
import styles from "./Lesson.module.css";

type Step = { kind: "list" } | { kind: "join"; order: readonly string[] } | { kind: "move"; transcript: LibraryTranscript; target: string };

export interface LessonTextsProps {
  lesson: LessonDetail;
  registryId: string;
  /** Straight to the order of the parts. */
  joining?: boolean;
  onClose: () => void;
}

/**
 * The transcripts of a lesson, at any time: which one the notes are written from, which belongs to
 * another lesson, and which are parts of one lesson and become one text.
 */
export function LessonTexts({ lesson, registryId, joining = false, onClose }: LessonTextsProps) {
  const { t, format } = useI18n();
  const x = t.lesson.texts;
  const actions = useActions();
  const { openFile } = useOpenFile();
  const { library, config, dashboard } = useAppState((state) => ({ library: state.library.library, config: state.config.config, dashboard: state.capture.dashboard }), shallowEqual);
  const { busy, failed, run, forget } = useChange(x.error);
  const rowId = useId();
  const row = registryLesson(registryId, library);
  const recordings = row ? recordingsOf(row, library) : [];
  const texts = (library?.transcripts ?? []).filter((transcript) => row?.transcript_ids.includes(transcript.id));
  // A text that was joined from others is not a part of itself.
  const parts = texts.filter((transcript) => !transcript.parts_titles?.length);
  const used = row ? usedTranscript(row, recordings, texts) : null;

  // Only where the list starts: the student sees the order, and what is sent is theirs.
  const said = (transcript: LibraryTranscript) => recordings.find((recording) => recording.id === transcript.recording_id)?.recorded_at ?? "";
  const inOrder = () => [...parts].sort((a, b) => said(a).localeCompare(said(b)) || recordingFile(a).localeCompare(recordingFile(b), undefined, { numeric: true })).map((transcript) => transcript.id);
  const [step, setStep] = useState<Step>(() => (joining ? { kind: "join", order: inOrder() } : { kind: "list" }));
  const go = (next: Step) => {
    forget();
    setStep(next);
  };

  const join = async (order: readonly string[]) => {
    if (await run("join", () => actions.library.joinTranscripts(registryId, order), (names) => t.library.transcript.joined(names))) onClose();
  };
  const move = async ({ transcript, target }: Extract<Step, { kind: "move" }>) => {
    const to = registryLesson(target, library);
    if (to && (await run("move", () => actions.library.moveTranscript(registryId, transcript.id, target), () => t.lesson.files.moved(recordingFile(transcript), lessonName(t, to, { config, dashboard }))))) setStep({ kind: "list" });
  };

  const notesStay = lesson.notes.inWord && <p className={styles.muted}>{t.lesson.files.notesStay}</p>;

  let content;
  let footer;
  if (step.kind === "join") {
    const { order } = step;
    const swap = (index: number, by: 1 | -1) => {
      const next = [...order];
      const [moved] = next.splice(index, 1);
      if (moved) next.splice(index + by, 0, moved);
      go({ kind: "join", order: next });
    };
    content = (
      <>
        <p>{x.joinBody}</p>
        {!lesson.lectureId && <Banner tone="warning">{x.joinNeedsNumber}</Banner>}
        <ol className={styles.fileRows}>
          {order.map((id, index) => {
            const transcript = parts.find((candidate) => candidate.id === id);
            if (!transcript) return null;
            const name = recordingFile(transcript);
            return (
              <li key={id} className={styles.fileRow}>
                <span className={styles.fileRowText}>
                  <span className={styles.fileName}>{`${index + 1}. ${name}`}</span>
                </span>
                <span className={styles.fileRowActions}>
                  <IconButton size="sm" icon={ArrowUp} label={x.earlier(name)} disabled={index === 0} onClick={() => swap(index, -1)} />
                  <IconButton size="sm" icon={ArrowDown} label={x.later(name)} disabled={index === order.length - 1} onClick={() => swap(index, 1)} />
                  <IconButton size="sm" icon={X} label={x.notAPart(name)} disabled={order.length < 3} onClick={() => go({ kind: "join", order: order.filter((other) => other !== id) })} />
                </span>
              </li>
            );
          })}
        </ol>
        {notesStay}
      </>
    );
    footer = (
      <>
        <Button variant="ghost" disabled={busy !== null} onClick={joining ? onClose : () => go({ kind: "list" })}>
          {joining ? t.common.cancel : t.common.back}
        </Button>
        <Button variant="primary" loading={busy === "join"} disabled={order.length < 2 || !lesson.lectureId} onClick={() => void join(order)}>
          {x.joinNow}
        </Button>
      </>
    );
  } else if (step.kind === "move") {
    content = (
      <>
        <p className={styles.fileName}>{recordingFile(step.transcript)}</p>
        <LessonSelect label={t.lesson.files.belongsTo} value={step.target} onChange={(target) => go({ ...step, target })} except={registryId} course={lesson.courseCode} />
        {notesStay}
      </>
    );
    footer = (
      <>
        <Button variant="ghost" disabled={busy !== null} onClick={() => go({ kind: "list" })}>
          {t.common.back}
        </Button>
        <Button variant="primary" loading={busy === "move"} disabled={step.target === ""} onClick={() => void move(step)}>
          {t.lesson.files.moveNow}
        </Button>
      </>
    );
  } else {
    content = (
      <>
        <p>{texts.length === 0 ? x.none : texts.length === 1 ? x.one : x.body}</p>
        <ul role="list" className={styles.fileRows}>
          {texts.map((transcript) => {
            const created = backendDate(transcript.created_at);
            const facts = [created && format.dayShort(created), transcript.parts_titles?.length ? x.joinedFrom(transcript.parts_titles) : null, texts.length > 1 && transcript.id === used ? x.used : null, transcript.recording_id ? x.followsAudio : null];
            return (
              <li key={transcript.id} className={styles.fileRow}>
                <span className={styles.fileRowText}>
                  <span id={`${rowId}${transcript.id}`} className={styles.fileName}>
                    {recordingFile(transcript)}
                  </span>
                  <span className={styles.muted}>{facts.filter(Boolean).join(" · ")}</span>
                </span>
                <span className={styles.fileRowActions}>
                  {texts.length > 1 && transcript.id !== used && (
                    <Button variant="soft" size="sm" about={`${rowId}${transcript.id}`} loading={busy === transcript.id} disabled={busy !== null} onClick={() => void run(transcript.id, () => actions.library.preferTranscript(registryId, transcript.id), () => x.chosen(recordingFile(transcript)))}>
                      {x.use}
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" about={`${rowId}${transcript.id}`} onClick={() => void openFile(transcript.path)}>
                    {x.open}
                  </Button>
                  {!transcript.recording_id && (
                    <Button variant="ghost" size="sm" about={`${rowId}${transcript.id}`} disabled={busy !== null} onClick={() => go({ kind: "move", transcript, target: "" })}>
                      {t.lesson.files.move}
                    </Button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
        {texts.length > 1 && notesStay}
      </>
    );
    footer = (
      <>
        {parts.length > 1 && (
          <Button variant="soft" disabled={busy !== null} onClick={() => go({ kind: "join", order: inOrder() })}>
            {x.join}
          </Button>
        )}
        <Button variant="primary" onClick={onClose}>
          {t.common.close}
        </Button>
      </>
    );
  }

  return (
    <Dialog open onClose={onClose} dismissible={busy === null} title={step.kind === "join" ? x.join : step.kind === "move" ? t.lesson.files.moveTitle : x.title} footer={footer}>
      <div className={styles.dialogFields}>
        {content}
        {failed && <Banner tone="danger">{failed}</Banner>}
      </div>
    </Dialog>
  );
}
