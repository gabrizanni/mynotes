import { BookOpen, FileText, FolderOpen, History, Lightbulb, RotateCcw, Undo2 } from "lucide-react";
import { useMemo, useState } from "react";

import { Banner, Button, Card, Dialog, EmptyState, Icon, IconButton, List, ListRow, Sheet } from "../../components";
import { useI18n } from "../../i18n";
import { useActions } from "../../state";
import { useWhy } from "../useWhy";
import { useOpenFile } from "../lesson/useOpenFile";
import { courseLessons, fileName, handoutOf, historyEntries, notebookOf, notesSummary, wordRefusal, type HistoryEntry } from "./model";
import { PublicationMode } from "./PublicationMode";
import { RestoreWordButton } from "./RestoreWord";
import { UndoUpdate } from "./UndoUpdate";
import type { useCoursesInput } from "./useCourses";
import styles from "./Courses.module.css";

export interface NotesTabProps {
  code: string;
  name: string;
  record: Record<string, unknown> | null;
  courses: ReturnType<typeof useCoursesInput>;
}

/** Notes tab: the course notes card (Word, folder, History, Undo) and the notebook card. */
export function NotesTab({ code, name, record, courses }: NotesTabProps) {
  const { t, format } = useI18n();
  const n = t.courses.notes;
  const actions = useActions();
  const why = useWhy();
  const { input } = courses;
  const summary = useMemo(() => notesSummary(code, input), [code, input]);
  const entries = useMemo(() => historyEntries(input.backups.filter((backup) => backup.course === code)), [input.backups, code]);
  const { word } = summary;
  const notebook = notebookOf(record);
  const waiting = useMemo(() => courseLessons(code, input).filter((row) => row.chips.notes.status === "AWAITING_APPROVAL").length, [code, input]);
  // The student chose another Word: the lessons written so far are still in the one above.
  const linked = handoutOf(record);
  const nextIn = word.path && linked && linked !== word.path ? fileName(linked) : null;
  const { openFile, openWord } = useOpenFile();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [undoOpen, setUndoOpen] = useState(false);
  const [restoring, setRestoring] = useState<HistoryEntry | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const restore = async () => {
    if (!restoring) return;
    setBusy(true);
    const result = await actions.jobs.restoreWord(code, restoring.id);
    // The new list of copies, and what the Word has now.
    courses.reloadHistory();
    await actions.library.refresh();
    setBusy(false);
    if (result.ok) {
      actions.ui.toast({ message: n.restored, tone: "neutral" });
      setRestoring(null);
      return;
    }
    actions.ui.toast({ message: why(result, wordRefusal(result.cause) === "copyGone" ? n.refused.copyGone : n.restoreError), tone: "danger" });
  };

  const read = async (entry: HistoryEntry) => {
    setReading(entry.id);
    const result = await actions.jobs.copyWord(entry.id);
    setReading(null);
    if (result.ok && result.value.output) await openFile(result.value.output);
    else actions.ui.toast({ message: result.ok ? n.readError : why(result, wordRefusal(result.cause) === "copyGone" ? n.refused.copyGone : n.readError), tone: "danger" });
  };

  const when = (date: Date | null) => (date ? `${format.dayShort(date)} · ${format.time(date)}` : "—");
  const entryTitle = (entry: HistoryEntry) =>
    entry.kind === "publication" && entry.lessonNumber !== null
      ? n.entryPublication(t.common.lesson(entry.lessonNumber))
      : entry.kind === "undo"
        ? n.entryUndo
        : entry.kind === "restore"
          ? n.entryRestore
          : n.entryOther;

  const updated =
    summary.updatedAt && summary.lessonNumber !== null
      ? n.updated(format.relative(summary.updatedAt, input.now), t.common.lesson(summary.lessonNumber))
      : summary.lessons.length === 0
        ? n.never
        : null;

  return (
    <div className={styles.notesGrid}>
      <Card
        as="section"
        title={n.courseNotes}
        description={fileName(word.path) ?? (word.missing ? (word.restorable ? n.wordRestorable : n.wordMissing) : n.noFile)}
        className={styles.notesCard}
        actions={<Icon icon={FileText} size={24} className={styles.fileGlyph} />}
      >
        <dl className={styles.notesFacts}>
          {updated && (
            <div>
              <dt className="visually-hidden">{n.courseNotes}</dt>
              <dd>{updated}</dd>
            </div>
          )}
          {summary.lessons.length > 0 && (
            <div>
              <dt className="visually-hidden">{t.courses.tabs.lessons}</dt>
              <dd className={styles.mutedText}>{n.holds(summary.lessons.length)}</dd>
            </div>
          )}
          {nextIn && (
            <div>
              <dt className="visually-hidden">{t.courses.files.roles.handout_file}</dt>
              <dd className={styles.mutedText}>{n.nextIn(nextIn)}</dd>
            </div>
          )}
        </dl>
        {waiting > 0 && (
          <Banner tone="info" action={{ label: n.openToday, onSelect: () => actions.ui.navigate({ name: "today" }) }}>
            {n.waiting(waiting)}
          </Banner>
        )}
        <PublicationMode code={code} />
        <div className={styles.cardActions}>
          <RestoreWordButton code={code} show={word.restorable} variant="primary" />
          <Button variant={word.restorable ? "ghost" : "primary"} icon={FileText} disabled={!word.path} onClick={() => openWord(word)}>
            {t.courses.openInWord}
          </Button>
          <Button variant="ghost" icon={FolderOpen} disabled={!word.path} onClick={() => openWord(word, true)}>
            {t.courses.showInFolder}
          </Button>
          <Button variant="ghost" icon={History} onClick={() => setHistoryOpen(true)}>
            {t.courses.history}
          </Button>
          {summary.canUndo && (
            <Button variant="ghost" icon={Undo2} onClick={() => setUndoOpen(true)}>
              {t.courses.undoLast}
            </Button>
          )}
        </div>
      </Card>

      <Card as="section" title={n.notebook} description={fileName(notebook) ?? n.noNotebook} className={styles.notesCard} actions={<Icon icon={BookOpen} size={24} className={styles.fileGlyph} />}>
        <p className={styles.bodyText}>{n.notebookBody}</p>
        <div className={styles.cardActions}>
          <Button variant="soft" icon={BookOpen} onClick={() => (notebook ? void openFile(notebook) : actions.ui.navigate({ name: "course", code, tab: "files" }))}>
            {notebook ? n.openNotebook : n.chooseNotebook}
          </Button>
        </div>
        <aside className={styles.tip} aria-label={n.tipTitle}>
          <Icon icon={Lightbulb} size={20} className={styles.tipIcon} />
          <div className={styles.tipText}>
            <p className={styles.tipTitle}>{n.tipTitle}</p>
            <p>{n.tip}</p>
            <p className={styles.mutedText}>{n.tipHeadings}</p>
          </div>
        </aside>
      </Card>

      <Sheet open={historyOpen} onClose={() => setHistoryOpen(false)} title={n.historyTitle(name)}>
        <div className={styles.stack}>
          <p className={styles.mutedText}>{n.historyIntro}</p>
          {courses.historyStatus === "error" ? (
            <Banner tone="danger" action={{ label: t.common.retry, onSelect: courses.reloadHistory }}>
              {n.historyError}
            </Banner>
          ) : courses.historyStatus === "loading" ? (
            <p className={styles.mutedText}>{t.common.loading}</p>
          ) : entries.length === 0 ? (
            <EmptyState icon={History} title={n.historyEmpty} align="start" />
          ) : (
            <Card padding="none">
              <List>
                {entries.map((entry) => (
                  <li key={entry.id}>
                    <ListRow
                      title={entryTitle(entry)}
                      description={
                        <span className={styles.historyMeta}>
                          <span>{when(entry.createdAt)}</span>
                          {entry.lessonCount > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{n.entryLessons(entry.lessonCount)}</span>
                            </>
                          )}
                        </span>
                      }
                      meta={
                        <span className={styles.historyActions}>
                          <IconButton label={n.readLabel(when(entry.createdAt))} icon={FileText} size="sm" disabled={reading !== null} onClick={() => void read(entry)} />
                          <Button variant="ghost" size="sm" icon={RotateCcw} aria-label={n.restoreLabel(when(entry.createdAt))} onClick={() => setRestoring(entry)}>
                            {n.restore}
                          </Button>
                        </span>
                      }
                    />
                  </li>
                ))}
              </List>
            </Card>
          )}
        </div>
      </Sheet>

      <UndoUpdate open={undoOpen} onClose={() => setUndoOpen(false)} code={code} onHistory={() => setHistoryOpen(true)} />
      <Dialog
        open={restoring !== null}
        onClose={() => setRestoring(null)}
        role="alertdialog"
        dismissible={!busy}
        title={n.restoreTitle}
        description={restoring ? `${entryTitle(restoring)} · ${when(restoring.createdAt)}. ${n.restoreBody}` : n.restoreBody}
        footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setRestoring(null)}>
              {t.common.cancel}
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void restore()}>
              {n.restoreConfirm}
            </Button>
          </>
        }
      />
    </div>
  );
}
