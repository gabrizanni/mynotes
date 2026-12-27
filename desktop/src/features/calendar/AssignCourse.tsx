import { useState } from "react";

import { Button, Toggle } from "../../components";
import { useI18n } from "../../i18n";
import { useActions, useAppState } from "../../state";
import { CourseChoice } from "../courses/CourseChoice";
import { askNewCourse, type Waiting } from "../onboarding/newCourse";
import { PlacedError } from "../PlacedError";
import { usePlacedError } from "../usePlacedError";
import { useWhy } from "../useWhy";
import type { NameRule } from "../../state/slices/capture";
import type { CalendarLesson } from "./model";
import styles from "./Calendar.module.css";

export interface AssignCourseProps {
  lesson: CalendarLesson;
  /** The lessons with this name and no course, this one included. */
  same: readonly CalendarLesson[];
  /** What tells its calendar to give the course to the next ones too; null when it cannot. */
  rule: NameRule | null;
  courses: ReadonlyArray<{ code: string; name: string }>;
  /** What was chosen before leaving to add a course. */
  waiting: Extract<Waiting, { kind: "lesson" }> | null;
  onDone: () => void;
}

/** The course of a lesson the calendar did not say, or of all those with its name. */
export function AssignCourse({ lesson, same, rule, courses, waiting, onDone }: AssignCourseProps) {
  const { t } = useI18n();
  const a = t.calendar.assign;
  const actions = useActions();
  const why = useWhy();
  const route = useAppState((state) => state.ui.route);
  const [code, setCode] = useState(waiting?.course ?? "");
  const [all, setAll] = useState(waiting?.all ?? true);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, place] = usePlacedError();
  // One alone, with no rule for the next ones: there is nothing else to give the course to.
  const canAll = same.length > 1 || rule !== null;

  const save = async () => {
    place(null);
    const course = courses.find((candidate) => candidate.code === code);
    if (!course) return setMissing(true);
    setBusy(true);
    const chosen = canAll && all ? same : [lesson];
    const rows = chosen.flatMap(({ recordingId, takesRules }) => (recordingId ? [{ recordingId, takesRules }] : []));
    const result = await actions.capture.assignCourse(rows, course.code, all ? rule : null);
    setBusy(false);
    if (!result.ok) return place(why(result, a.failed));
    if (result.value === "later") return place(a.later);
    actions.ui.toast({ message: a.done(rows.length, course.name), tone: "success" });
    onDone();
  };

  // A new course is most often called as the lesson is.
  const addCourse = () => {
    const back = route.name === "calendar" ? { ...route, event: lesson.eventId } : route;
    askNewCourse(actions.ui, back, { name: lesson.title, waiting: { kind: "lesson", all, course: code || null } });
  };

  return (
    <form
      className={styles.assign}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p>{lesson.notALesson ? a.isLesson : a.why}</p>
      <CourseChoice value={code} courses={courses} missing={missing} disabled={busy} onChange={setCode} onNew={addCourse} />
      {canAll && courses.length > 0 && <Toggle label={a.all(same.length)} description={rule ? a.allLater : undefined} checked={all} disabled={busy} onChange={setAll} />}
      <PlacedError>{failed}</PlacedError>
      {courses.length > 0 && (
        <Button type="submit" size="sm" variant="soft" loading={busy}>
          {a.submit}
        </Button>
      )}
    </form>
  );
}
