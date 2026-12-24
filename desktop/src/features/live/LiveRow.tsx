import type { ReactNode } from "react";

import { ListRow, StatusChip } from "../../components";
import type { ChipKind } from "../../components/StatusChip";
import { routeToHash } from "../../state";
import { LiveJob, type LiveJobProps } from "./LiveJob";
import styles from "./Live.module.css";

export interface LiveRowProps {
  title: string;
  /** Its page opens from anywhere on the row; null when the recording has no lesson yet. */
  lectureId: string | null;
  chip: { kind: ChipKind; status: string };
  live: LiveJobProps;
  /** A line of its own under the bar, e.g. which lesson of several. */
  note?: ReactNode;
  /** Buttons at the end of the row. */
  children?: ReactNode;
}

/** A lesson being worked on. Only its name is the link: the seconds that pass would be read out with it. */
export function LiveRow({ title, lectureId, chip, live, note, children }: LiveRowProps) {
  return (
    <ListRow
      className={lectureId ? styles.linked : undefined}
      title={lectureId ? <a className={styles.rowLink} href={routeToHash({ name: "lesson", id: lectureId })}>{title}</a> : title}
      description={
        <>
          <LiveJob {...live} />
          {note && <span>{note}</span>}
        </>
      }
      meta={
        <>
          <StatusChip kind={chip.kind} status={chip.status} />
          {children && <span className={styles.rowActions}>{children}</span>}
        </>
      }
    />
  );
}
