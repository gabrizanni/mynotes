import { ArrowRight, CircleCheck } from "lucide-react";
import { useId } from "react";

import { Card, Icon, List, ListRow, StatusChip } from "../../components";
import { useI18n, type Lang, type Messages } from "../../i18n";
import { routeToHash } from "../../state";
import { noTranscriptWords, outcomeWords } from "../lesson/generate/texts";
import { recordingWords } from "../useRecoverAudio";
import type { NeedsItem } from "./model";
import { lessonLabel } from "./TodayHero";
import styles from "./Today.module.css";

/** `assistant`: the one that writes the notes, by name (UX-SPEC §5). */
export function reasonText(t: Messages, lang: Lang, { reason, outcome, failure, files }: Pick<NeedsItem, "reason" | "outcome" | "failure" | "files">, assistant: string): string {
  const n = t.today.needsYou;
  switch (reason) {
    case "transcriptionToCheck":
      return n.transcriptionToCheck;
    case "transcriptionWaiting":
      return n.transcriptionWaiting;
    case "notesApproval":
      return n.notesApproval;
    case "notesStopped":
      return outcome ? outcomeWords(t, lang, outcome, { assistant, lessons: "", count: 1 }).headline : t.lesson.outcome.lookCloser;
    case "notesConflict":
      return n.notesConflict;
    case "notesPartial":
      return n.notesPartial;
    case "notesWarnings":
      return n.notesWarnings;
    case "notesNeedsTranscript":
      return (outcome && noTranscriptWords(lang, outcome)) ?? n.notesNeedsTranscript;
    case "recordingMissed":
      return n.recordingMissed;
    case "recordingFailed":
      return failure ? recordingWords(lang, failure) : n.recordingFailed;
    case "timeClash":
      return n.timeClash;
    case "needsCourse":
      return n.needsCourse;
    case "filesWithoutCourse":
      return n.filesWithoutCourse(files ?? 1);
  }
}

/** `pending`: the hero asks for something, so an empty list is no news and stays away. */
export function NeedsYou({ items, total, assistant, pending }: { items: readonly NeedsItem[]; total: number; assistant: string; pending: boolean }) {
  const { t, lang } = useI18n();
  const titleId = useId();
  if (items.length === 0 && pending) return null;
  return (
    <section className={styles.section} aria-labelledby={titleId}>
      <div className={styles.sectionHead}>
        <div className={styles.sectionTitleGroup}>
          <h2 id={titleId} className={styles.sectionTitle}>
            {t.today.needsYou.title}
          </h2>
          {total > 0 && <span className={styles.count}>{t.today.needsYou.count(total)}</span>}
        </div>
        {total > items.length && (
          <a className={styles.seeAll} href={routeToHash({ name: "activity" })}>
            {t.common.seeAll}
            <Icon icon={ArrowRight} size={16} />
          </a>
        )}
      </div>
      {items.length === 0 ? (
        <p className={styles.calm}>
          <Icon icon={CircleCheck} size={20} className={styles.calmIcon} />
          {t.today.needsYou.empty}
        </p>
      ) : (
        <Card padding="none">
          <List>
            {items.map((item) => (
              <li key={item.id}>
                <ListRow
                  title={item.files && item.files > 1 ? t.today.needsYou.files(item.files) : lessonLabel(t, item.lesson)}
                  description={reasonText(t, lang, item, assistant)}
                  meta={<StatusChip kind={item.chip.kind} status={item.chip.status} />}
                  href={routeToHash(item.target)}
                />
              </li>
            ))}
          </List>
        </Card>
      )}
    </section>
  );
}
