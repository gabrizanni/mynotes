import { EyeOff, FileAudio, FileText, FolderInput, Plus } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { Button, Icon, StatusChip, TextField } from "../../components";
import { useI18n, type Messages } from "../../i18n";
import { useActions, useAppState } from "../../state";
import { PlacedError } from "../PlacedError";
import { usePlacedError } from "../usePlacedError";
import { useWhy } from "../useWhy";
import { backendDate, fromRecorder, recordingFile } from "../../rpc/lessons";
import { CourseChoice } from "../courses/CourseChoice";
import { askNewCourse, type Waiting } from "../onboarding/newCourse";
import { assignmentRows, looseFiles, namesOf, proposeNumbers, suggestedCourse } from "./assignment";
import type { LibraryItem } from "./model";
import { NextAction } from "./NextAction";
import { useNames } from "./useNames";
import styles from "./Library.module.css";

export function itemLabel(t: Messages, item: LibraryItem): string {
  if (item.courseName && item.lessonNumber) return t.common.courseLesson(item.courseName, item.lessonNumber);
  return item.title;
}

/** A recording without a course: which one, and which lesson of it. */
function AssignForm({ item, courses, waiting, Sub }: Pick<LibraryDetailProps, "item" | "courses" | "waiting"> & { Sub: "h3" | "h4" }) {
  const { t } = useI18n();
  const d = t.library.detail;
  const actions = useActions();
  const why = useWhy();
  const library = useAppState((state) => state.library.library);
  const route = useAppState((state) => state.ui.route);
  const left = waiting?.item === item.id ? waiting : null;
  const [chosen, setChosen] = useState<string | null>(left?.course ?? null);
  const [number, setNumber] = useState<string | null>(left?.number ?? null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, place] = usePlacedError();

  const files = useMemo(() => looseFiles([item]), [item]);
  const said = useNames(namesOf(files), courses);
  const [file] = files;
  if (!file) return null;
  const addCourse = () => askNewCourse(actions.ui, route, { waiting: { kind: "recording", item: item.id, number, course: chosen } });
  if (courses.length === 0) {
    return (
      <section className={styles.assign} aria-label={d.assignTitle}>
        <Sub className={styles.detailSubtitle}>{d.assignTitle}</Sub>
        <p className={styles.detailBody}>{t.library.noCoursesBody}</p>
        <div>
          <Button variant="primary" icon={Plus} onClick={addCourse}>
            {t.courses.addCourse}
          </Button>
        </div>
      </section>
    );
  }

  const evident = suggestedCourse(file, courses, library, null, said) ?? (courses.length === 1 ? courses[0]?.code : null);
  const code = chosen ?? evident ?? "";
  const course = courses.find((candidate) => candidate.code === code);
  const { numbers, problems } = proposeNumbers(files, course ?? { code: "", name: "" }, library, said, number === null ? undefined : new Map([[file.id, number]]));
  const shown = course ? (numbers.get(file.id) ?? "") : (number ?? "");
  const problem = problems.get(file.id);

  const assign = async () => {
    setChecked(true);
    place(null);
    if (!course || problem === "invalid") return;
    setBusy(true);
    const result = await actions.library.assign(assignmentRows(files, course.code, numbers));
    setBusy(false);
    if (!result.ok) place(why(result, d.assignFailed(course.name)));
    else if (result.value.kind === "assigned") actions.ui.toast({ message: d.assigned(course.name), tone: "success" });
    else place(result.value.kind === "later" ? d.assignLater : d.assignTaken(course.name, result.value.number));
  };

  return (
    <section className={styles.assign} aria-label={d.assignTitle}>
      <Sub className={styles.detailSubtitle}>{d.assignTitle}</Sub>
      <p className={styles.detailBody}>{d.assignBody}</p>
      <div className={styles.assignFields}>
        <CourseChoice value={code} courses={courses} missing={checked && !course} disabled={busy} onChange={setChosen} onNew={addCourse} />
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
      <PlacedError>{failed}</PlacedError>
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
  /** What was chosen before leaving to add a course. */
  waiting?: Extract<Waiting, { kind: "recording" }> | null;
  headingLevel?: 2 | 3;
}

/** The selected lesson: what to do next with it, then its files. */
export function LibraryDetail({ item, courses, waiting = null, headingLevel = 2 }: LibraryDetailProps) {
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
      {item.unassigned && !item.hidden && <AssignForm item={item} courses={courses} waiting={waiting} Sub={Sub} />}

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
