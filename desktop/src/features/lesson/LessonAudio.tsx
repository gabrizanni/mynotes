import { useId, useState } from "react";

import { Banner, Button, Dialog, Select } from "../../components";
import { useI18n } from "../../i18n";
import type { LibraryRecording } from "../../rpc";
import { backendDate, recordingFile, recordingsOf } from "../../rpc/lessons";
import { shallowEqual, useActions, useAppState } from "../../state";
import type { AudioMove } from "../../state/slices/library";
import { LostAudio } from "./AbsentAudio";
import { LessonSelect, lessonName } from "./LessonSelect";
import { isAside, isInCloud, isLocal, registryLesson, type LessonDetail } from "./model";
import { useChange } from "./useChange";
import styles from "./Lesson.module.css";

/** The choice that is no lesson: back among the files to sort. */
const NONE = "none";

type Step = { kind: "list" } | { kind: "move"; recording: LibraryRecording; target: string } | { kind: "confirm"; recording: LibraryRecording; plan: AudioMove; from: "list" | "move" };

export interface LessonAudioProps {
  lesson: LessonDetail;
  registryId: string;
  onClose: () => void;
}

/**
 * The audio of a lesson, at any time: which recordings count, which belongs to another lesson, and
 * which one of the collection belongs here. A move is shown before it is made: the text follows.
 */
export function LessonAudio({ lesson, registryId, onClose }: LessonAudioProps) {
  const { t, format } = useI18n();
  const a = t.lesson.audio;
  const f = t.lesson.files;
  const actions = useActions();
  const { library, config, dashboard } = useAppState((state) => ({ library: state.library.library, config: state.config.config, dashboard: state.capture.dashboard }), shallowEqual);
  const names = { config, dashboard };
  const { busy, failed, run, forget } = useChange(a.error);
  const [step, setStep] = useState<Step>({ kind: "list" });
  const [adding, setAdding] = useState("");
  const rowId = useId();
  const row = registryLesson(registryId, library);
  const recordings = row ? recordingsOf(row, library) : [];
  const gone = (row?.recording_ids ?? []).filter((id) => !recordings.some((recording) => recording.id === id));
  const usable = recordings.filter((recording) => isLocal(recording) && !recording.source_excluded);
  const { ready, hearing, failed: broken } = lesson.unheard;
  const unheard = [...ready, ...hearing, ...broken].map((recording) => recording.id);

  const owner = (recording: LibraryRecording) => library?.lessons?.find((item) => item.recording_ids.includes(recording.id)) ?? null;
  const facts = (recording: LibraryRecording) => {
    const recorded = backendDate(recording.recorded_at);
    return [recorded && `${format.dayShort(recorded)} · ${format.time(recorded)}`, recording.duration ? format.clock(recording.duration) : null];
  };
  // Those that wait for a lesson come first: they are what the student is looking for.
  const others = (library?.recordings ?? [])
    .filter((recording) => !recordings.includes(recording))
    .map((recording) => ({ recording, lesson: owner(recording) }))
    .sort((x, y) => Number(Boolean(x.lesson?.course)) - Number(Boolean(y.lesson?.course)));

  const go = (next: Step) => {
    forget();
    setStep(next);
  };
  const plan = async (recording: LibraryRecording, target: string | null, from: "list" | "move") => {
    const seen = await run("plan", () => actions.library.previewMove(recording.id, target));
    if (seen) setStep({ kind: "confirm", recording, plan: seen.value, from });
  };
  const place = (target: string | null) => {
    const to = target === null ? null : registryLesson(target, library);
    return to ? lessonName(t, to, names) : null;
  };
  const move = async ({ recording, plan: seen }: Extract<Step, { kind: "confirm" }>) => {
    const to = place(seen.target);
    const done = await run("move", () => actions.library.moveAudio(seen), () => (to ? f.moved(recordingFile(recording), to) : a.detached(recordingFile(recording))));
    setAdding("");
    // Refused because something changed since: the preview is no longer true.
    setStep({ kind: "list" });
    if (done && recordings.length === 1 && seen.target !== registryId) onClose();
  };

  let content;
  let footer;
  if (step.kind === "move") {
    content = (
      <>
        <p className={styles.fileName}>{recordingFile(step.recording)}</p>
        <LessonSelect label={f.belongsTo} value={step.target} onChange={(target) => go({ ...step, target })} except={registryId} course={lesson.courseCode} other={{ value: NONE, label: a.noLesson }} />
      </>
    );
    footer = (
      <>
        <Button variant="ghost" disabled={busy !== null} onClick={() => go({ kind: "list" })}>
          {t.common.back}
        </Button>
        <Button variant="primary" loading={busy === "plan"} disabled={step.target === ""} onClick={() => void plan(step.recording, step.target === NONE ? null : step.target, "move")}>
          {t.common.continue}
        </Button>
      </>
    );
  } else if (step.kind === "confirm") {
    const { recording, plan: seen } = step;
    const from = owner(recording);
    const to = place(seen.target);
    content = (
      <>
        <p>{to ? a.confirm(recordingFile(recording), to) : a.confirmDetach(recordingFile(recording))}</p>
        {seen.target === registryId && from?.course && <p>{a.leaves(lessonName(t, from, names))}</p>}
        {seen.transcripts.length > 0 && <p>{a.follow(seen.transcripts)}</p>}
        {(from?.in_course_word || lesson.notes.inWord) && <p className={styles.muted}>{f.notesStay}</p>}
      </>
    );
    footer = (
      <>
        <Button variant="ghost" disabled={busy !== null} onClick={() => go(step.from === "move" ? { kind: "move", recording, target: seen.target ?? NONE } : { kind: "list" })}>
          {t.common.back}
        </Button>
        <Button variant="primary" loading={busy === "move"} onClick={() => void move(step)}>
          {to ? f.moveNow : a.detach}
        </Button>
      </>
    );
  } else {
    content = (
      <>
        <p>{recordings.length === 0 ? a.none : recordings.length === 1 ? a.one : a.body}</p>
        <ul role="list" className={styles.fileRows}>
          {recordings.map((recording) => {
            const out = recording.source_excluded === true;
            const aside = isAside(recording, recordings);
            const state = out ? a.isOut : aside ? a.isAside : isInCloud(recording) ? a.inCloud : unheard.includes(recording.id) ? a.isUnheard : usable.length > 1 && recording.source_selected ? a.isUsed : null;
            return (
              <li key={recording.id} className={styles.fileRow}>
                <span className={styles.fileRowText}>
                  <span id={`${rowId}${recording.id}`} className={styles.fileName}>
                    {recordingFile(recording)}
                  </span>
                  <span className={styles.muted}>{[...facts(recording), state].filter(Boolean).join(" · ")}</span>
                </span>
                <span className={styles.fileRowActions}>
                  <Button
                    variant={out || aside ? "soft" : "ghost"}
                    size="sm"
                    about={`${rowId}${recording.id}`}
                    loading={busy === recording.id}
                    disabled={busy !== null}
                    onClick={() => void run(recording.id, () => actions.library.leaveOut(recording.id, !(out || aside)), () => (out || aside ? a.takenBack : a.leftOut)(recordingFile(recording)))}
                  >
                    {out || aside ? a.takeBack : a.leaveOut}
                  </Button>
                  <Button variant="ghost" size="sm" about={`${rowId}${recording.id}`} disabled={busy !== null} onClick={() => go({ kind: "move", recording, target: "" })}>
                    {f.move}
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
        {gone.map((id) => (
          <LostAudio key={id} lesson={lesson} recordingId={id} />
        ))}
        {others.length > 0 && (
          <div className={styles.dialogFields}>
            <Select
              label={a.add}
              hint={a.addHint}
              value={adding}
              onChange={(event) => setAdding(event.target.value)}
              options={[
                { value: "", label: a.choose, disabled: true },
                ...others.map(({ recording, lesson: at }) => ({ value: recording.id, label: [recordingFile(recording), facts(recording)[0], at?.course ? lessonName(t, at, names) : a.toSort].filter(Boolean).join(" · ") })),
              ]}
            />
            <div className={styles.stateActions}>
              <Button
                variant="soft"
                loading={busy === "plan"}
                disabled={adding === "" || busy !== null}
                onClick={() => {
                  const chosen = others.find(({ recording }) => recording.id === adding);
                  if (chosen) void plan(chosen.recording, registryId, "list");
                }}
              >
                {a.addNow}
              </Button>
            </div>
          </div>
        )}
      </>
    );
    footer = (
      <Button variant="primary" onClick={onClose}>
        {t.common.close}
      </Button>
    );
  }

  return (
    <Dialog open onClose={onClose} dismissible={busy === null} title={step.kind === "list" ? a.title : step.kind === "move" ? f.moveTitle : a.confirmTitle} footer={footer}>
      <div className={styles.dialogFields}>
        {content}
        {failed && <Banner tone="danger">{failed}</Banner>}
      </div>
    </Dialog>
  );
}
