import { useId } from "react";

import { Select, TextField } from "../../components";
import { useT } from "../../i18n";
import { courseNamed } from "../../rpc/courses";
import { useActions, useAppState, useRpc } from "../../state";
import styles from "./CourseChoice.module.css";

interface NamedCourse {
  readonly code: string;
  readonly name: string;
}

/** `code`: a course there is, `NEW` for one to add with `name`, empty while nothing is chosen. */
export interface CoursePick {
  readonly code: string;
  readonly name: string;
}

const NEW = "+";
export const NO_COURSE: CoursePick = { code: "", name: "" };
export const existingCourse = (code: string): CoursePick => ({ code, name: "" });
export const newCourse = (name: string): CoursePick => ({ code: NEW, name });

/** The course as it will be, for the texts and the proposals; null until it can be used. */
export function pickedCourse(pick: CoursePick, courses: readonly NamedCourse[]): NamedCourse | null {
  if (pick.code !== NEW) return courses.find((course) => course.code === pick.code) ?? null;
  const name = pick.name.trim();
  // The name of a course there is: that one, not a second.
  return name === "" ? null : (courseNamed({ courses }, name) ?? { code: "", name });
}

export interface CourseChoiceProps {
  value: CoursePick;
  courses: readonly NamedCourse[];
  onChange: (value: CoursePick) => void;
  /** The student went on without a course: say what is missing. */
  missing?: boolean;
  disabled?: boolean;
}

/** One of the courses, or a new one by its name: the rest of a course has its own page. */
export function CourseChoice({ value, courses, onChange, missing = false, disabled }: CourseChoiceProps) {
  const c = useT().library.course;
  const id = useId();
  const adding = value.code === NEW;
  return (
    <div className={styles.choice}>
      <Select
        id={id}
        label={c.label}
        value={value.code}
        disabled={disabled}
        error={missing && value.code === "" ? c.required : undefined}
        options={[...(value.code === "" ? [{ value: "", label: c.placeholder }] : []), ...courses.map((course) => ({ value: course.code, label: course.name })), { value: NEW, label: c.new }]}
        onChange={(event) => onChange({ code: event.target.value, name: value.name })}
      />
      {adding && (
        <TextField
          label={c.newName}
          hint={c.newHint}
          autoComplete="off"
          maxLength={120}
          value={value.name}
          disabled={disabled}
          error={missing && value.name.trim() === "" ? c.nameRequired : undefined}
          onChange={(event) => onChange({ code: NEW, name: event.target.value })}
        />
      )}
    </div>
  );
}

/** Answers with the code of the course picked, after adding it when it is new. Throws what the engine answers. */
export function useEnsureCourse(): (course: NamedCourse) => Promise<string> {
  const rpc = useRpc();
  const actions = useActions();
  const lang = useAppState((state) => state.ui.lang);
  return async ({ code, name }) => {
    if (code) return code;
    // Not from the store: another window may have added it.
    const same = courseNamed((await rpc.call("config.get")).data, name);
    if (same) return same.code;
    // As AddCourseDialog, whose other questions have an answer that can change later.
    const { data } = await rpc.call("course.add", { name, notesLanguage: lang, settings: { languages: { lesson: lang, notes: lang }, ...(lang === "it" ? {} : { style: { recap_language: "same_as_notes" } }) } });
    const added = data.code ?? data.course?.code;
    if (!added) throw new Error("course.add answered without a code");
    await actions.config.refresh();
    return added;
  };
}
