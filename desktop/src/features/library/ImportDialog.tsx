import { CircleAlert, CircleCheck, Copy, FileAudio, FileText } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Button, Dialog, Icon, Select, TextField } from "../../components";
import { useI18n } from "../../i18n";
import type { Library } from "../../rpc";
import { backendDate } from "../../rpc/lessons";
import { useActions } from "../../state";
import { useWhy } from "../useWhy";
import type { InspectedAudio } from "../../state/slices/library";
import { fileName } from "../courses/model";
import { validNumber } from "../lesson/edit";
import { audioPaths, audioRefusal, importItems, openLessons, parseTarget, planImport, targetValue, type ImportRow } from "./model";
import { PathDropZone } from "./PathDropZone";
import { lessonFileKind, takenWords, TRANSCRIPT_EXTENSIONS } from "./transcripts";
import { useAudioExtensions } from "./useAudioExtensions";
import styles from "./Library.module.css";

export type ImportRequest = { kind: "choose" } | { kind: "paths"; paths: string[] };

export interface ImportDialogProps {
  request: ImportRequest | null;
  library: Library | null;
  courses: ReadonlyArray<{ code: string; name: string }>;
  onClose: () => void;
}

/** A transcript and its lesson. Without a course it waits in the library; without a number, among the files of the course. */
interface TextRow {
  path: string;
  name: string;
  course: string;
  number: string;
  /** Its lesson has another text or its notes, in words: it was not added, and the student chooses. */
  taken: { words: string; hasText: boolean } | null;
}

type Step = { kind: "choose" } | { kind: "checking"; count: number } | { kind: "review" | "importing"; rows: ImportRow[]; texts: TextRow[] };

const badNumber = (row: TextRow): boolean => row.course !== "" && row.number.trim() !== "" && !validNumber(row.number);

/** Import audio or text: inspect the files, choose a destination per file, then copy them in. */
export function ImportDialog(props: ImportDialogProps) {
  if (!props.request) return null;
  return <ImportFlow key={props.request.kind === "paths" ? props.request.paths.join("|") : "choose"} {...props} request={props.request} />;
}

function ImportFlow({ request, library, courses, onClose }: ImportDialogProps & { request: ImportRequest }) {
  const { t, lang, format } = useI18n();
  const l = t.library.import;
  const actions = useActions();
  const why = useWhy();
  const extensions = useAudioExtensions();
  const [step, setStep] = useState<Step>(request.kind === "paths" ? { kind: "checking", count: request.paths.length } : { kind: "choose" });
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<InspectedAudio["refused"]>([]);
  const [checked, setChecked] = useState(false);
  const rowId = useId();
  /** The dialog can close while files are copied: the answer is a notice then. */
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  /** The only course there is needs no asking. */
  const textRows = async (paths: string[]): Promise<TextRow[]> => {
    const files = paths.map((path) => ({ path, name: fileName(path) ?? path }));
    const said = await actions.library.readNames(files.map(({ name }) => name));
    return files.map(({ path, name }) => ({ path, name, course: said.get(name)?.course ?? (courses.length === 1 ? courses[0]?.code : null) ?? "", number: String(said.get(name)?.lesson ?? ""), taken: null }));
  };

  const inspect = async (paths: string[]) => {
    const audio = audioPaths(paths, extensions);
    const written = paths.filter((path) => lessonFileKind(path, extensions) === "transcript");
    if (audio.length + written.length === 0) {
      setError(l.notAudio);
      setStep({ kind: "choose" });
      return;
    }
    setError(null);
    setRefused([]);
    setChecked(false);
    setStep({ kind: "checking", count: audio.length + written.length });
    const texts = await textRows(written);
    if (audio.length === 0) {
      setStep({ kind: "review", rows: [], texts });
      return;
    }
    const result = await actions.library.inspectAudio(audio);
    if (!result.ok) {
      setError(why(result, l.failedInspect));
      setStep({ kind: "choose" });
      return;
    }
    // The engine says why in Italian only.
    setRefused(
      result.value.refused.map(({ path, reason }) => {
        const known = audioRefusal(reason);
        return { path, reason: known ? l.refusals[known] : lang === "it" ? reason : l.refusedOther };
      }),
    );
    setStep(result.value.files.length + texts.length > 0 ? { kind: "review", rows: planImport(result.value.files, library), texts } : { kind: "choose" });
  };

  useEffect(() => {
    if (request.kind === "paths") void inspect(request.paths);
    // Inspect once per request; the dialog remounts (new key) for a new drop.
  }, []);

  const { rows, texts } = step.kind === "review" || step.kind === "importing" ? step : { rows: [], texts: [] };
  const toImport = rows.filter((row) => !row.skip).length + texts.length;
  const names = new Map(courses.map((course) => [course.code, course.name]));
  const lessons = openLessons(library);
  const targetOptions = [
    { value: "none", label: l.targetNone },
    ...lessons.map((lesson) => ({
      value: `lesson:${lesson.id}`,
      label: l.targetLesson(lesson.number ? t.common.courseLesson(names.get(lesson.course ?? "") ?? lesson.title, lesson.number) : lesson.title),
    })),
    ...courses.map((course) => ({ value: `course:${course.code}`, label: l.targetCourse(course.name) })),
  ];

  /** `chosen`: only this text, which the student wants in place of what its lesson has, or as its next part. */
  const submit = async (chosen?: TextRow, choice: "replace" | "join" = "replace") => {
    if (step.kind !== "review") return;
    if (toImport === 0) {
      actions.ui.toast({ message: l.nothing, tone: "neutral" });
      onClose();
      return;
    }
    if ((chosen ? [chosen] : texts).some(badNumber)) {
      setChecked(true);
      return;
    }
    setError(null);
    setStep({ kind: "importing", rows, texts });
    let imported = 0;
    let joined = false;
    const audio = chosen ? [] : importItems(rows);
    if (audio.length > 0) {
      const result = await actions.library.importAudio(audio);
      if (!result.ok) {
        setError(why(result, l.failedImport));
        setStep({ kind: "review", rows, texts });
        if (!open.current) actions.ui.toast({ message: why(result, l.failedImport), tone: "danger" });
        return;
      }
      imported = (result.value.imported ?? []).filter((item) => !item.duplicate).length;
    }
    // One at a time: a file that cannot come in keeps no other out.
    const left: TextRow[] = [];
    const unread: Array<InspectedAudio["refused"][number]> = [];
    let failed: string | null = null;
    for (const row of texts) {
      if (chosen && row !== chosen) {
        left.push(row);
        continue;
      }
      const place = row.course ? { course: row.course, ...(row.number.trim() ? { lesson: Number(row.number) } : {}) } : {};
      const result = await actions.library.importTranscript({ path: row.path, ...place, ...(chosen ? { [choice]: true } : {}) });
      if (!result.ok) {
        failed ??= why(result, l.failedImport);
        left.push(row);
      } else if (result.value.kind === "taken") left.push({ ...row, taken: { words: takenWords(t, lang, result.value, Number(row.number)), hasText: result.value.hasText } });
      else if (result.value.kind === "refused") unread.push({ path: row.path, reason: lang === "it" ? result.value.message : t.library.transcript.unreadable });
      else if (result.value.kind === "joined") {
        joined = true;
        actions.ui.toast({ message: t.library.transcript.joined(result.value.parts), tone: "success" });
      }
      else if (result.value.kind === "added") imported += 1;
    }
    if (left.length + unread.length === 0) {
      if (!joined) actions.ui.toast(imported > 0 ? { message: l.done(imported), tone: "success" } : { message: l.nothing, tone: "neutral" });
      if (open.current) onClose();
      return;
    }
    if (imported > 0) actions.ui.toast({ message: l.done(imported), tone: "success" });
    if (!open.current) actions.ui.toast({ message: failed ?? (left.length === 0 ? l.failedImport : l.left(left.length)), tone: "warning" });
    if (failed) setError(failed);
    setRefused(unread);
    setStep(left.length > 0 ? { kind: "review", rows: chosen ? rows : [], texts: left } : { kind: "choose" });
  };

  const change = (index: number, next: Partial<TextRow>) => {
    if (step.kind !== "review") return;
    setStep({ ...step, texts: texts.map((row, i) => (i === index ? { ...row, taken: null, ...next } : row)) });
  };
  const setTarget = (index: number, value: string) => {
    if (step.kind !== "review") return;
    setStep({ ...step, rows: rows.map((row, i) => (i === index ? { ...row, target: parseTarget(value) } : row)) });
  };

  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      title={l.title}
      description={{ choose: l.chooseBody, checking: undefined, review: l.reviewBody, importing: l.importingBody }[step.kind]}
      footer={
        step.kind === "review" || step.kind === "importing" ? (
          <>
            {/* The engine cannot stop a copy it has begun: closing leaves it going, and says so. */}
            <Button variant="ghost" onClick={onClose}>
              {step.kind === "importing" ? l.keepWorking : t.common.cancel}
            </Button>
            <Button variant="primary" loading={step.kind === "importing"} onClick={() => void submit()}>
              {toImport > 0 ? l.submit(toImport) : t.common.close}
            </Button>
          </>
        ) : undefined
      }
    >
      {step.kind === "choose" && (
        <PathDropZone title={l.dropTitle} body={l.dropBody} multiple extensions={[...extensions, ...TRANSCRIPT_EXTENSIONS]} onPaths={(paths) => void inspect(paths)} />
      )}
      {step.kind === "checking" && (
        <div className={styles.checking} role="status" aria-busy="true">
          <p>{l.checking(step.count)}</p>
          <p>{l.justSaved}</p>
        </div>
      )}
      {rows.length + texts.length > 0 && (
        <ul className={styles.importList} role="list">
          {rows.map((row, index) => {
            const recorded = backendDate(row.file.recorded_at);
            const meta = [recorded ? `${format.dayShort(recorded)} ${format.time(recorded)}` : l.noDate, row.file.duration ? format.clock(row.file.duration) : null]
              .filter(Boolean)
              .join(" · ");
            return (
              <li key={row.file.path} className={styles.importRow}>
                <span className={styles.importIcon}>
                  <Icon icon={row.skip ? Copy : FileAudio} size={16} />
                </span>
                <div className={styles.importText}>
                  <span className={styles.importName}>{row.file.name}</span>
                  <span className={styles.importMeta}>{meta}</span>
                </div>
                {row.skip ? (
                  <span className={styles.importSkip}>
                    <Icon icon={CircleCheck} size={14} />
                    {l.duplicate}
                  </span>
                ) : (
                  <div className={styles.importTarget}>
                    <Select
                      label={l.goesTo(row.file.name)}
                      hideLabel
                      value={targetValue(row.target)}
                      disabled={step.kind === "importing"}
                      options={targetOptions}
                      onChange={(event) => setTarget(index, event.target.value)}
                    />
                  </div>
                )}
              </li>
            );
          })}
          {texts.map((row, index) => (
            <li key={row.path} className={styles.importRow}>
              <span className={styles.importIcon}>
                <Icon icon={FileText} size={16} />
              </span>
              <div className={styles.importText}>
                <span id={`${rowId}${index}`} className={styles.importName}>
                  {row.name}
                </span>
              </div>
              <div className={styles.importPlace}>
                <Select
                  label={l.course}
                  value={row.course}
                  disabled={step.kind === "importing"}
                  options={[{ value: "", label: l.targetNone }, ...courses.map((course) => ({ value: course.code, label: course.name }))]}
                  onChange={(event) => change(index, { course: event.target.value })}
                />
                {row.course && (
                  <TextField
                    label={l.lesson}
                    inputMode="numeric"
                    value={row.number}
                    disabled={step.kind === "importing"}
                    error={checked && badNumber(row) ? t.calendar.dialog.invalidNumber : undefined}
                    onChange={(event) => change(index, { number: event.target.value })}
                  />
                )}
              </div>
              {row.taken && (
                <div className={styles.importTaken} role="alert">
                  <p>{row.taken.words}</p>
                  {row.taken.hasText && (
                    <Button variant="soft" size="sm" about={`${rowId}${index}`} disabled={step.kind === "importing"} onClick={() => void submit(row, "join")}>
                      {t.library.transcript.nextPart}
                    </Button>
                  )}
                  <Button variant="soft" size="sm" about={`${rowId}${index}`} disabled={step.kind === "importing"} onClick={() => void submit(row, "replace")}>
                    {t.library.transcript.useThis}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {refused.length > 0 && (
        <section className={styles.refused} aria-label={l.refusedTitle(refused.length)}>
          <p className={styles.importName}>{l.refusedTitle(refused.length)}</p>
          <ul className={styles.importList} role="list">
            {refused.map(({ path, reason }) => (
              <li key={path} className={styles.importRow}>
                <span className={styles.importIcon}>
                  <Icon icon={CircleAlert} size={16} />
                </span>
                <div className={styles.importText}>
                  <span className={styles.importName}>{fileName(path) ?? path}</span>
                  <span className={styles.importReason}>{reason}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {error && (
        <p className={styles.formError} role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
