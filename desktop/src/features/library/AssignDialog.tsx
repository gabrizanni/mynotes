import { FileAudio, FileText } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Banner, Button, Dialog, Icon, TextField, Toggle } from "../../components";
import { useI18n } from "../../i18n";
import type { Library, PendingAssignments } from "../../rpc";
import { useActions, useAppState } from "../../state";
import { CourseChoice } from "../courses/CourseChoice";
import { askNewCourse, type Waiting } from "../onboarding/newCourse";
import { PlacedError } from "../PlacedError";
import { usePlacedError } from "../usePlacedError";
import { useWhy } from "../useWhy";
import { assignmentRows, namesOf, proposeNumbers, suggestedCourse, type LooseFile } from "./assignment";
import { useNames } from "./useNames";
import styles from "./AssignDialog.module.css";

export interface AssignDialogProps {
  files: readonly LooseFile[];
  library: Library | null;
  courses: ReadonlyArray<{ code: string; name: string }>;
  /** What was chosen before leaving to add a course. */
  waiting: Extract<Waiting, { kind: "sort" }> | null;
  onClose: () => void;
}

const NOTHING: ReadonlyMap<string, never> = new Map<string, never>();

/** The course most files look like they are of, or the only one there is. */
function firstCourse(files: readonly LooseFile[], suggested: ReadonlyMap<string, string>, courses: AssignDialogProps["courses"]): string {
  const counts = new Map<string, number>();
  for (const file of files) {
    const code = suggested.get(file.id);
    if (code) counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  const [most] = [...counts].sort((a, b) => b[1] - a[1]);
  return most?.[0] ?? (courses.length === 1 ? courses[0]?.code : undefined) ?? "";
}

/** Many recordings without a course, sorted one course at a time. Everything proposed can be changed before it is saved. */
export function AssignDialog({ files, library, courses, waiting, onClose }: AssignDialogProps) {
  const { t, format } = useI18n();
  const a = t.library.assign;
  const actions = useActions();
  const why = useWhy();
  const route = useAppState((state) => state.ui.route);

  const [pending, setPending] = useState<PendingAssignments | null>(null);
  useEffect(() => {
    void actions.library.pendingAssignments().then(setPending);
  }, [actions]);

  const [chosen, setChosen] = useState<string | null>(waiting?.course ?? null);
  /** What the student ticked or unticked; the rest follows the proposals. */
  const [ticks, setTicks] = useState<ReadonlyMap<string, boolean>>(waiting?.ticks ?? NOTHING);
  const [edited, setEdited] = useState<ReadonlyMap<string, string>>(waiting?.numbers ?? NOTHING);
  const [transcribe, setTranscribe] = useState(waiting?.transcribe ?? false);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, place] = usePlacedError();
  const [done, setDone] = useState<string | null>(null);

  const said = useNames(namesOf(files), courses);
  const suggested = useMemo(() => new Map(files.flatMap((file) => {
    const code = suggestedCourse(file, courses, library, pending, said);
    return code ? [[file.id, code] as const] : [];
  })), [files, courses, library, pending, said]);
  const code = chosen ?? firstCourse(files, suggested, courses);
  const course = courses.find((candidate) => candidate.code === code) ?? null;

  const ticked = files.filter((file) => ticks.get(file.id) ?? (course !== null && suggested.get(file.id) === course.code));
  const { numbers, problems } = course ? proposeNumbers(ticked, course, library, said, edited) : { numbers: NOTHING, problems: NOTHING };
  const selected = new Set(ticked.map((file) => file.id));
  const audio = ticked.filter((file) => file.canTranscribe);
  const seconds = audio.reduce((total, file) => total + (file.duration ?? 0), 0);

  const mine = course ? files.filter((file) => suggested.get(file.id) === course.code) : [];
  const elsewhere = files.filter((file) => suggested.has(file.id) && !mine.includes(file));
  const groups = [
    { id: "mine", title: course ? a.looksLike(course.name) : "", files: mine },
    { id: "unknown", title: mine.length + elsewhere.length > 0 ? a.unknown : "", files: files.filter((file) => !suggested.has(file.id)) },
    { id: "elsewhere", title: a.elsewhere, files: elsewhere },
  ].filter((group) => group.files.length > 0);

  const tick = (list: readonly LooseFile[], on: boolean) => setTicks(new Map([...ticks, ...list.map((file) => [file.id, on] as const)]));
  const choose = (next: string) => {
    setChosen(next);
    setEdited(NOTHING); // Numbers are of one course.
    setChecked(false);
    place(null);
  };

  const addCourse = () => {
    // What the student ticked goes along; what was ticked for the course shown is of that course.
    const kept = ticks.size > 0 ? new Map([...ticks, ...ticked.map((file) => [file.id, true] as const)]) : ticks;
    askNewCourse(actions.ui, route, { waiting: { kind: "sort", ticks: kept, numbers: edited, transcribe, course: chosen } });
  };

  const submit = async () => {
    setChecked(true);
    place(null);
    setDone(null);
    if (!course || problems.size > 0) return;
    if (ticked.length === 0) {
      place(a.nothingTicked);
      return;
    }
    setBusy(true);
    try {
      const result = await actions.library.assign(assignmentRows(ticked, course.code, numbers));
      if (!result.ok) throw result.cause;
      if (result.value.kind !== "assigned") {
        place(result.value.kind === "later" ? t.library.detail.assignLater : t.library.detail.assignTaken(course.name, result.value.number));
        return;
      }
      const words = [a.done(ticked.length, course.name)];
      const queued = transcribe && audio.length > 0 ? await actions.queue.enqueue(audio.map((file) => file.fileId)) : null;
      if (queued?.ok) words.push(t.activity.done.enqueued(queued.value.added, queued.value.skipped));
      const failed = queued && !queued.ok ? why(queued, t.library.detail.transcribeFailed) : null;
      if (ticked.length === files.length) {
        // The window has nothing left to show. Those recordings say by themselves that they are still to transcribe.
        actions.ui.toast({ message: [...words, ...(failed ? [failed] : [])].join(" "), tone: failed ? "warning" : "success" });
        onClose();
        return;
      }
      place(failed);
      setDone(words.join(" "));
      setChosen(null);
      setTicks(NOTHING);
      setEdited(NOTHING);
      setChecked(false);
    } catch (cause) {
      place(why(cause, a.failed(course.name)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      dismissible={!busy}
      title={a.title}
      description={a.body}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {done ? t.common.close : t.common.cancel}
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>
            {course && ticked.length > 0 ? a.submit(ticked.length, course.name) : t.library.detail.assign}
          </Button>
        </>
      }
    >
      {done && <Banner tone="success">{`${done} ${a.left(files.length)}`}</Banner>}
      <CourseChoice value={code} courses={courses} missing={checked && !course} disabled={busy} onChange={choose} onNew={addCourse} />
      <div className={styles.list}>
        {groups.map((group) => (
          <section key={group.id} aria-label={group.title || a.files(files.length)}>
            <div className={styles.groupHead}>
              <h3 className={styles.groupTitle}>{group.title || a.files(files.length)}</h3>
              {group.files.length > 1 && (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => tick(group.files, !group.files.every((file) => selected.has(file.id)))}>
                  {group.files.every((file) => selected.has(file.id)) ? a.untickAll : a.tickAll}
                </Button>
              )}
            </div>
            <ul className={styles.rows} role="list">
              {group.files.map((file) => {
                const on = selected.has(file.id);
                const problem = problems.get(file.id);
                const other = group.id === "elsewhere" ? courses.find((candidate) => candidate.code === suggested.get(file.id))?.name : null;
                const when = file.recordedAt ? `${format.dayShort(file.recordedAt)} · ${format.time(file.recordedAt)}` : t.library.row.dateUnknown;
                return (
                  <li key={file.id} className={styles.row}>
                    <label className={styles.file}>
                      <input type="checkbox" className={styles.checkbox} checked={on} disabled={busy} onChange={(event) => tick([file], event.target.checked)} />
                      <Icon icon={file.kind === "recording" ? FileAudio : FileText} size={16} className={styles.icon} />
                      <span className={styles.text}>
                        <span className={styles.name}>{file.title}</span>
                        <span className={styles.meta}>
                          {[when, file.duration ? format.minutes(file.duration) : null, file.kind === "transcript" ? t.library.row.transcriptOnly : null, other ? a.looksLikeOther(other) : null].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                    </label>
                    {on && course && (
                      <div className={styles.number}>
                        <span aria-hidden="true" className={styles.numberLabel}>
                          {t.library.import.lesson}
                        </span>
                        <TextField
                          label={a.numberOf(file.title)}
                          hideLabel
                          inputMode="numeric"
                          autoComplete="off"
                          placeholder="–"
                          value={numbers.get(file.id) ?? ""}
                          disabled={busy}
                          error={problem && (checked || problem !== "invalid") ? { invalid: a.invalid, taken: a.taken, twice: a.twice }[problem] : undefined}
                          onChange={(event) => setEdited(new Map([...edited, [file.id, event.target.value]]))}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
      {course && ticked.length > 0 && <p className={styles.hint}>{a.numbersHint}</p>}
      {audio.length > 0 && <Toggle label={a.transcribe} description={transcribe ? a.transcribeOn(audio.length, format.minutes(seconds)) : a.transcribeOff} checked={transcribe} disabled={busy} onChange={setTranscribe} />}
      <PlacedError>{error}</PlacedError>
    </Dialog>
  );
}
