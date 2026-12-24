import { useState } from "react";

import { Banner, Button } from "../../components";
import { useT } from "../../i18n";
import type { LibraryLesson } from "../../rpc";
import { shallowEqual, useActions, useAppState } from "../../state";
import { fileName } from "../courses/model";
import { audioPaths, audioRefusal } from "../library/model";
import { PathDropZone } from "../library/PathDropZone";
import { useAudioExtensions } from "../library/useAudioExtensions";
import { courseNameOf, type LessonDetail } from "./model";
import styles from "./Lesson.module.css";

type Step = { kind: "choose" } | { kind: "copying"; name: string } | { kind: "elsewhere"; name: string; recordingId: string; lesson: LibraryLesson; moving: boolean };

export interface LinkRecordingProps {
  lesson: LessonDetail;
  title: string;
  body: string;
  onLinked?: () => void;
}

/** Adds an audio file to this lesson: the empty lesson's drop zone and the "Link recording" dialog. */
export function LinkRecording({ lesson, title, body, onLinked }: LinkRecordingProps) {
  const t = useT();
  const l = t.lesson.link;
  const actions = useActions();
  const extensions = useAudioExtensions();
  const names = useAppState((state) => ({ config: state.config.config, dashboard: state.capture.dashboard }), shallowEqual);
  const [step, setStep] = useState<Step>({ kind: "choose" });
  const [error, setError] = useState<string | null>(null);

  const done = (message: string) => {
    setStep({ kind: "choose" });
    actions.ui.toast({ message, tone: "success" });
    onLinked?.();
  };

  const link = async (paths: string[]) => {
    const [path] = audioPaths(paths, extensions);
    if (!path) {
      setError(l.notAudio);
      return;
    }
    const name = fileName(path) ?? path;
    setError(null);
    setStep({ kind: "copying", name });
    const result = await actions.library.linkRecording(path, lesson);
    if (!result.ok) {
      setStep({ kind: "choose" });
      const refusal = audioRefusal(result.error);
      setError(refusal ? l.refused(name, t.library.import.refusals[refusal]) : l.error);
    } else if (result.value.kind === "elsewhere") {
      setStep({ kind: "elsewhere", name, recordingId: result.value.recordingId, lesson: result.value.lesson, moving: false });
    } else {
      done(result.value.kind === "already" ? l.already(name) : l.linked(name));
    }
  };

  const move = async (from: Extract<Step, { kind: "elsewhere" }>) => {
    if (!lesson.registryId) return;
    setStep({ ...from, moving: true });
    const result = await actions.library.moveRecording(from.recordingId, lesson.registryId);
    if (result.ok) {
      done(l.linked(from.name));
      return;
    }
    setStep({ ...from, moving: false });
    setError(l.moveError);
  };

  return (
    <div className={styles.dialogFields}>
      {step.kind === "choose" && <PathDropZone title={title} body={body} extensions={extensions} onPaths={(paths) => void link(paths)} />}
      {step.kind === "copying" && (
        <div className={styles.muted} role="status" aria-busy="true">
          <p>{l.copying(step.name)}</p>
          <p>{t.library.import.justSaved}</p>
        </div>
      )}
      {step.kind === "elsewhere" && (
        <>
          <p>
            {(step.lesson.hidden ? l.elsewhereRemoved : l.elsewhere)(
              step.name,
              step.lesson.number ? t.common.courseLesson(courseNameOf(step.lesson.course ?? null, names), step.lesson.number) : step.lesson.title,
            )}
          </p>
          <div className={styles.stateActions}>
            <Button variant="ghost" disabled={step.moving} onClick={() => setStep({ kind: "choose" })}>
              {t.common.cancel}
            </Button>
            <Button variant="soft" loading={step.moving} onClick={() => void move(step)}>
              {l.move}
            </Button>
          </div>
        </>
      )}
      {error && <Banner tone="danger">{error}</Banner>}
    </div>
  );
}
