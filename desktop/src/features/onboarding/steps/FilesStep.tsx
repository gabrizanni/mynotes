import { AudioLines, FileCheck, FileText, FolderOpen, LoaderCircle, NotebookPen } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Banner, Button, Card, ChoiceCards, Icon, List, ListRow, Toggle } from "../../../components";
import { useI18n } from "../../../i18n";
import { useRpc } from "../../../state";
import { linkedWord, linkedWordWords, type LinkedWord } from "../../courses/linkedWord";
import { useWhy } from "../../useWhy";
import { PathDropZone } from "../../library/PathDropZone";
import { useOnboarding } from "../controller";
import { selectionParams, type SelectionRole } from "../../../rpc/courses";
import { baseName, folderPreview, type FolderPreview } from "../model";
import styles from "../Onboarding.module.css";
import { pickFolder } from "../platform";
import { StepLayout } from "../StepLayout";

type PreviewState = { kind: "idle" } | { kind: "loading" } | { kind: "ready"; preview: FolderPreview; word: LinkedWord | null } | { kind: "error"; why: string };

/** 8 · Course folder: drop or choose → dry-run preview → one question if needed → Connect. */
export function FilesStep() {
  const { t, lang } = useI18n();
  const why = useWhy();
  const rpc = useRpc();
  const { record, update, complete, courseCode, courseName } = useOnboarding();
  const f = t.onboarding.files;
  const folder = record.folder;
  const [preview, setPreview] = useState<PreviewState>({ kind: "idle" });
  const [choices, setChoices] = useState<Partial<Record<SelectionRole, string>>>({});
  const [connecting, setConnecting] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  const run = useCallback(
    async (path: string, chosen: Partial<Record<SelectionRole, string>>) => {
      if (!courseCode) return;
      setPreview({ kind: "loading" });
      try {
        const { data } = await rpc.call("course.link", { code: courseCode, path, dryRun: true, ...selectionParams(chosen) });
        setPreview({ kind: "ready", preview: folderPreview(data), word: linkedWord(data) });
      } catch (error) {
        setPreview({ kind: "error", why: why(error, f.problem) });
      }
    },
    [rpc, courseCode, why, f.problem],
  );

  // A folder kept in the draft (resume, Back) gets its preview again.
  useEffect(() => {
    if (folder?.path) void run(folder.path, {});
  }, [folder?.path, run]);

  const setFolder = (path: string) => {
    setChoices({});
    setLinkError(null);
    update((current) => ({ ...current, folder: { path, reviewFirst: current.folder?.reviewFirst ?? false } }));
  };
  const choose = async () => {
    const path = await pickFolder(f.chooseTitle, courseName);
    if (path) setFolder(path);
  };

  const current = preview.kind === "ready" ? preview.preview : null;
  const word = preview.kind === "ready" ? preview.word : null;
  const question = current?.status === "selection" ? current.question : null;
  const connectable = current?.status === "ready";

  const connect = async () => {
    if (!folder || !courseCode) return;
    if (!connectable) {
      setLinkError(question ? (question.role === "handout_file" ? f.needsWord : f.needsChoice) : f.linkFailed);
      return;
    }
    setConnecting(true);
    try {
      await rpc.call("course.link", {
        code: courseCode,
        path: folder.path,
        publicationMode: folder.reviewFirst ? "review" : "automatic",
        ...selectionParams(choices),
      });
      complete("files");
    } catch (error) {
      setLinkError(why(error, f.linkFailed));
    } finally {
      setConnecting(false);
    }
  };

  return (
    <StepLayout
      title={t.onboarding.steps.files}
      lede={f.lede}
      primary={folder ? { label: f.connect, onSelect: () => void connect(), loading: connecting, disabled: preview.kind === "loading" } : null}
      secondary={[{ label: f.useDefault, onSelect: () => complete("files", (record) => ({ ...record, folder: null })) }]}
    >
      {!folder && <PathDropZone title={f.dropTitle} body={f.dropBody} buttonLabel={f.choose} icon={FolderOpen} onPaths={([path]) => path && setFolder(path)} onChoose={() => void choose()} />}

      {folder && (
        <div className={styles.folderRow}>
          <Icon icon={FolderOpen} size={20} />
          <span className={styles.folderPath} title={folder.path}>
            <span className="visually-hidden">{f.folder}: </span>
            {folder.path}
          </span>
          <Button variant="ghost" size="sm" onClick={() => void choose()}>
            {f.change}
          </Button>
        </div>
      )}

      {preview.kind === "loading" && (
        <p className={styles.liveLine} role="status">
          <Icon icon={LoaderCircle} size={20} className={styles.spin} />
          {f.previewing}
        </p>
      )}

      {preview.kind === "error" && (
        <Banner tone="danger" action={{ label: f.choose, onSelect: () => void choose() }}>
          {preview.why}
        </Banner>
      )}

      {question && folder && (
        <div className={styles.stack}>
          <ChoiceCards
            label={question.role === "handout_file" ? f.questionWord : f.question}
            columns={1}
            options={question.options.map((option) => ({ value: option, title: baseName(option), description: option }))}
            value={choices[question.role] ?? null}
            onChange={(value) => {
              const next = { ...choices, [question.role]: value };
              setChoices(next);
              setLinkError(null);
              void run(folder.path, next);
            }}
          />
          <p className={styles.note}>{question.role === "handout_file" ? f.questionWordHint : f.questionHint}</p>
        </div>
      )}

      {current && (
        <Card title={f.previewTitle} padding="md">
          <List>
            <li>
              <ListRow leading={<Icon icon={FileText} size={20} />} title={f.materials(current.materials)} />
            </li>
            <li>
              <ListRow leading={<Icon icon={AudioLines} size={20} />} title={f.recordings(current.recordings)} />
            </li>
            {current.notebook && (
              <li>
                <ListRow
                  leading={<Icon icon={NotebookPen} size={20} />}
                  title={current.notebook.name}
                  description={f.notebook}
                  meta={<span className={styles.tag}>{current.notebook.isNew ? f.notebookNew : f.notebookExisting}</span>}
                />
              </li>
            )}
            {current.courseNotes && question?.role !== "handout_file" && (
              <li>
                <ListRow leading={<Icon icon={FileCheck} size={20} />} title={current.courseNotes} description={word && word.status !== "NOT_YET" ? linkedWordWords(t, lang, word) : f.courseNotes} />
              </li>
            )}
          </List>
        </Card>
      )}

      {folder && (
        <Toggle
          label={f.reviewFirst}
          description={f.reviewFirstDescription}
          checked={folder.reviewFirst}
          onChange={(reviewFirst) => update((record) => ({ ...record, folder: record.folder ? { ...record.folder, reviewFirst } : null }))}
        />
      )}

      {linkError && <Banner tone="danger">{linkError}</Banner>}
    </StepLayout>
  );
}
