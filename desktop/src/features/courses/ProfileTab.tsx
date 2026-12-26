import { useEffect, useMemo, useState, type FormEvent } from "react";

import { UnsavedChanges } from "../../app/UnsavedChanges";
import { Banner, Button, Select, TagInput, TextArea, TextField, Toggle } from "../../components";
import { useI18n } from "../../i18n";
import { saveCourse } from "../../rpc/courses";
import { useActions, useRpc } from "../../state";
import { PlacedError } from "../PlacedError";
import { usePlacedError } from "../usePlacedError";
import { useWhy } from "../useWhy";
import { applyProfile, COURSE_KINDS, NOTE_LANGUAGES, profileDraft, rebaseProfile, takeFields, validateProfile, type ProfileDraft, type ProfileField, type ProfileForm } from "./model";
import styles from "./Courses.module.css";

interface ProfileTabProps {
  code: string;
  record: Record<string, unknown> | null;
  /** Of `record`: the engine refuses the save if the course changed after it. */
  revision: string | undefined;
}

/** Profile tab: the onboarding course form, saved with `course edit --file` (whole record). */
export function ProfileTab({ code, record, revision }: ProfileTabProps) {
  const { t } = useI18n();
  if (!record) return <div className={styles.skeletonPanel} aria-busy="true" aria-label={t.common.loading} />;
  return <CourseProfileForm key={code} code={code} record={record} revision={revision} />;
}

function CourseProfileForm({ code, record, revision }: ProfileTabProps & { record: Record<string, unknown> }) {
  const { t } = useI18n();
  const p = t.courses.profile;
  const actions = useActions();
  const why = useWhy();
  const rpc = useRpc();
  const saved = useMemo(() => profileDraft(record), [record]);
  const [form, setForm] = useState<ProfileForm>({ base: saved, draft: saved, clashes: [] });
  const [refused, setRefused] = useState(false);
  const [showError, setShowError] = useState(false);
  const [busy, setBusy] = useState(false);
  // The course can change while it is edited here: another window, the CLI, the assistant.
  useEffect(() => setForm((current) => (current.base === saved ? current : rebaseProfile(current, saved))), [saved]);

  const { base, draft, clashes } = form;
  const [failed, place] = usePlacedError();
  const error = validateProfile(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(base);
  const set = <K extends keyof ProfileDraft>(key: K, value: ProfileDraft[K]) => setForm((current) => ({ ...current, draft: { ...current.draft, [key]: value } }));
  const languages = NOTE_LANGUAGES.map((value) => ({ value, label: p.languages[value] }));
  const labels: Record<ProfileField, string> = {
    name: p.name,
    lectureLanguage: p.lectureLanguage,
    notesLanguage: p.notesLanguage,
    kind: p.kind,
    context: p.context,
    topics: p.topics,
    exam: p.exam,
  };

  const save = async (): Promise<boolean> => {
    if (error) {
      setShowError(true);
      return false;
    }
    setBusy(true);
    place(null);
    try {
      const result = await saveCourse(rpc, code, applyProfile(record, draft), revision);
      setRefused(result === "changed");
      // Anything typed while it was saving is still to save.
      if (result === "saved") setForm((current) => ({ ...current, base: draft, clashes: [] }));
      await actions.config.refresh();
      if (result === "saved") actions.ui.toast({ message: p.saved, tone: "success" });
      return result === "saved";
    } catch (error) {
      place(why(error, p.saveError));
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
    setForm((current) => ({ ...current, draft: takeFields(current.draft, current.base, current.clashes), clashes: [] }));
    setRefused(false);
  };

  return (
    <form className={styles.form} onSubmit={submit} noValidate aria-label={`${t.courses.tabs.profile} · ${code}`}>
      <UnsavedChanges dirty={dirty} onSave={save} />
      <p className={styles.bodyText}>{p.intro}</p>
      <TextField label={p.name} required value={draft.name} error={showError && error === "nameRequired" ? p.nameError : undefined} onChange={(event) => set("name", event.target.value)} />
      <div className={styles.formRow}>
        <Select label={p.lectureLanguage} value={draft.lectureLanguage} options={languages} onChange={(event) => set("lectureLanguage", event.target.value)} />
        <Select label={p.notesLanguage} value={draft.notesLanguage} options={languages} onChange={(event) => set("notesLanguage", event.target.value)} />
      </div>
      <Select label={p.kind} value={draft.kind} options={COURSE_KINDS.map((value) => ({ value, label: p.kinds[value] }))} onChange={(event) => set("kind", event.target.value as ProfileDraft["kind"])} />
      <TextArea label={p.context} hint={p.contextHint} placeholder={p.contextPlaceholder} optional rows={7} value={draft.context} onChange={(event) => set("context", event.target.value)} />
      <TagInput label={p.topics} hint={p.topicsHint} placeholder={p.topicsPlaceholder} optional value={draft.difficultTopics} onChange={(value) => set("difficultTopics", value)} />
      <div className={styles.examGroup}>
        <TextField label={p.exam} hint={p.examHint} optional disabled={draft.examUnknown} value={draft.examUnknown ? "" : draft.assessment} onChange={(event) => set("assessment", event.target.value)} />
        <Toggle label={p.examUnknown} checked={draft.examUnknown} onChange={(value) => set("examUnknown", value)} />
      </div>
      {(refused || clashes.length > 0) && (
        <Banner tone="warning" action={clashes.length > 0 ? { label: p.useOther, onSelect: useOther } : undefined}>
          {[p.changedElsewhere, clashes.length > 0 ? p.clashes(clashes.map((field) => labels[field]).join(", ")) : null].filter(Boolean).join(" ")}
        </Banner>
      )}
      <PlacedError>{failed}</PlacedError>
      <div className={styles.formActions}>
        <Button type="submit" variant="primary" loading={busy} disabled={!dirty}>
          {p.save}
        </Button>
      </div>
    </form>
  );
}
