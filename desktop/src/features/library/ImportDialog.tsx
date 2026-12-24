import { CircleAlert, CircleCheck, Copy, FileAudio } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button, Dialog, Icon, Select } from "../../components";
import { useI18n } from "../../i18n";
import type { Library } from "../../rpc";
import { backendDate } from "../../rpc/lessons";
import { useActions } from "../../state";
import type { InspectedAudio } from "../../state/slices/library";
import { fileName } from "../courses/model";
import { audioPaths, audioRefusal, importItems, openLessons, parseTarget, planImport, targetValue, type ImportRow } from "./model";
import { PathDropZone } from "./PathDropZone";
import { useAudioExtensions } from "./useAudioExtensions";
import styles from "./Library.module.css";

export type ImportRequest = { kind: "choose" } | { kind: "paths"; paths: string[] };

export interface ImportDialogProps {
  request: ImportRequest | null;
  library: Library | null;
  courses: ReadonlyArray<{ code: string; name: string }>;
  onClose: () => void;
}

type Step = { kind: "choose" } | { kind: "checking"; count: number } | { kind: "review"; rows: ImportRow[] } | { kind: "importing"; rows: ImportRow[] };

/** Import audio: inspect the files, choose a destination per file, then copy them in. */
export function ImportDialog(props: ImportDialogProps) {
  if (!props.request) return null;
  return <ImportFlow key={props.request.kind === "paths" ? props.request.paths.join("|") : "choose"} {...props} request={props.request} />;
}

function ImportFlow({ request, library, courses, onClose }: ImportDialogProps & { request: ImportRequest }) {
  const { t, format } = useI18n();
  const l = t.library.import;
  const actions = useActions();
  const extensions = useAudioExtensions();
  const [step, setStep] = useState<Step>(request.kind === "paths" ? { kind: "checking", count: request.paths.length } : { kind: "choose" });
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<InspectedAudio["refused"]>([]);
  /** The dialog can close while files are copied: the answer is a notice then. */
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const inspect = async (paths: string[]) => {
    const audio = audioPaths(paths, extensions);
    if (audio.length === 0) {
      setError(l.notAudio);
      setStep({ kind: "choose" });
      return;
    }
    setError(null);
    setRefused([]);
    setStep({ kind: "checking", count: audio.length });
    const result = await actions.library.inspectAudio(audio);
    if (!result.ok) {
      setError(l.failedInspect);
      setStep({ kind: "choose" });
      return;
    }
    setRefused(result.value.refused);
    setStep(result.value.files.length > 0 ? { kind: "review", rows: planImport(result.value.files, library) } : { kind: "choose" });
  };

  useEffect(() => {
    if (request.kind === "paths") void inspect(request.paths);
    // Inspect once per request; the dialog remounts (new key) for a new drop.
  }, []);

  const rows = step.kind === "review" || step.kind === "importing" ? step.rows : [];
  const toImport = rows.filter((row) => !row.skip).length;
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

  const submit = async () => {
    if (step.kind !== "review") return;
    if (toImport === 0) {
      actions.ui.toast({ message: l.nothing, tone: "neutral" });
      onClose();
      return;
    }
    setStep({ kind: "importing", rows: step.rows });
    const result = await actions.library.importAudio(importItems(step.rows));
    if (!result.ok) {
      setError(l.failedImport);
      setStep({ kind: "review", rows: step.rows });
      if (!open.current) actions.ui.toast({ message: l.failedImport, tone: "danger" });
      return;
    }
    const imported = (result.value.imported ?? []).filter((item) => !item.duplicate).length;
    actions.ui.toast(imported > 0 ? { message: l.done(imported), tone: "success" } : { message: l.nothing, tone: "neutral" });
    if (open.current) onClose();
  };

  const setTarget = (index: number, value: string) => {
    if (step.kind !== "review") return;
    setStep({ kind: "review", rows: step.rows.map((row, i) => (i === index ? { ...row, target: parseTarget(value) } : row)) });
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
        <PathDropZone title={l.dropTitle} body={l.dropBody} multiple extensions={extensions} onPaths={(paths) => void inspect(paths)} />
      )}
      {step.kind === "checking" && (
        <div className={styles.checking} role="status" aria-busy="true">
          <p>{l.checking(step.count)}</p>
          <p>{l.justSaved}</p>
        </div>
      )}
      {rows.length > 0 && (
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
        </ul>
      )}
      {refused.length > 0 && (
        <section className={styles.refused} aria-label={l.refusedTitle(refused.length)}>
          <p className={styles.importName}>{l.refusedTitle(refused.length)}</p>
          <ul className={styles.importList} role="list">
            {refused.map(({ path, reason }) => {
              const known = audioRefusal(reason);
              return (
                <li key={path} className={styles.importRow}>
                  <span className={styles.importIcon}>
                    <Icon icon={CircleAlert} size={16} />
                  </span>
                  <div className={styles.importText}>
                    <span className={styles.importName}>{fileName(path) ?? path}</span>
                    <span className={styles.importReason}>{known ? l.refusals[known] : reason}</span>
                  </div>
                </li>
              );
            })}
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
