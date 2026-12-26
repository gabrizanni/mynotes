import { BookOpen, FileText, FolderOpen, Mic, Paperclip, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Banner, Button, Card, ChoiceList, Icon, List, ListRow, Toggle } from "../../components";
import { useI18n } from "../../i18n";
import { refusalOf, type CourseLink } from "../../rpc";
import { selectionParams, type SelectionRole } from "../../rpc/courses";
import { canRestoreWord, courseWord } from "../../rpc/lessons";
import { isTauriRuntime } from "../../rpc/transports/tauri";
import { useActions, useRpc } from "../../state";
import { usePathDrop } from "../library/usePathDrop";
import { PlacedError } from "../PlacedError";
import { usePlacedError } from "../usePlacedError";
import { useWhy } from "../useWhy";
import { pickFiles, pickFolder, revealPath } from "../lesson/platform";
import { linkedWord, linkedWordWords, unreadWords } from "./linkedWord";
import { RestoreWord } from "./RestoreWord";
import { courseFiles, FILE_ROWS, fileName, lessonAttachments, linkPreview, PREVIEW_FILES, type CoursesInput, type FileRow, type LinkPreview } from "./model";
import styles from "./Courses.module.css";

const icons: Record<FileRow, LucideIcon> = { materials: FolderOpen, recordings: Mic, notes_file: BookOpen, handout_file: FileText };

type Choices = Partial<Record<SelectionRole, string>>;

/** What was just chosen, and what the engine says it would do. Nothing is saved yet. */
interface Proposal {
  row: FileRow;
  /** The course folder: `course.link` always starts from it. */
  folder: string;
  result: LinkPreview;
}

/** Files tab: where each thing of the course is. Each row changes its own, after showing what would happen. */
export function FilesTab({ code, name, record, input }: { code: string; name: string; record: Record<string, unknown> | null; input: CoursesInput }) {
  const { t, lang } = useI18n();
  const f = t.courses.files;
  const actions = useActions();
  const why = useWhy();
  const rpc = useRpc();
  const canRestore = canRestoreWord(input.library, code);
  const word = courseWord(code, input);
  const files = courseFiles(record, word);
  const attachments = lessonAttachments(record);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [choices, setChoices] = useState<Choices>({});
  /** What the student said of the folder of the recordings; null: nothing. */
  const [whole, setWhole] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<FileRow | "save" | null>(null);
  const [failed, place] = usePlacedError();
  /** The folder was linked without the course Word in it. */
  const [absent, setAbsent] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const wordOpen = input.config?.courseWordOpen?.[code] === true ? fileName(files.handout_file) : null;
  // Whether the Word is open is only known when it is asked: now, and when the student comes back from closing it.
  useEffect(() => {
    const look = () => void actions.config.refresh();
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [actions]);
  const panel = useRef<HTMLDivElement>(null);
  const shown = proposal !== null;
  // The keyboard and the eye go to what has to be checked, below the rows.
  useEffect(() => {
    if (!shown) return;
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView?.({ block: "nearest" });
  }, [shown]);

  /** Shows what the engine found and its questions, each with an answer already picked. */
  const ask = (row: FileRow, folder: string, data: CourseLink, chosen: Choices) => {
    const result = linkPreview(data);
    setProposal({ row, folder, result });
    // Which copy of the course Word is the right one, only the student knows.
    setChoices({ ...Object.fromEntries(result.choices.map((choice) => [choice.role, choice.role === "handout_file" ? "" : (choice.options[0] ?? "")])), ...chosen });
  };

  const pick = async (row: FileRow): Promise<string | null> => {
    if (rpc.transport === "mock") return PREVIEW_FILES[row];
    const title = f.pickLabel[row];
    if (row === "materials" || row === "recordings") return pickFolder(title);
    return (await pickFiles({ title, multiple: false, extensions: row === "handout_file" ? ["docx"] : ["docx", "txt", "md"] }))[0] ?? null;
  };

  const change = async (row: FileRow, dropped?: string) => {
    if (busy !== null) return;
    setBusy(row);
    place(null);
    try {
      const path =
        dropped ??
        (await pick(row).catch(() => {
          throw new Error("no dialog");
        }));
      const folder = row === "materials" ? path : files.materials;
      if (!path || !folder) return;
      setAbsent(null);
      setProposal(null);
      setWhole(null);
      const chosen: Choices = row === "materials" ? {} : { [row]: path };
      const { data } = await rpc.call("course.link", { code, path: folder, dryRun: true, ...selectionParams(chosen) });
      ask(row, folder, data, chosen);
    } catch (error) {
      place(why(error, row === "materials" || row === "recordings" ? f.previewError : f.fileError));
    } finally {
      setBusy(null);
    }
  };

  const declare = async (value: boolean) => {
    if (!proposal || busy !== null) return;
    setBusy("recordings");
    place(null);
    try {
      const { data } = await rpc.call("course.link", { code, path: proposal.folder, dryRun: true, recordingsOf: value ? "course" : "names", ...selectionParams(choices) });
      setWhole(value);
      setProposal({ ...proposal, result: linkPreview(data) });
    } catch (error) {
      place(why(error, f.previewError));
    } finally {
      setBusy(null);
    }
  };

  // A folder dropped anywhere on the tab is the course folder, unless a dialog is on top.
  const inApp = isTauriRuntime();
  const dragging = usePathDrop(([path]) => {
    if (path && !document.querySelector("dialog[open]")) void change("materials", path);
  }, inApp);

  const save = async () => {
    if (!proposal) return;
    const { row, folder, result } = proposal;
    setBusy("save");
    place(null);
    try {
      const { data } = await rpc.call("course.link", { code, path: folder, ...(whole === null ? {} : { recordingsOf: whole ? ("course" as const) : ("names" as const) }), ...selectionParams(choices) });
      await Promise.all([actions.config.refresh(), actions.library.refresh()]);
      setProposal(null);
      const said = linkedWord(data);
      if (said?.status === "MISSING") setAbsent(linkedWordWords(t, lang, said));
      const toAssign = row === "recordings" && (result.heard?.unknown ?? 0) > 0;
      actions.ui.toast({
        message: said?.status === "RELINKED" ? `${f.saved[row]} ${linkedWordWords(t, lang, said)}` : f.saved[row],
        tone: "success",
        ...(toAssign ? { action: { label: f.openLibrary, run: () => actions.ui.navigate({ name: "library", course: null, q: "", unassigned: true }) } } : {}),
      });
    } catch (error) {
      const refusal = refusalOf(error);
      const more = refusal?.status === "NEEDS_SELECTION" ? (refusal as CourseLink) : null;
      // One answer can open another question (the notes of the folder just chosen).
      if (more && linkPreview(more).choices.some((choice) => !choices[choice.role])) ask(row, folder, more, choices);
      else place(why(error, f.connectError));
    } finally {
      setBusy(null);
    }
  };

  const reveal = async (row: FileRow | null, path: string) => {
    try {
      const result = await revealPath(path);
      if (result === "preview") actions.ui.toast({ message: t.lesson.outcome.opening(fileName(path) ?? path), tone: "neutral" });
    } catch {
      // Until the first notes, the course Word is only the place where it will be.
      const notYet = row === "handout_file" && input.library !== null && !input.library.lessons?.some((lesson) => lesson.course === code && lesson.in_course_word);
      actions.ui.toast({ message: notYet ? f.wordNotYet : t.lesson.outcome.openError, tone: notYet ? "neutral" : "danger" });
    }
  };

  // The engine will not link this folder and has nothing to ask: too many files, or some it can't read.
  const stuck = proposal?.result.status === "needsSelection" && proposal.result.choices.length === 0;
  const unanswered = proposal?.result.choices.some((choice) => !choices[choice.role]) === true;

  return (
    <div className={styles.stack}>
      <p className={styles.bodyText}>{f.intro}</p>
      <Card as="section" padding="none" title={f.folders} description={inApp ? f.dropHint : undefined} className={dragging ? styles.dropping : undefined}>
        <List>
          {FILE_ROWS.map((row) => {
            const path = files[row];
            // Everything starts from the course folder.
            const early = row !== "materials" && files.materials === null;
            return (
              <li key={row}>
                <ListRow
                  leading={<Icon icon={icons[row]} size={16} />}
                  title={f.roles[row]}
                  description={
                    <span className={styles.fileWhere}>
                      <span className={path ? styles.path : undefined}>{path ?? f.none[row]}</span>
                      <span>{early ? f.first : f.hints[row]}</span>
                    </span>
                  }
                  meta={
                    <span className={styles.rowActions}>
                      <Button variant={path ? "ghost" : "soft"} size="sm" disabled={early || busy !== null} loading={busy === row} aria-label={path ? f.changeLabel[row] : f.pickLabel[row]} onClick={() => void change(row)}>
                        {path ? f.change : f.pick}
                      </Button>
                      {path && (
                        <Button variant="ghost" size="sm" aria-label={f.revealLabel(f.roles[row])} onClick={() => void reveal(row, path)}>
                          {f.reveal}
                        </Button>
                      )}
                    </span>
                  }
                />
              </li>
            );
          })}
        </List>
      </Card>

      {!proposal && <PlacedError>{failed}</PlacedError>}
      {wordOpen && <Banner tone="warning">{f.wordOpen(wordOpen)}</Banner>}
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

      {proposal && (
        <div ref={panel} tabIndex={-1} className={styles.previewTarget}>
          <Card as="section" title={f.previewTitle} description={f.roles[proposal.row]} className={styles.previewPanel}>
            <ProposalFacts proposal={proposal} code={code} name={name} saved={files} named={choices} />
            {proposal.row === "recordings" && proposal.result.heard && proposal.result.heard.whole !== null && (
              <Toggle label={t.onboarding.files.whole(name)} description={t.onboarding.files.wholeHint} checked={proposal.result.heard.whole} disabled={busy !== null} onChange={(value) => void declare(value)} />
            )}
            {proposal.result.choices.map((choice) => (
              <ChoiceList
                key={choice.role}
                label={f.questions[choice.role]}
                value={choices[choice.role] ?? ""}
                onChange={(value) => setChoices({ ...choices, [choice.role]: value })}
                choices={choice.options.map((option) => ({ value: option, label: fileName(option) ?? option, description: option }))}
              />
            ))}
            {stuck && <Banner tone="warning">{f.selectionImpossible}</Banner>}
            <PlacedError>{failed}</PlacedError>
            <div className={styles.formActions}>
              <Button variant="primary" loading={busy === "save"} disabled={stuck || unanswered} onClick={() => void save()}>
                {f.save[proposal.row]}
              </Button>
              <Button variant="ghost" disabled={busy === "save"} onClick={() => setProposal(null)}>
                {t.common.cancel}
              </Button>
            </div>
          </Card>
        </div>
      )}

      {attachments.length > 0 && (
        <Card as="section" padding="none" title={f.attachments} description={f.attachmentsBody}>
          <List>
            {attachments.map((item) => (
              <li key={`${item.lectureId}:${item.path}`}>
                <ListRow
                  leading={<Icon icon={Paperclip} size={16} />}
                  title={item.name}
                  description={item.lessonNumber !== null ? t.common.lesson(item.lessonNumber) : item.lectureId}
                  meta={
                    <Button variant="ghost" size="sm" aria-label={f.revealLabel(item.name)} onClick={() => void reveal(null, item.path)}>
                      {f.reveal}
                    </Button>
                  }
                />
              </li>
            ))}
          </List>
        </Card>
      )}
    </div>
  );
}

/** What changes, and only that: the thing just chosen, and whatever the engine would move with it. */
function ProposalFacts({ proposal: { row, result }, code, name, saved, named }: { proposal: Proposal; code: string; name: string; saved: Record<FileRow, string | null>; named: Choices }) {
  const { t, lang } = useI18n();
  const f = t.courses.files;
  const { heard, notebook, word } = result;
  const facts: Array<{ icon: LucideIcon; text: string; more?: string | undefined }> = [];
  const folder = result.recordingsFolder;

  if (row === "materials") facts.push({ icon: FolderOpen, text: result.folder ?? "", more: f.previewCounts(result.pdfs, result.recordings) });
  if (folder && (row === "recordings" || folder !== saved.recordings)) {
    const mine = heard?.byCourse[code] ?? 0;
    const others = Object.values(heard?.byCourse ?? {}).reduce((sum, count) => sum + count, 0) - mine;
    const unread = unreadWords(t, heard?.unsupported);
    facts.push({
      icon: Mic,
      text: f.recordingsIn(folder),
      more: heard ? [!(unread && heard.total === 0) && f.heard(heard.total, mine, others, heard.unknown), heard.unknown > 0 && f.heardUnknown(name), unread].filter(Boolean).join(" ") : undefined,
    });
  }
  if (notebook && (row === "notes_file" || notebook.path !== saved.notes_file)) {
    facts.push({ icon: BookOpen, text: f.notebookFile(notebook.name, notebook.isNew && notebook.path !== named.notes_file && notebook.path !== saved.notes_file) });
  } else if (!notebook && row === "handout_file" && saved.notes_file) {
    facts.push({ icon: BookOpen, text: f.noNotebookLeft(fileName(saved.notes_file) ?? saved.notes_file) });
  }
  const aboutWord = row === "materials" || row === "handout_file";
  const steady = word?.status === "IN_USE" || word?.status === "NOT_YET";
  if (word && (aboutWord || !steady)) facts.push({ icon: FileText, text: linkedWordWords(t, lang, word) });
  else if (!word && aboutWord && result.handout) facts.push({ icon: FileText, text: f.handoutFile(result.handout) });

  return (
    <>
      <ul role="list" className={styles.previewFacts}>
        {facts.map((fact) => (
          <li key={fact.text}>
            <Icon icon={fact.icon} size={16} className={styles.cardIcon} />
            <span className={styles.fileWhere}>
              <span className={styles.path}>{fact.text}</span>
              {fact.more && <span className={styles.mutedText}>{fact.more}</span>}
            </span>
          </li>
        ))}
      </ul>
      {result.previousWord && <Banner tone="warning">{f.previousWord(result.previousWord)}</Banner>}
      {row !== "materials" && <p className={styles.mutedText}>{f.othersStay}</p>}
    </>
  );
}
