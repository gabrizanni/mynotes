import { useState } from "react";

import { Banner, Button } from "../../components";
import { useI18n } from "../../i18n";
import type { LibraryLesson } from "../../rpc";
import { shallowEqual, useActions, useAppState } from "../../state";
import { useWhy } from "../useWhy";
import { fileName } from "../courses/model";
import { audioRefusal } from "../library/model";
import { PathDropZone } from "../library/PathDropZone";
import { lessonFileKind, takenWords, TRANSCRIPT_EXTENSIONS } from "../library/transcripts";
import { useAudioExtensions } from "../library/useAudioExtensions";
import { courseNameOf, type LessonDetail } from "./model";
import styles from "./Lesson.module.css";

type Step = { kind: "choose" } | { kind: "copying"; name: string } | { kind: "elsewhere"; name: string; recordingId: string; lesson: LibraryLesson; moving: boolean } | { kind: "taken"; name: string; path: string; words: string; hasText: boolean };

export interface LinkRecordingProps {
  lesson: LessonDetail;
  title: string;
  body: string;
  onLinked?: () => void;
}

/** Adds an audio file or a transcript to this lesson: the empty lesson's drop zone and the dialog of the ⋯ menu. */
export function LinkRecording({ lesson, title, body, onLinked }: LinkRecordingProps) {
  const { t, lang } = useI18n();
  const l = t.lesson.link;
  const actions = useActions();
  const why = useWhy();
  const extensions = useAudioExtensions();
  const names = useAppState((state) => ({ config: state.config.config, dashboard: state.capture.dashboard }), shallowEqual);
  const [step, setStep] = useState<Step>({ kind: "choose" });
  const [error, setError] = useState<string | null>(null);

  const done = (message: string) => {
    setStep({ kind: "choose" });
    actions.ui.toast({ message, tone: "success" });
    onLinked?.();
  };

  /** `choice`: the student wants this text in place of what the lesson has, or as its next part. */
  const addText = async (path: string, name: string, choice?: "replace" | "join") => {
    setError(null);
    if (!lesson.courseCode || !lesson.number) {
      setError(l.textNeedsNumber);
      return;
    }
    setStep({ kind: "copying", name });
    const result = await actions.library.importTranscript({ path, course: lesson.courseCode, lesson: lesson.number, ...(choice ? { [choice]: true } : {}) });
    if (result.ok && result.value.kind === "taken") {
      setStep({ kind: "taken", name, path, words: takenWords(t, lang, result.value, lesson.number), hasText: result.value.hasText });
      return;
    }
    if (result.ok && result.value.kind === "joined") {
      done(t.library.transcript.joined(result.value.parts));
      return;
    }
    if (result.ok && result.value.kind !== "refused") {
      done(result.value.kind === "already" ? l.already(name) : l.textAdded(name));
      return;
    }
    setStep({ kind: "choose" });
    if (!result.ok) setError(why(result, l.textError));
    else if (result.value.kind === "refused") setError(l.refused(name, lang === "it" ? result.value.message : t.library.transcript.unreadable));
  };

  const link = async (paths: string[]) => {
    const path = paths.find((candidate) => lessonFileKind(candidate, extensions) !== null);
    if (!path) {
      setError(l.notAudio);
      return;
    }
    if (lessonFileKind(path, extensions) === "transcript") {
      await addText(path, fileName(path) ?? path);
      return;
    }
    const name = fileName(path) ?? path;
    setError(null);
    setStep({ kind: "copying", name });
    const result = await actions.library.linkRecording(path, lesson);
    if (!result.ok) {
      setStep({ kind: "choose" });
      const refusal = audioRefusal(result.error);
      setError(refusal ? l.refused(name, t.library.import.refusals[refusal]) : why(result, l.error));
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
    setError(why(result, l.moveError));
  };

  return (
    <div className={styles.dialogFields}>
      {step.kind === "choose" && <PathDropZone title={title} body={body} extensions={[...extensions, ...TRANSCRIPT_EXTENSIONS]} onPaths={(paths) => void link(paths)} />}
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
      {step.kind === "taken" && (
        <>
          <p>{step.words}</p>
          <div className={styles.stateActions}>
            <Button variant="ghost" onClick={() => setStep({ kind: "choose" })}>
              {t.common.cancel}
            </Button>
            {step.hasText && (
              <Button variant="soft" onClick={() => void addText(step.path, step.name, "join")}>
                {t.library.transcript.nextPart}
              </Button>
            )}
            <Button variant="soft" onClick={() => void addText(step.path, step.name, "replace")}>
              {t.library.transcript.useThis}
            </Button>
          </div>
        </>
      )}
      {error && <Banner tone="danger">{error}</Banner>}
    </div>
  );
}
