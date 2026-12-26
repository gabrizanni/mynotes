import { Select } from "../../components";
import { useT, type Messages } from "../../i18n";
import type { LibraryLesson } from "../../rpc";
import { shallowEqual, useAppState } from "../../state";
import { courseNameOf, ownTitle, type LessonInput } from "./model";

/** "Statistics · Lesson 7 · Sampling": enough to tell it from every other. */
export function lessonName(t: Messages, row: LibraryLesson, names: Pick<LessonInput, "config" | "dashboard">): string {
  const courseName = courseNameOf(row.course ?? null, names);
  const number = row.number ?? null;
  const place = courseName && number !== null ? t.common.courseLesson(courseName, number) : courseName;
  return [place, ownTitle({ title: row.title, courseName, number })].filter(Boolean).join(" · ") || row.title;
}

export interface LessonSelectProps {
  label: string;
  /** A registry id; "" while nothing is chosen. */
  value: string;
  onChange: (registryId: string) => void;
  /** The lesson the file is in now. */
  except: string;
  /** The course to list first. */
  course: string | null;
  /** One more choice, that is no lesson. */
  other?: { value: string; label: string };
}

/** The lessons a file can go to: those of the same course first, then the others, by number. */
export function LessonSelect({ label, value, onChange, except, course, other }: LessonSelectProps) {
  const t = useT();
  const { lessons, config, dashboard } = useAppState((state) => ({ lessons: state.library.library?.lessons ?? null, config: state.config.config, dashboard: state.capture.dashboard }), shallowEqual);
  const names = { config, dashboard };
  const rank = (row: LibraryLesson) => (row.course === course ? "" : courseNameOf(row.course ?? null, names));
  const options = (lessons ?? [])
    .filter((row) => row.id !== except && !row.hidden && !row.cancelled && row.course)
    .sort((a, b) => rank(a).localeCompare(rank(b)) || (a.number ?? 1000) - (b.number ?? 1000))
    .map((row) => ({ value: row.id, label: lessonName(t, row, names) }));
  return <Select label={label} value={value} onChange={(event) => onChange(event.target.value)} options={[{ value: "", label: t.lesson.files.chooseLesson, disabled: true }, ...options, ...(other ? [other] : [])]} />;
}
