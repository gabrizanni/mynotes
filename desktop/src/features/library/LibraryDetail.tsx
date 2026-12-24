import { EyeOff, FileAudio, FileText, FolderInput, Plus } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { Button, Icon, StatusChip, TextField } from "../../components";
import { useI18n, type Messages } from "../../i18n";
import { useActions, useAppState } from "../../state";
import { useWhy } from "../useWhy";
import { backendDate, fromRecorder, recordingFile } from "../../rpc/lessons";
import { AddCourseDialog } from "../courses/AddCourseDialog";
import { CourseChoice, existingCourse, NO_COURSE, pickedCourse, useEnsureCourse, type CoursePick } from "../courses/CourseChoice";
import { assignmentRows, looseFiles, proposeNumbers, suggestedCourse } from "./assignment";
import type { LibraryItem } from "./model";
import { NextAction } from "./NextAction";
import styles from "./Library.module.css";

export function itemLabel(t: Messages, item: LibraryItem): string {
  if (item.courseName && item.lessonNumber) return t.common.courseLesson(item.courseName, item.lessonNumber);
  return item.title;
}

/** A recording without a course: which one, and which lesson of it. */
function AssignForm({ item, courses, Sub }: { item: LibraryItem; courses: LibraryDetailProps["courses"]; Sub: "h3" | "h4" }) {
  const { t } = useI18n();
  const d = t.library.detail;
  const actions = useActions();
  const why = useWhy();
  const ensureCourse = useEnsureCourse();
  const library = useAppState((state) => state.library.library);
  const [addingCourse, setAddingCourse] = useState(false);
  const [chosen, setChosen] = useState<CoursePick | null>(null);
  const [number, setNumber] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);

  const files = useMemo(() => looseFiles([item]), [item]);
  const [file] = files;
  if (!file) return null;
  if (courses.length === 0) {
    return (
      <section className={styles.assign} aria-label={d.assignTitle}>
        <Sub className={styles.detailSubtitle}>{d.assignTitle}</Sub>
        <p className={styles.detailBody}>{t.library.noCoursesBody}</p>
        <div>
          <Button variant="primary" icon={Plus} onClick={() => setAddingCourse(true)}>
            {t.courses.addCourse}
          </Button>
        </div>
        {addingCourse && <AddCourseDialog onClose={() => setAddingCourse(false)} />}
      </section>
    );
  }

  const evident = suggestedCourse(file, courses, library, null) ?? (courses.length === 1 ? courses[0]?.code : null);
  const pick = chosen ?? (evident ? existingCourse(evident) : NO_COURSE);
  const course = pickedCourse(pick, courses);
  const { numbers, problems } = proposeNumbers(files, course ?? { code: "", name: "" }, library, number === null ? undefined : new Map([[file.id, number]]));
  const shown = course ? (numbers.get(file.id) ?? "") : (number ?? "");
  const problem = problems.get(file.id);

  const assign = async () => {
    setChecked(true);
    if (!course || problem === "invalid") return;
    setBusy(true);
    try {
      const result = await actions.library.assign(assignmentRows(files, await ensureCourse(course), numbers));
      if (!result.ok) throw result.cause;
      if (result.value.kind === "assigned") actions.ui.toast({ message: d.assigned(course.name), tone: "success" });
      else actions.ui.toast({ message: result.value.kind === "later" ? d.assignLater : d.assignTaken(course.name, result.value.number), tone: "warning" });
    } catch (error) {
      actions.ui.toast({ message: why(error, d.assignFailed(course.name)), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={styles.assign} aria-label={d.assignTitle}>
      <Sub className={styles.detailSubtitle}>{d.assignTitle}</Sub>
      <p className={styles.detailBody}>{d.assignBody}</p>
      <div className={styles.assignFields}>
        <CourseChoice value={pick} courses={courses} missing={checked && !course} disabled={busy} onChange={setChosen} />
        <TextField
          label={d.assignNumber}
          optional
          inputMode="numeric"
          autoComplete="off"
          value={shown}
          error={checked && problem === "invalid" ? t.calendar.dialog.invalidNumber : undefined}
          onChange={(event) => setNumber(event.target.value)}
        />
      </div>
      <div>
        <Button variant="primary" icon={FolderInput} loading={busy} onClick={() => void assign()}>
          {d.assign}
        </Button>
      </div>
    </section>
  );
}

export interface LibraryDetailProps {
  item: LibraryItem;
  courses: ReadonlyArray<{ code: string; name: string }>;
  headingLevel?: 2 | 3;
}

/** The selected lesson: what to do next with it, then its files. */
export function LibraryDetail({ item, courses, headingLevel = 2 }: LibraryDetailProps) {
  const { t, format } = useI18n();
  const d = t.library.detail;
  const titleId = useId();

  const Heading = headingLevel === 2 ? "h2" : "h3";
  const Sub = headingLevel === 2 ? "h3" : "h4";
  const meta = [item.date ? format.dayLong(item.date) : t.library.row.dateUnknown, item.duration ? d.duration(format.minutes(item.duration)) : null].filter(Boolean).join(" · ");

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
      <NextAction item={item} />
      {item.unassigned && !item.hidden && <AssignForm item={item} courses={courses} Sub={Sub} />}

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
              <p className={styles.detailBody}>{item.transcription !== "COMPLETED" ? d.noTranscripts : (item.lessonId ?? item.lectureId) ? d.transcribedInLesson : d.transcribed}</p>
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
        </section>
      )}
    </article>
  );
}
