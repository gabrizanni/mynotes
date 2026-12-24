import { BookOpen, FileText, FolderOpen, Mic, Paperclip, type LucideIcon } from "lucide-react";
import { useState } from "react";

import { Banner, Button, Card, ChoiceList, Icon, List, ListRow } from "../../components";
import { useI18n } from "../../i18n";
import { refusalOf, type CourseLink } from "../../rpc";
import { selectionParams, type SelectionRole } from "../../rpc/courses";
import { canRestoreWord } from "../../rpc/lessons";
import { useActions, useAppState, useRpc } from "../../state";
import { useWhy } from "../useWhy";
import { pickFolder, revealPath } from "../lesson/platform";
import { PathDropZone } from "../library/PathDropZone";
import { linkedWord, linkedWordWords } from "./linkedWord";
import { RestoreWord } from "./RestoreWord";
import { fileName, lessonAttachments, linkedFolders, linkPreview, type LinkedFolder, type LinkPreview, PREVIEW_FOLDER } from "./model";
import styles from "./Courses.module.css";

const roleIcons: Record<LinkedFolder["role"], LucideIcon> = { materials: FolderOpen, personal_notes: BookOpen, recordings: Mic };

/** Files tab: linked folders (Change / Show), re-link with a preview first, lesson attachments. */
export function FilesTab({ code, record }: { code: string; record: Record<string, unknown> | null }) {
  const { t, lang } = useI18n();
  const f = t.courses.files;
  const actions = useActions();
  const canRestore = useAppState((state) => canRestoreWord(state.library.library, code));
  const why = useWhy();
  const rpc = useRpc();
  const folders = linkedFolders(record);
  const attachments = lessonAttachments(record);
  const [preview, setPreview] = useState<{ path: string; result: LinkPreview } | null>(null);
  const [choices, setChoices] = useState<Partial<Record<SelectionRole, string>>>({});
  const [busy, setBusy] = useState(false);
  /** The folder was linked without the course Word in it. */
  const [absent, setAbsent] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);

  /** Shows what the engine found and its questions, each with an answer already picked. */
  const ask = (path: string, data: CourseLink, chosen: Partial<Record<SelectionRole, string>>) => {
    const result = linkPreview(data);
    setPreview({ path, result });
    // Which copy of the course Word is the right one, only the student knows.
    setChoices({ ...Object.fromEntries(result.choices.map((choice) => [choice.role, choice.role === "handout_file" ? "" : (choice.options[0] ?? "")])), ...chosen });
  };

  const inspect = async (path: string) => {
    setBusy(true);
    setAbsent(null);
    try {
      const { data } = await rpc.call("course.link", { code, path, dryRun: true });
      ask(path, data, {});
    } catch (error) {
      actions.ui.toast({ message: why(error, f.previewError), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  const choose = async () => {
    const path = rpc.transport === "mock" ? PREVIEW_FOLDER : await pickFolder(f.chooseFolder);
    if (path) await inspect(path);
  };

  const connect = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const { data } = await rpc.call("course.link", { code, path: preview.path, ...selectionParams(choices) });
      await Promise.all([actions.config.refresh(), actions.library.refresh()]);
      setPreview(null);
      const word = linkedWord(data);
      if (word?.status === "MISSING") setAbsent(linkedWordWords(t, lang, word));
      actions.ui.toast({ message: word?.status === "RELINKED" ? `${f.connected} ${linkedWordWords(t, lang, word)}` : f.connected, tone: "success" });
    } catch (error) {
      const refusal = refusalOf(error);
      const more = refusal?.status === "NEEDS_SELECTION" ? (refusal as CourseLink) : null;
      // One answer can open another question (the notebooks of the folder just chosen).
      if (more && linkPreview(more).choices.some((choice) => !choices[choice.role])) ask(preview.path, more, choices);
      else actions.ui.toast({ message: why(error, f.connectError), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  // The engine will not link this folder and has nothing to ask: too many files, or some it can't read.
  const stuck = preview?.result.status === "needsSelection" && preview.result.choices.length === 0;

  const unanswered = preview?.result.choices.some((choice) => !choices[choice.role]) === true;

  const reveal = async (path: string) => {
    try {
      const result = await revealPath(path);
      if (result === "preview") actions.ui.toast({ message: t.lesson.outcome.opening(fileName(path) ?? path), tone: "neutral" });
    } catch {
      actions.ui.toast({ message: t.lesson.outcome.openError, tone: "danger" });
    }
  };

  return (
    <div className={styles.stack}>
      <p className={styles.bodyText}>{f.intro}</p>
      <Card as="section" padding="none" title={f.folders}>
        {folders.length === 0 ? (
          <p className={styles.cardPad}>{f.noFolders}</p>
        ) : (
          <List>
            {folders.map((folder) => (
              <li key={folder.role}>
                <ListRow
                  leading={<Icon icon={roleIcons[folder.role]} size={16} />}
                  title={f.roles[folder.role]}
                  description={<span className={styles.path}>{folder.path}</span>}
                  meta={
                    <span className={styles.rowActions}>
                      <Button variant="ghost" size="sm" aria-label={f.changeLabel(f.roles[folder.role])} onClick={() => void choose()}>
                        {f.change}
                      </Button>
                      <Button variant="ghost" size="sm" aria-label={f.revealLabel(f.roles[folder.role])} onClick={() => void reveal(folder.path)}>
                        {f.reveal}
                      </Button>
                    </span>
                  }
                />
              </li>
            ))}
          </List>
        )}
      </Card>

      {absent && (
        <Banner tone="warning" action={canRestore ? { label: t.courses.restoreWord.open, onSelect: () => setRestoring(true) } : undefined} onDismiss={() => setAbsent(null)}>
          {absent}
        </Banner>
      )}
      <RestoreWord
        code={code}
        open={restoring}
        onClose={() => {
          setRestoring(false);
          // The library says now whether the Word is back.
          if (!canRestore) setAbsent(null);
        }}
      />

      {preview ? (
        <Card as="section" title={f.previewTitle} description={preview.result.folder ?? preview.path} className={styles.previewPanel}>
          <ul role="list" className={styles.previewFacts}>
            <li>
              <Icon icon={FileText} size={16} className={styles.cardIcon} />
              <span>{f.previewCounts(preview.result.pdfs, preview.result.recordings)}</span>
            </li>
            {preview.result.notebook && (
              <li>
                <Icon icon={BookOpen} size={16} className={styles.cardIcon} />
                <span>{f.notebookFile(preview.result.notebook.name, preview.result.notebook.isNew)}</span>
              </li>
            )}
            {(preview.result.word || preview.result.handout) && (
              <li>
                <Icon icon={FileText} size={16} className={styles.cardIcon} />
                <span>{preview.result.word ? linkedWordWords(t, lang, preview.result.word) : f.handoutFile(preview.result.handout ?? "")}</span>
              </li>
            )}
          </ul>
          {preview.result.choices.map((choice) => (
            <ChoiceList
              key={choice.role}
              label={f.choose(f.roles[choice.role])}
              value={choices[choice.role] ?? ""}
              onChange={(value) => setChoices({ ...choices, [choice.role]: value })}
              choices={choice.options.map((option) => ({ value: option, label: fileName(option) ?? option, description: option }))}
            />
          ))}
          {stuck && <Banner tone="warning">{f.selectionImpossible}</Banner>}
          <div className={styles.formActions}>
            <Button variant="primary" loading={busy} disabled={stuck || unanswered} onClick={() => void connect()}>
              {f.connect}
            </Button>
            <Button variant="ghost" onClick={() => setPreview(null)}>
              {t.common.cancel}
            </Button>
          </div>
        </Card>
      ) : (
        <PathDropZone title={f.dropTitle} body={f.dropBody} buttonLabel={f.chooseFolder} onChoose={() => void choose()} onPaths={([path]) => path && void inspect(path)} />
      )}

      <Card as="section" padding="none" title={f.attachments} description={f.attachmentsBody}>
        {attachments.length === 0 ? (
          <p className={styles.cardPad}>{f.noAttachments}</p>
        ) : (
          <List>
            {attachments.map((item) => (
              <li key={`${item.lectureId}:${item.path}`}>
                <ListRow
                  leading={<Icon icon={Paperclip} size={16} />}
                  title={item.name}
                  description={item.lessonNumber !== null ? t.common.lesson(item.lessonNumber) : item.lectureId}
                  meta={
                    <Button variant="ghost" size="sm" aria-label={`${f.reveal} · ${item.name}`} onClick={() => void reveal(item.path)}>
                      {f.reveal}
                    </Button>
                  }
                />
              </li>
            ))}
          </List>
        )}
      </Card>
    </div>
  );
}
