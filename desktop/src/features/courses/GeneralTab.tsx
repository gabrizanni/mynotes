import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { UnsavedChanges } from "../../app/UnsavedChanges";
import { Banner, Button, TagInput, TextField } from "../../components";
import { useI18n } from "../../i18n";
import { saveCourse } from "../../rpc/courses";
import { useActions, useAppState, useRpc } from "../../state";
import { PlacedError } from "../PlacedError";
import { usePlacedError } from "../usePlacedError";
import { useWhy } from "../useWhy";
import { generalDraft, generalEdit, rebaseGeneral, takeGeneral, type GeneralDraft, type GeneralField, type GeneralForm } from "./model";
import { PublicationMode } from "./PublicationMode";
import styles from "./Courses.module.css";

/** The code counts already, and the engine refuses it as a word of its own course. */
const withoutCode = (words: readonly string[], code: string) => words.filter((word) => word.toLowerCase() !== code.toLowerCase());

interface GeneralTabProps {
  code: string;
  record: Record<string, unknown> | null;
  /** Of `record`: the engine refuses the save if the course changed after it. */
  revision: string | undefined;
}

/** General tab: the name of the course, what else its calendar calls it, and when new notes go in the Word. */
export function GeneralTab({ code, record, revision }: GeneralTabProps) {
  const { t } = useI18n();
  if (!record) return <div className={styles.skeletonPanel} aria-busy="true" aria-label={t.common.loading} />;
  return (
    <div className={styles.stack}>
      <CourseGeneralForm code={code} record={record} revision={revision} />
      {/* Saved as soon as it is chosen, so it stays out of the form. */}
      <div className={styles.form}>
        <PublicationMode code={code} everyLesson />
      </div>
    </div>
  );
}

function CourseGeneralForm({ code, record, revision }: GeneralTabProps & { record: Record<string, unknown> }) {
  const { t } = useI18n();
  const g = t.courses.general;
  const p = t.courses.profile;
  const actions = useActions();
  const why = useWhy();
  const rpc = useRpc();
  const calendars = useAppState((state) => state.capture.dashboard?.sources.length);
  const saved = useMemo(() => generalDraft(record), [record]);
  const [form, setForm] = useState<GeneralForm>({ base: saved, draft: saved, clashes: [] });
  const [refused, setRefused] = useState(false);
  const [showError, setShowError] = useState(false);
  const [busy, setBusy] = useState(false);
  // The course can change while it is edited here. Not while it saves: what the engine adds (the old name) is taken after.
  const read = useRef(saved);
  useEffect(() => {
    if (busy || read.current === saved) return;
    read.current = saved;
    setForm((current) => rebaseGeneral(current, saved));
  }, [saved, busy]);

  const { base, draft, clashes } = form;
  const [failed, place] = usePlacedError();
  const unnamed = draft.name.trim() === "";
  const dirty = Object.keys(generalEdit(base, draft)).length > 0;
  const set = <K extends keyof GeneralDraft>(key: K, value: GeneralDraft[K]) => setForm((current) => ({ ...current, draft: { ...current.draft, [key]: value } }));
  const labels: Record<GeneralField, string> = { name: g.name, aliases: g.aliases };

  const save = async (): Promise<boolean> => {
    if (unnamed) {
      setShowError(true);
      return false;
    }
    setBusy(true);
    place(null);
    try {
      const result = await saveCourse(rpc, code, generalEdit(base, draft), revision);
      setRefused(result === "changed");
      // Anything typed while it was saving is still to save.
      if (result === "saved") setForm((current) => ({ ...current, base: draft, clashes: [] }));
      await actions.config.refresh();
      if (result !== "saved") return false;
      actions.ui.toast({ message: g.saved, tone: "success" });
      // The calendar is read again with the new words. Not waited for: the course is saved already.
      void actions.capture.syncCalendars().then((sync) => {
        if (!sync.ok && calendars !== 0) actions.ui.toast({ message: g.calendarError, tone: "warning" });
      });
      return true;
    } catch (error) {
      place(why(error, g.saveError));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void save();
  };

  const useOther = () => {
    setForm((current) => ({ ...current, draft: takeGeneral(current.draft, current.base, current.clashes), clashes: [] }));
    setRefused(false);
  };

  return (
    <form className={styles.form} onSubmit={submit} noValidate aria-label={`${t.courses.tabs.general} · ${code}`}>
      <UnsavedChanges dirty={dirty} onSave={save} />
      <TextField label={g.name} required hint={g.nameHint(code)} value={draft.name} error={showError && unnamed ? g.nameError : undefined} onChange={(event) => set("name", event.target.value)} />
      <TagInput label={g.aliases} hint={g.aliasesHint(code)} placeholder={g.aliasesPlaceholder} optional value={draft.aliases} onChange={(value) => set("aliases", withoutCode(value, code))} />
      {(refused || clashes.length > 0) && (
        <Banner tone="warning" action={clashes.length > 0 ? { label: p.useOther, onSelect: useOther } : undefined}>
          {[p.changedElsewhere, clashes.length > 0 ? p.clashes(clashes.map((field) => labels[field]).join(", ")) : null].filter(Boolean).join(" ")}
        </Banner>
      )}
      <PlacedError>{failed}</PlacedError>
      <div className={styles.formActions}>
        <Button type="submit" variant="primary" loading={busy} disabled={!dirty}>
          {g.save}
        </Button>
      </div>
    </form>
  );
}
