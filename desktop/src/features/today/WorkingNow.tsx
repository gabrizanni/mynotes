import { ArrowRight } from "lucide-react";
import { useId } from "react";

import { Card, Icon, List } from "../../components";
import { useI18n } from "../../i18n";
import { routeToHash, useAppState } from "../../state";
import { activityLessonLabel, chainNote, notesRowLabel } from "../activity/label";
import { LiveRow } from "../live";
import type { WorkingNow as Work } from "./model";
import styles from "./Today.module.css";

/** What MyNotes is doing now, in the words of Activity: nothing at all when it does nothing. */
export function WorkingNow({ work, assistant }: { work: Work; assistant: string }) {
  const { t } = useI18n();
  const titleId = useId();
  const stages = useAppState((state) => state.jobs.stages);
  const { jobs, queue, waiting, paused, hold } = work;
  if (jobs.length + queue.length + waiting === 0) return null;

  const w = t.today.working;
  const held = (t.activity.holds as Readonly<Record<string, string>>)[hold ?? ""];
  const line = waiting === 0 ? null : paused ? w.paused(waiting) : (held ?? w.waiting(waiting));
  // How long an hour of class takes is worth saying once.
  const firstHeard = jobs.find((row) => row.stage === "TRANSCRIBING")?.jobId ?? queue[0]?.id;
  return (
    <section className={styles.section} aria-labelledby={titleId}>
      <div className={styles.sectionHead}>
        <h2 id={titleId} className={styles.sectionTitle}>
          {t.activity.inProgress}
        </h2>
        <a className={styles.seeAll} href={routeToHash({ name: "activity" })}>
          {w.open}
          <Icon icon={ArrowRight} size={16} />
        </a>
      </div>
      {jobs.length + queue.length > 0 && (
        <Card padding="none">
          <List>
            {jobs.map((row) => (
              <li key={row.jobId}>
                <LiveRow
                  title={notesRowLabel(t, row)}
                  lectureId={row.chain?.lectureId ?? row.lessons[0]?.lectureId ?? null}
                  chip={row.chip}
                  live={{ stage: row.stage, assistant, startedAt: stages[row.jobId]?.at(-1)?.startedAt ?? row.startedAt, showSteps: row.isLessonProcess, hint: row.jobId === firstHeard }}
                  note={chainNote(t, row.chain)}
                />
              </li>
            ))}
            {queue.map((row) => (
              <li key={row.id}>
                <LiveRow title={activityLessonLabel(t, row.lesson)} lectureId={row.lesson.lectureId} chip={row.chip} live={{ stage: "TRANSCRIBING", startedAt: row.startedAt, elapsedSeconds: row.elapsedSeconds, hint: row.id === firstHeard }} />
              </li>
            ))}
          </List>
        </Card>
      )}
      {line && <p className={styles.calm}>{line}</p>}
    </section>
  );
}
