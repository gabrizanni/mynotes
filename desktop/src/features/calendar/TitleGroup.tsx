import { useId, useState, type ReactNode } from "react";

import { Button } from "../../components";
import { useT } from "../../i18n";
import styles from "./CalendarTitles.module.css";

/** A personal calendar can have dozens of names: the most frequent come first, and lessons are among those. */
const SHOWN = 6;

export interface TitleGroupProps<Row extends { readonly title: string }> {
  heading: string;
  rows: readonly Row[];
  /** One that has to be in sight, however far down. */
  asked?: string | null;
  render: (row: Row) => ReactNode;
}

/** Names of a calendar under a heading, the first ones and then all. */
export function TitleGroup<Row extends { readonly title: string }>({ heading, rows, asked = null, render }: TitleGroupProps<Row>) {
  const t = useT();
  const id = useId();
  // The one that a course was just added for can be far down.
  const [all, setAll] = useState(() => rows.findIndex((row) => row.title === asked) >= SHOWN);
  const hidden = all ? 0 : Math.max(0, rows.length - SHOWN);
  return (
    <div>
      <p id={id} className={styles.heading}>
        {heading}
      </p>
      <ul role="list" aria-labelledby={id} className={styles.list}>
        {rows.slice(0, rows.length - hidden).map(render)}
      </ul>
      {hidden > 0 && (
        <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
          {t.calendar.titles.more(hidden)}
        </Button>
      )}
    </div>
  );
}
