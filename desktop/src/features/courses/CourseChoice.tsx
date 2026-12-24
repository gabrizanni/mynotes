import { Plus } from "lucide-react";
import { useId } from "react";

import { Button, Select } from "../../components";
import { useT } from "../../i18n";
import styles from "./CourseChoice.module.css";

export interface CourseChoiceProps {
  /** The code of the course chosen; empty while there is none. */
  value: string;
  courses: ReadonlyArray<{ code: string; name: string }>;
  onChange: (code: string) => void;
  /** Leaves for the pages of a new course (onboarding/newCourse.ts), which come back here with it chosen. */
  onNew: () => void;
  /** The student went on without a course: say what is missing. */
  missing?: boolean;
  disabled?: boolean;
}

/**
 * One of the courses, or a new one. The new one is a button and not an entry of the list: with the
 * arrows a list chooses at every key, and would leave the page.
 */
export function CourseChoice({ value, courses, onChange, onNew, missing = false, disabled }: CourseChoiceProps) {
  const t = useT();
  const c = t.library.course;
  const id = useId();
  const chosen = courses.some((course) => course.code === value) ? value : "";
  return (
    <div className={styles.choice}>
      {courses.length > 0 && (
        <Select
          id={id}
          label={c.label}
          value={chosen}
          disabled={disabled}
          error={missing && !chosen ? c.required : undefined}
          options={[...(chosen ? [] : [{ value: "", label: c.placeholder }]), ...courses.map((course) => ({ value: course.code, label: course.name }))]}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      <Button size="sm" variant={courses.length > 0 ? "ghost" : "soft"} icon={Plus} disabled={disabled} onClick={onNew}>
        {t.courses.addCourse}
      </Button>
    </div>
  );
}
