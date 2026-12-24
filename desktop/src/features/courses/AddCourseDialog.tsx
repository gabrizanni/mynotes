import { FolderOpen, X } from "lucide-react";
import { useState, type FormEvent } from "react";

import { Banner, Button, Dialog, Field, Icon, IconButton, Segmented, Select, TextField } from "../../components";
import { useT, type Lang } from "../../i18n";
import { courseNamed } from "../../rpc/courses";
import { useActions, useAppState, useRpc } from "../../state";
import { useWhy } from "../useWhy";
import { pickFolder } from "../lesson/platform";
import { LECTURE_LANGUAGES, validateCourse, type LectureLanguage } from "../onboarding/model";
import { PREVIEW_FOLDER } from "./model";
import styles from "./Courses.module.css";

/** A new course, by itself: it reads nothing the first setup left behind, and touches no other course. */
export function AddCourseDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const a = t.courses.add;
  const c = t.onboarding.course;
  const rpc = useRpc();
  const actions = useActions();
  const why = useWhy();
  const lang = useAppState((state) => state.ui.lang);
  const route = useAppState((state) => state.ui.route);
  const [name, setName] = useState("");
  const [lectureLanguage, setLectureLanguage] = useState<LectureLanguage>(lang);
  const [notesLanguage, setNotesLanguage] = useState<Lang>(lang);
  const [materials, setMaterials] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const [existing, setExisting] = useState<{ code: string; name: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const problem = validateCourse({ name }, existing !== null).name;
  const nameError = touched && problem ? { required: c.nameRequired, tooLong: c.nameTooLong, taken: a.exists }[problem] : undefined;

  const open = (code: string) => {
    onClose();
    actions.ui.navigateFrom(route, { name: "course", code, tab: "lessons" });
  };

  const choose = async () => {
    const path = rpc.transport === "mock" ? PREVIEW_FOLDER : await pickFolder(t.courses.files.chooseFolder);
    if (path) setMaterials(path);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setTouched(true);
    if (problem) {
      document.getElementById("new-course-name")?.focus();
      return;
    }
    setBusy(true);
    setFailed(null);
    try {
      // Not from the store: another window may have added it.
      const same = courseNamed((await rpc.call("config.get")).data, name);
      setExisting(same);
      if (same) return;
      const { data } = await rpc.call("course.add", {
        name: name.trim(),
        notesLanguage,
        // Without a choice the engine writes the final recap in Italian (configuration.py).
        settings: { languages: { lesson: lectureLanguage, notes: notesLanguage }, ...(lang === "it" ? {} : { style: { recap_language: "same_as_notes" } }) },
        ...(materials ? { materials } : {}),
      });
      const code = data.code ?? data.course?.code;
      if (!code) throw new Error("course.add answered without a code");
      await actions.config.refresh();
      if (data.status === "EXISTS") {
        setExisting({ code, name: data.name ?? data.course?.name ?? name.trim() });
        return;
      }
      actions.ui.toast({ message: a.done(name.trim()), tone: "success" });
      open(code);
    } catch (error) {
      setFailed(why(error, materials ? a.failedFolder : a.failed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!busy}
      title={t.courses.addCourse}
      description={a.body}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button type="submit" form="new-course" variant="primary" loading={busy}>
            {t.courses.addCourse}
          </Button>
        </>
      }
    >
      <form id="new-course" className={styles.form} noValidate onSubmit={(event) => void submit(event)}>
        <TextField
          id="new-course-name"
          data-autofocus
          label={c.name}
          hint={c.nameHint}
          placeholder={c.namePlaceholder}
          autoComplete="off"
          required
          maxLength={120}
          value={name}
          error={nameError}
          onChange={(event) => {
            setName(event.target.value);
            setExisting(null);
          }}
        />
        {existing && (
          <Banner tone="info" action={{ label: a.openExisting, onSelect: () => open(existing.code) }}>
            {existing.name}
          </Banner>
        )}
        <Select
          label={c.lectureLanguage}
          options={LECTURE_LANGUAGES.map((value) => ({ value, label: c.languages[value] }))}
          value={lectureLanguage}
          onChange={(event) => setLectureLanguage(LECTURE_LANGUAGES.find((value) => value === event.target.value) ?? lectureLanguage)}
        />
        <Segmented<Lang>
          label={c.notesLanguage}
          options={[
            { value: "en", label: c.languages.en },
            { value: "it", label: c.languages.it },
          ]}
          value={notesLanguage}
          onChange={setNotesLanguage}
        />
        <Field label={a.materials} hint={a.materialsHint} optional labelAs="span">
          {() =>
            materials ? (
              <div className={styles.pickedFolder}>
                <Icon icon={FolderOpen} size={16} />
                <span className={styles.path}>{materials}</span>
                <IconButton label={a.removeFolder} icon={X} size="sm" onClick={() => setMaterials(null)} />
              </div>
            ) : (
              <div>
                <Button variant="soft" size="sm" icon={FolderOpen} onClick={() => void choose()}>
                  {a.chooseFolder}
                </Button>
              </div>
            )
          }
        </Field>
        {failed && <Banner tone="danger">{failed}</Banner>}
      </form>
    </Dialog>
  );
}
