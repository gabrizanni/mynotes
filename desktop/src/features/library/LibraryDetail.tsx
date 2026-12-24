import { AudioLines, EyeOff, FileAudio, FileText, FolderInput, Plus } from "lucide-react";
import { useId, useState } from "react";

import { Button, Icon, Select, StatusChip, TextField } from "../../components";
import { useI18n, type Messages } from "../../i18n";
import { routeToHash, useActions, useAppState } from "../../state";
import { useWhy } from "../useWhy";
import { backendDate, fromRecorder, recordingFile } from "../../rpc/lessons";
import { RestoreWordButton } from "../courses/RestoreWord";
import { RestoreLesson } from "../lesson/RestoreLesson";
import { useOpenFile } from "../lesson/useOpenFile";
import { askNewCourse, type Assigning } from "../onboarding/newCourse";
import type { LibraryItem } from "./model";
import styles from "./Library.module.css";

export function itemLabel(t: Messages, item: LibraryItem): string {
  if (item.courseName && item.lessonNumber) return t.common.courseLesson(item.courseName, item.lessonNumber);
  return item.title;
}

export interface LibraryDetailProps {
  item: LibraryItem;
  courses: ReadonlyArray<{ code: string; name: string }>;
  /** What was chosen before leaving to add a course. */
  assigning?: Assigning | null;
  headingLevel?: 2 | 3;
}

/** The selected lesson's files, with one fix when something is missing. */
export function LibraryDetail({ item, courses, assigning = null, headingLevel = 2 }: LibraryDetailProps) {
  const { t, format } = useI18n();
  const d = t.library.detail;
  const actions = useActions();
  const why = useWhy();
  const titleId = useId();
  const route = useAppState((state) => state.ui.route);
  const left = assigning?.item === item.id ? assigning : null;
  const [busy, setBusy] = useState<"transcribe" | "assign" | null>(null);
  const [picked, setCourse] = useState<string | null>(left?.course ?? null);
  // The courses can arrive after the recording: the one the list shows is the one it goes to.
  const course = picked ?? courses[0]?.code ?? "";
  const [number, setNumber] = useState(left?.number ?? "");
  const addCourse = () => askNewCourse(actions.ui, route, { assigning: { item: item.id, number, course: picked } });
  const [numberError, setNumberError] = useState<string | null>(null);

  // Two lessons can have the same number, and so the same lecture id: the registry's is its own.
  const pageId = item.lessonId ?? item.lectureId;

  const word = item.notes?.inWord ? item.notes.word : null;
  const { openWord } = useOpenFile();

  const Heading = headingLevel === 2 ? "h2" : "h3";
  const Sub = headingLevel === 2 ? "h3" : "h4";
  const meta = [item.date ? format.dayLong(item.date) : t.library.row.dateUnknown, item.duration ? d.duration(format.minutes(item.duration)) : null].filter(Boolean).join(" · ");
  const transcribable = item.recordings.filter((recording) => recording.can_transcribe === true && (recording.transcription_status ?? "NOT_STARTED") === "NOT_STARTED");

  const transcribe = async () => {
    setBusy("transcribe");
    const result = await actions.queue.enqueue(transcribable.map((recording) => recording.id));
    setBusy(null);
    actions.ui.toast(result.ok ? { message: t.activity.done.enqueued(result.value.added, result.value.skipped), tone: "success" } : { message: why(result, d.transcribeFailed), tone: "danger" });
  };

  const assign = async () => {
    const recording = item.recordings[0];
    if (!recording || !course) return;
    const lesson = number.trim() === "" ? undefined : Number(number);
    if (lesson !== undefined && (!Number.isInteger(lesson) || lesson < 1 || lesson > 999)) {
      setNumberError(t.calendar.dialog.invalidNumber);
      return;
    }
    setNumberError(null);
    setBusy("assign");
    const result = await actions.library.assignCourse(recording.id, course, lesson);
    setBusy(null);
    const name = courses.find((candidate) => candidate.code === course)?.name ?? course;
    if (!result.ok) actions.ui.toast({ message: why(result, d.assignFailed(name)), tone: "danger" });
    else if (result.value.kind !== "assigned") actions.ui.toast({ message: result.value.kind === "later" ? d.assignLater : d.assignTaken(name, lesson ?? 0), tone: "warning" });
    // The engine can keep the course and leave the number out.
    else if (lesson !== undefined && result.value.number !== lesson) actions.ui.toast({ message: d.assignedNoNumber(name, lesson), tone: "warning" });
    else actions.ui.toast({ message: d.assigned(name), tone: "success" });
  };

  return (
    <article className={styles.detail} aria-labelledby={titleId}>
      <header className={styles.detailHead}>
        <Heading id={titleId} className={styles.detailTitle}>
          {itemLabel(t, item)}
        </Heading>
        <p className={styles.detailMeta}>{meta}</p>
        <div className={styles.detailChips}>
          {item.recordings.length > 0 || item.transcripts.length > 0 ? <StatusChip kind="transcription" status={item.transcription} /> : null}
          {item.notes && <StatusChip kind={item.notes.chip.kind} status={item.notes.chip.status} />}
          {item.upcoming && <StatusChip kind="recording" status={item.upcoming} />}
          {item.unassigned && <StatusChip kind="recording" status="NEEDS_COURSE" />}
        </div>
      </header>

      {item.hidden && (
        <p className={styles.detailNote}>
          <Icon icon={EyeOff} size={16} />
          {d.hidden}
        </p>
      )}
      {item.hidden && item.lessonId && <RestoreLesson key={item.lessonId} registryId={item.lessonId} />}

      {item.unassigned && item.recordings.length > 0 && !item.hidden && courses.length === 0 && (
        <section className={styles.assign} aria-label={d.assignTitle}>
          <Sub className={styles.detailSubtitle}>{d.assignTitle}</Sub>
          <p className={styles.detailBody}>{t.library.noCoursesBody}</p>
          <div>
            <Button variant="soft" icon={Plus} onClick={addCourse}>
              {t.courses.addCourse}
            </Button>
          </div>
        </section>
      )}
      {item.unassigned && item.recordings.length > 0 && !item.hidden && courses.length > 0 && (
        <section className={styles.assign} aria-label={d.assignTitle}>
          <Sub className={styles.detailSubtitle}>{d.assignTitle}</Sub>
          <p className={styles.detailBody}>{d.assignBody}</p>
          <div className={styles.assignFields}>
            <Select label={d.assignCourse} value={course} options={courses.map((option) => ({ value: option.code, label: option.name }))} onChange={(event) => setCourse(event.target.value)} />
            <TextField label={d.assignNumber} optional inputMode="numeric" value={number} error={numberError ?? undefined} onChange={(event) => setNumber(event.target.value)} />
          </div>
          <div className={styles.assignActions}>
            <Button variant="outline" size="sm" icon={FolderInput} loading={busy === "assign"} disabled={!course} onClick={() => void assign()}>
              {d.assign}
            </Button>
            <Button variant="ghost" size="sm" icon={Plus} disabled={busy === "assign"} onClick={addCourse}>
              {d.newCourse}
            </Button>
          </div>
        </section>
      )}

      {!item.onlyNotes && (
        <>
          <section className={styles.detailSection}>
            <Sub className={styles.detailSubtitle}>{d.recordings}</Sub>
            {item.recordings.length === 0 ? (
              <p className={styles.detailBody}>{d.noRecordings}</p>
            ) : (
              <ul className={styles.files} role="list">
                {item.recordings.map((recording) => (
                  <li key={recording.id} className={styles.file}>
                    <Icon icon={FileAudio} size={16} className={styles.fileIcon} />
                    <span className={styles.fileText}>
                      <span className={styles.fileName}>{recordingFile(recording)}</span>
                      <span className={styles.fileMeta}>
                        {[
                          fromRecorder(recording) ? t.library.row.recorded : t.library.row.imported,
                          recording.duration ? format.clock(recording.duration) : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={styles.detailSection}>
            <Sub className={styles.detailSubtitle}>{d.transcripts}</Sub>
            {item.transcripts.length === 0 ? (
              // Without a library folder there is no TXT to list, but the lesson page reads the text.
              <p className={styles.detailBody}>{item.transcription !== "COMPLETED" ? d.noTranscripts : pageId ? d.transcribedInLesson : d.transcribed}</p>
            ) : (
              <ul className={styles.files} role="list">
                {item.transcripts.map((transcript) => {
                  const created = backendDate(transcript.created_at);
                  return (
                    <li key={transcript.id} className={styles.file}>
                      <Icon icon={FileText} size={16} className={styles.fileIcon} />
                      <span className={styles.fileText}>
                        <span className={styles.fileName}>{recordingFile(transcript)}</span>
                        {created && <span className={styles.fileMeta}>{d.created(format.dayShort(created))}</span>}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}

      {item.notes?.inWord && (
        <section className={styles.detailSection}>
          <Sub className={styles.detailSubtitle}>{d.notes}</Sub>
          <p className={styles.detailBody}>
            {item.notes.word.missing
              ? item.notes.word.restorable
                ? t.courses.notes.wordRestorable
                : t.courses.notes.wordMissing
              : item.notes.updatedAt
                ? d.notesAdded(`${format.dayShort(item.notes.updatedAt)} · ${format.time(item.notes.updatedAt)}`)
                : t.lesson.rail.notesReady}
          </p>
          <RestoreWordButton code={item.courseCode} show={item.notes.word.restorable} />
        </section>
      )}

      {(transcribable.length > 0 || pageId) && (
        <div className={styles.detailActions}>
          {transcribable.length > 0 && !item.hidden && (
            <Button variant="outline" icon={AudioLines} loading={busy === "transcribe"} onClick={() => void transcribe()}>
              {d.transcribe}
            </Button>
          )}
          {word?.path && (
            <Button variant="soft" icon={FileText} onClick={() => openWord(word)}>
              {t.courses.openInWord}
            </Button>
          )}
          {pageId && (
            <a className={styles.detailLink} href={routeToHash({ name: "lesson", id: pageId })}>
              {d.openLesson}
            </a>
          )}
        </div>
      )}
    </article>
  );
}
