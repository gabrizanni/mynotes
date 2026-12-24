import { FolderOpen, LoaderCircle } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { Banner, Button, ChoiceList, Icon, Toggle } from "../../../components";
import { useT } from "../../../i18n";
import { unreadWords } from "../../courses/linkedWord";
import { PathDropZone } from "../../library/PathDropZone";
import { useWhy } from "../../useWhy";
import { useOnboarding } from "../controller";
import { baseName, folderOf, keepsNotes, newNotes, NOTE_EXTENSIONS, notesChoices, recordingOwners, recordingsOf, shortFolder, type FilesDraft } from "../files";
import styles from "../Onboarding.module.css";
import { pickDocument, pickFolder } from "../platform";
import { StepLayout } from "../StepLayout";
import { useCourseFiles } from "../useCourseFiles";
import { FileChoices } from "./FileChoices";

const KEEP = "keep";
const NONE = "none";

function FolderRow({ label, path, children }: { label: string; path: string; children: ReactNode }) {
  return (
    <div className={styles.folderRow}>
      <Icon icon={FolderOpen} size={20} />
      <span className={styles.folderPath} title={path}>
        <span className="visually-hidden">{label}: </span>
        {shortFolder(path)}
      </span>
      {children}
    </div>
  );
}

/** 8 · What MyNotes reads: slides, recordings, the student's own notes. Nothing is linked here. */
export function FilesStep() {
  const t = useT();
  const why = useWhy();
  const { complete, courseName } = useOnboarding();
  const { draft, set, context, check } = useCourseFiles("files");
  const f = t.onboarding.files;
  const { found, places, code } = context;
  const recordings = recordingsOf(draft, context);
  const [have, setHave] = useState(false);
  const [tried, setTried] = useState(false);
  const problems = useRef<HTMLDivElement>(null);

  /** Another folder: what was picked inside the one before goes with it. */
  const setFolder = (path: string) => {
    const gone = (value: string) => draft.path !== "" && (value === draft.path || value.startsWith(`${draft.path}/`) || value.startsWith(`${draft.path}\\`));
    const { recordings: heard, whole, notes, word, ...rest } = draft;
    setTried(false);
    set({
      ...rest,
      path,
      recordings: heard && !gone(heard) ? heard : undefined,
      whole: heard && !gone(heard) ? whole : undefined,
      notes: notes && !gone(notes) ? notes : undefined,
      word: word && !gone(word) ? word : undefined,
    });
  };
  const chooseFolder = async () => {
    const path = await pickFolder(f.chooseTitle, courseName);
    if (path) setFolder(path);
  };
  const chooseRecordings = async () => {
    const path = await pickFolder(f.recordingsChoose, "Recordings");
    if (path) set({ recordings: path, whole: undefined });
  };
  const chooseNotes = async () => {
    const path = await pickDocument(f.notesChooseTitle, NOTE_EXTENSIONS);
    if (path) set({ notes: path });
  };

  const inFolder = have || recordings !== "";
  const setSource = (source: "record" | "have") => {
    setHave(source === "have");
    set({ recordings: source === "record" ? "" : (found?.recordings[0]?.folder ?? places.shared), whole: undefined });
  };
  const counted = check.data?.recordings_found;
  // While another folder is being read, or when it cannot be, the count of the one before is not said of it.
  const owners = check.data && !check.error && recordings && (!check.loading || counted?.folder === recordings) ? recordingOwners(check.data, code) : null;
  const unread = owners && unreadWords(t, counted?.unsupported);
  const heard = found?.recordings ?? [];

  const keeps = keepsNotes(draft, context);
  const fresh = newNotes(draft, context);
  const notesValue = draft.notes || (keeps ? KEEP : NONE);
  const firstNotes = [
    ...(context.files.notes && !context.added ? [{ value: KEEP, label: baseName(context.files.notes), description: f.notesKept(shortFolder(folderOf(context.files.notes))) }] : []),
    { value: NONE, label: f.notesNone, description: draft.path ? f.notesNew(baseName(fresh)) : f.notesLater },
  ];

  const failure = check.error ? why(check.error, f.problem) : found?.stuck ? f.stuck : null;
  const missing = inFolder && !recordings ? f.needsRecordings : keeps && found?.notesMissing ? f.notesMissing(baseName(context.files.notes)) : null;
  const problem = failure ?? (tried ? missing : null);

  const onContinue = () => {
    setTried(true);
    if (failure || missing) {
      // The disk may be connected by now, or the folder open: the same choice is worth another look.
      if (failure) check.again();
      setTimeout(() => problems.current?.scrollIntoView?.({ block: "nearest" }));
      return;
    }
    const chosen: FilesDraft = { ...draft, recordings, ...(keeps ? {} : { notes: draft.notes ?? "" }) };
    complete("files", (record) => ({ ...record, folder: chosen }));
  };

  return (
    <StepLayout title={t.onboarding.steps.files} lede={f.lede} primary={{ label: t.common.continue, onSelect: onContinue, loading: check.loading }}>
      <section className={styles.part} aria-labelledby="files-materials">
        <h2 id="files-materials" className={styles.partTitle}>
          {f.materialsTitle}
        </h2>
        {draft.path ? (
          <>
            <FolderRow label={f.folder} path={draft.path}>
              {draft.path !== context.files.materials && (
                <Button variant="ghost" size="sm" onClick={() => setFolder("")}>
                  {f.remove}
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={() => void chooseFolder()}>
                {f.change}
              </Button>
            </FolderRow>
            <p className={styles.note} role="status">
              {check.loading && !found ? (
                <>
                  <Icon icon={LoaderCircle} size={16} className={styles.spin} />
                  {f.previewing}
                </>
              ) : (
                found && f.materials(found.materials)
              )}
            </p>
          </>
        ) : (
          <>
            <PathDropZone title={f.dropTitle} body={f.dropBody} buttonLabel={f.choose} icon={FolderOpen} onPaths={([path]) => path && setFolder(path)} onChoose={() => void chooseFolder()} />
            <p className={styles.note}>{f.noFolder}</p>
          </>
        )}
      </section>

      <section className={styles.part} aria-labelledby="files-recordings">
        <h2 id="files-recordings" className={styles.partTitle}>
          {f.recordingsTitle}
        </h2>
        <ChoiceList
          label={f.recordingsTitle}
          hideLabel
          choices={[
            { value: "record", label: f.record.title, description: f.record.body },
            { value: "have", label: f.have.title, description: f.have.body },
          ]}
          value={inFolder ? "have" : "record"}
          onChange={setSource}
        />
        {inFolder && (
          <>
            {heard.length > 1 && (
              <ChoiceList
                label={f.recordingsWhich}
                choices={heard.map(({ folder, count }) => ({ value: folder, label: shortFolder(folder), description: f.recordingsCount(count) }))}
                value={recordings}
                onChange={(folder) => set({ recordings: folder, whole: undefined })}
              />
            )}
            {recordings && !(heard.length > 1 && heard.some(({ folder }) => folder === recordings)) ? (
              <FolderRow label={f.recordingsTitle} path={recordings}>
                <Button variant="ghost" size="sm" onClick={() => void chooseRecordings()}>
                  {f.change}
                </Button>
              </FolderRow>
            ) : (
              <div>
                <Button variant="soft" size="sm" icon={FolderOpen} onClick={() => void chooseRecordings()}>
                  {recordings ? f.recordingsOther : f.recordingsChoose}
                </Button>
              </div>
            )}
            {recordings !== "" && recordings === places.shared && draft.recordings === undefined && <p className={styles.note}>{f.recordingsShared}</p>}
            {owners &&
              (owners.total === 0 ? (
                <p className={styles.note}>{unread ?? f.noRecordings}</p>
              ) : (
                <>
                  <ul className={styles.summary} role="list" aria-label={f.ownersLabel}>
                    {owners.mine > 0 && <li className={styles.summaryItem}>{f.mine(owners.mine, courseName)}</li>}
                    {owners.others > 0 && <li className={styles.summaryItem}>{f.others(owners.others)}</li>}
                    {owners.unknown > 0 && <li className={styles.summaryItem}>{f.unknown(owners.unknown)}</li>}
                  </ul>
                  {owners.whole !== null && <Toggle label={f.whole(courseName)} description={f.wholeHint} checked={draft.whole ?? owners.whole} onChange={(whole) => set({ whole })} />}
                  <p className={styles.note}>{f.ownersHint}</p>
                  {unread && <p className={styles.note}>{unread}</p>}
                </>
              ))}
          </>
        )}
      </section>

      <section className={styles.part} aria-labelledby="files-notes">
        <div className={styles.partHead}>
          <h2 id="files-notes" className={styles.partTitle}>
            {f.notesTitle}
          </h2>
          <p className={styles.note}>{f.notesHint}</p>
        </div>
        <FileChoices
          label={f.notesTitle}
          hideLabel
          first={firstNotes}
          files={notesChoices(draft, context).filter((path) => path !== context.files.notes || context.added)}
          folder={draft.path}
          value={notesValue}
          onChange={(value) => set({ notes: value === KEEP ? undefined : value === NONE ? "" : value })}
          other={{ label: f.notesOther, onSelect: () => void chooseNotes() }}
        />
      </section>

      <div ref={problems}>{problem && <Banner tone="danger">{problem}</Banner>}</div>
    </StepLayout>
  );
}
