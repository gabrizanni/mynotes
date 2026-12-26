import { CalendarClock, CircleAlert, CircleSlash, Clock, Globe, History, Mic, MicOff, PencilLine, Split, Tag, Trash2, X } from "lucide-react";

import { Button, Icon, IconButton, StatusChip } from "../../components";
import { useI18n } from "../../i18n";
import { routeToHash } from "../../state";
import { recordingWords } from "../useRecoverAudio";
import { PlacedError } from "../PlacedError";
import { usePlacedError } from "../usePlacedError";
import { AssignCourse, type AssignCourseProps } from "./AssignCourse";
import type { CalendarFormat } from "./format";
import { originalTimeLabel, type CalendarLesson } from "./model";
import styles from "./Calendar.module.css";

export interface LessonPopoverProps {
  lesson: CalendarLesson;
  /** The lessons that keep this one from being recorded. */
  rivals: readonly CalendarLesson[];
  /** The others with its number, when that is what keeps it from being recorded. */
  numbered?: readonly CalendarLesson[];
  /** The lessons with this name and no course, this one included. */
  same: readonly CalendarLesson[];
  rule: AssignCourseProps["rule"];
  courses: AssignCourseProps["courses"];
  waiting?: AssignCourseProps["waiting"];
  fmt: CalendarFormat;
  zone: string;
  locale: string;
  busy: boolean;
  now: Date;
  onClose: () => void;
  /** This and the next two change the lesson: null when it is done, or why it is not. */
  onRestore: () => Promise<string | null>;
  onEdit: () => void;
  onToggleRecording: (record: boolean) => Promise<string | null>;
  /** Leave the rivals out, so that this one is recorded. */
  onPrefer: () => Promise<string | null>;
  /** For a lesson added here: `label` says whether it is deleted or only hidden. */
  removal?: { label: string; onSelect: () => void };
}

/** Lesson details from the calendar grid: whether it will be recorded, why not, and one fix each. */
export function LessonPopover({ lesson, rivals, numbered = [], same, rule, courses, waiting = null, fmt, zone, locale, busy, now, onClose, onRestore, onEdit, onToggleRecording, onPrefer, removal }: LessonPopoverProps) {
  const { t, lang } = useI18n();
  const p = t.calendar.popover;
  const [failed, place] = usePlacedError();
  const change = async (work: Promise<string | null>) => {
    place(null);
    place(await work);
  };
  const original = originalTimeLabel(lesson.start, lesson.timezone, zone, locale);
  const future = lesson.start.getTime() > now.getTime();
  const { plan } = lesson;
  const blocked = plan?.records === false ? plan.why : null;
  // Nothing is wrong with these, and nothing is lost.
  const quiet = blocked === "excluded" || blocked === "notALesson" || blocked === "cancelled" || blocked === "sameLesson" || blocked === "otherLesson";
  // What its calendar cancelled or lost cannot be recorded from here, nor what another lesson stands for.
  const canToggle = future && !lesson.clash && (!quiet || blocked === "excluded" || blocked === "notALesson") && blocked !== "gone" && blocked !== "invalid";
  return (
    <div className={styles.popover}>
      <div className={styles.popoverHead}>
        <div className={styles.popoverHeading}>
          <h2 className={styles.popoverTitle}>{lesson.courseName}</h2>
          <p className={styles.popoverMeta}>
            {lesson.lessonNumber ? `${p.lesson(lesson.lessonNumber)} · ` : ""}
            {fmt.dayLong(lesson.start)}
          </p>
        </div>
        <IconButton label={p.close} icon={X} size="sm" onClick={onClose} />
      </div>

      <ul className={styles.facts} role="list">
        <li>
          <Icon icon={Clock} size={16} className={styles.factIcon} />
          <span className="tabular">{fmt.range(lesson.start, lesson.end)}</span>
        </li>
        {original && (
          <li>
            <Icon icon={Globe} size={16} className={styles.factIcon} />
            <span>{p.originalTime(original)}</span>
          </li>
        )}
        <li>
          <Icon icon={CalendarClock} size={16} className={styles.factIcon} />
          <span>{lesson.special ? p.addedHere : lesson.sourceLabel ? p.source(lesson.sourceLabel) : p.addedHere}</span>
        </li>
      </ul>

      {plan === null && (
        <div className={styles.popoverChips}>
          <StatusChip kind={lesson.recording.kind} status={lesson.recording.status} />
          {lesson.transcription && <StatusChip kind={lesson.transcription.kind} status={lesson.transcription.status} />}
        </div>
      )}
      {plan?.records && (
        <p className={styles.plan}>
          <Icon icon={Mic} size={16} className={styles.factIcon} />
          {p.records}
        </p>
      )}
      {blocked && (
        <div className={quiet ? styles.noticeQuiet : styles.notice}>
          <Icon icon={lesson.clash ? Split : MicOff} size={16} className={quiet ? styles.factIcon : styles.noticeIcon} />
          <div className={styles.noticeText}>
            <p>{p.blocked[blocked]}</p>
            {rivals.map((other) => (
              <p key={other.id} className={styles.noticeFix}>{`${other.courseName}, ${fmt.range(other.start, other.end)}`}</p>
            ))}
            {numbered.map((other) => (
              <p key={other.id} className={styles.noticeFix}>{`${other.courseName}, ${fmt.dayLong(other.start)}`}</p>
            ))}
          </div>
        </div>
      )}
      {lesson.clash && plan === null && lesson.recording.status === "MISSED" && <p className={styles.noticeQuiet}>{p.missedForClash}</p>}
      {(lesson.needsCourse || (lesson.notALesson && lesson.recordingId)) &&
        (lesson.live || !lesson.recordingId ? (
          <div className={styles.notice}>
            <Icon icon={Tag} size={16} className={styles.noticeIcon} />
            <p>{lesson.live ? p.courseAfter : p.courseGone}</p>
          </div>
        ) : (
          <AssignCourse key={lesson.id} lesson={lesson} same={same} rule={rule} courses={courses} waiting={waiting} onDone={onClose} />
        ))}
      {lesson.failed?.failure && (
        <div className={styles.notice}>
          <Icon icon={CircleAlert} size={16} className={styles.noticeIcon} />
          <p>{recordingWords(lang, lesson.failed.failure)}</p>
        </div>
      )}
      {lesson.localChanges && (
        <div className={styles.noticeQuiet}>
          <Icon icon={PencilLine} size={16} className={styles.factIcon} />
          <p>{p.edited}</p>
        </div>
      )}

      <PlacedError>{failed}</PlacedError>
      <div className={styles.popoverActions}>
        {lesson.clash && future && (
          <>
            {rivals.length > 0 && (
              <Button size="sm" variant="soft" icon={Mic} loading={busy} onClick={() => void change(onPrefer())}>
                {p.recordThis}
              </Button>
            )}
            <Button size="sm" variant="ghost" icon={CircleSlash} disabled={busy} onClick={() => void change(onToggleRecording(false))}>
              {p.skip}
            </Button>
          </>
        )}
        {lesson.needsCourse && !lesson.live && !lesson.recordingId && (
          <a className={styles.popoverLink} href={routeToHash({ name: "settings", section: "calendars" })} onClick={onClose}>
            {p.openCalendars}
          </a>
        )}
        {lesson.localChanges && (
          <Button size="sm" variant="soft" icon={History} loading={busy} onClick={() => void change(onRestore())}>
            {p.restore}
          </Button>
        )}
        {future && (
          <Button size="sm" variant="outline" icon={PencilLine} disabled={busy} onClick={onEdit}>
            {p.editTime}
          </Button>
        )}
        {canToggle && (
          <Button size="sm" variant="ghost" icon={lesson.recordingEnabled ? CircleSlash : Mic} disabled={busy} onClick={() => void change(onToggleRecording(!lesson.recordingEnabled))}>
            {lesson.recordingEnabled ? p.skip : lesson.notALesson ? p.recordOnce : p.record}
          </Button>
        )}
        {removal && (
          <Button size="sm" variant="ghost" icon={Trash2} disabled={busy} onClick={removal.onSelect}>
            {removal.label}
          </Button>
        )}
        {lesson.pageId && (!future || blocked === "sameNumber") && (
          <a className={styles.popoverLink} href={routeToHash({ name: "lesson", id: lesson.pageId })} onClick={onClose}>
            {future ? p.changeNumber : p.openLesson}
          </a>
        )}
      </div>
    </div>
  );
}
