import { FileText } from "lucide-react";
import { useId } from "react";

import { Button, Card, List, ListRow, StatusChip } from "../../components";
import { useI18n } from "../../i18n";
import { routeToHash } from "../../state";
import { RestoreWordButton } from "../courses/RestoreWord";
import { useOpenFile } from "../lesson/useOpenFile";
import type { TodayNotes } from "./model";
import { lessonLabel } from "./TodayHero";
import styles from "./Today.module.css";

/** Notes being written, then the newest ones in the course Word: where to see them at once. */
export function TodayNotesList({ items, now }: { items: readonly TodayNotes[]; now: Date }) {
  const { t, format } = useI18n();
  const n = t.today.notes;
  const { openWord } = useOpenFile();
  const titleId = useId();
  if (items.length === 0) return null;

  const describe = (item: TodayNotes): string => {
    if (item.running && item.after) return n.waiting(lessonLabel(t, item.after));
    if (item.running) return item.chip.kind === "transcription" ? n.transcribing : n.writing;
    return item.updatedAt && !item.word.missing ? n.added(format.relative(item.updatedAt, now)) : item.word.restorable ? t.courses.notes.wordRestorable : t.courses.notes.wordMissing;
  };
  return (
    <section className={styles.section} aria-labelledby={titleId}>
      <div className={styles.sectionHead}>
        <h2 id={titleId} className={styles.sectionTitle}>
          {n.title}
        </h2>
      </div>
      <Card padding="none">
        <List>
          {items.map((item) => (
            <li key={item.id} className={styles.notesRow}>
              <ListRow
                title={lessonLabel(t, item.lesson)}
                description={describe(item)}
                meta={<StatusChip kind={item.chip.kind} status={item.chip.status} />}
                href={routeToHash({ name: "lesson", id: item.id })}
              />
              {!item.running && item.word.path && (
                <Button variant="soft" size="sm" icon={FileText} onClick={() => openWord(item.word)}>
                  {t.courses.openInWord}
                </Button>
              )}
              <RestoreWordButton code={item.lesson.courseCode} show={!item.running && item.word.restorable} size="sm" />
            </li>
          ))}
        </List>
      </Card>
    </section>
  );
}
