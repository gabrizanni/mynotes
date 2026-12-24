import { FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";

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
import { pickFiles } from "./platform";
import styles from "./Lesson.module.css";

type Step = { kind: "choose" } | { kind: "offer"; path: string } | { kind: "copying"; name: string } | { kind: "elsewhere"; name: string; recordingId: string; lesson: LibraryLesson; moving: boolean } | { kind: "taken"; name: string; path: string; words: string; hasText: boolean };

export interface LinkRecordingProps {
  lesson: LessonDetail;
  title: string;
  body: string;
  /** A file the student chose already: it is copied once they agree. */
  offer?: { path: string; onCancel: () => void };
  onLinked?: () => void;
}

/** Adds an audio file or a transcript to this lesson: the empty lesson's drop zone and the dialog of the ⋯ menu. */
export function LinkRecording({ lesson, title, body, offer, onLinked }: LinkRecordingProps) {
  const { t, lang } = useI18n();
  const l = t.lesson.link;
  const actions = useActions();
  const why = useWhy();
  const extensions = useAudioExtensions();
  const names = useAppState((state) => ({ config: state.config.config, dashboard: state.capture.dashboard }), shallowEqual);
  const [step, setStep] = useState<Step>(offer ? { kind: "offer", path: offer.path } : { kind: "choose" });
  const [error, setError] = useState<string | null>(null);
  // The window can be closed while the file is copied, and the copy goes on: what comes of it is said anyway.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const fail = (message: string) => {
    setError(message);
    if (!open.current) actions.ui.toast({ message, tone: "danger" });
  };
  const ask = (step: Step, question: string) => {
    setStep(step);
    if (!open.current) actions.ui.toast({ message: question, tone: "warning" });
  };

  const elsewhereWords = (name: string, owner: LibraryLesson) =>
    (owner.hidden ? l.elsewhereRemoved : l.elsewhere)(name, owner.number ? t.common.courseLesson(courseNameOf(owner.course ?? null, names), owner.number) : owner.title);

  const done = (message: string) => {
    setStep({ kind: "choose" });
    actions.ui.toast({ message, tone: "success" });
    if (open.current) onLinked?.();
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
      const words = takenWords(t, lang, result.value, lesson.number);
      ask({ kind: "taken", name, path, words, hasText: result.value.hasText }, words);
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
    if (!result.ok) fail(why(result, l.textError));
    else if (result.value.kind === "refused") fail(l.refused(name, lang === "it" ? result.value.message : t.library.transcript.unreadable));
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
      fail(refusal ? l.refused(name, t.library.import.refusals[refusal]) : why(result, l.error));
    } else if (result.value.kind === "elsewhere") {
      ask({ kind: "elsewhere", name, recordingId: result.value.recordingId, lesson: result.value.lesson, moving: false }, elsewhereWords(name, result.value.lesson));
    } else {
      done(result.value.kind === "already" ? l.already(name) : l.linked(name));
    }
  };

  const chooseText = async () => {
    try {
      const paths = await pickFiles({ title: l.haveText, multiple: false, extensions: TRANSCRIPT_EXTENSIONS });
      if (paths.length > 0) await link(paths);
    } catch {
      setError(t.common.chooseError);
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
    fail(why(result, l.moveError));
  };

  return (
    <div className={styles.dialogFields}>
      {step.kind === "choose" && (
        <>
          <PathDropZone title={title} body={body} extensions={[...extensions, ...TRANSCRIPT_EXTENSIONS]} onPaths={(paths) => void link(paths)} />
          <div className={styles.stateActions}>
            <Button variant="ghost" icon={FileText} onClick={() => void chooseText()}>
              {l.haveText}
            </Button>
          </div>
        </>
      )}
      {step.kind === "offer" && (
        <div className={styles.stateActions}>
          <Button variant="ghost" onClick={offer?.onCancel}>
            {t.common.cancel}
          </Button>
          <Button variant="soft" onClick={() => void link([step.path])}>
            {l.addCopy}
          </Button>
        </div>
      )}
      {step.kind === "copying" && (
        <div className={styles.muted} role="status" aria-busy="true">
          <p>{l.copying(step.name)}</p>
          <p>
            {t.library.import.justSaved} {l.goesOn}
          </p>
        </div>
      )}
      {step.kind === "elsewhere" && (
        <>
          <p>{elsewhereWords(step.name, step.lesson)}</p>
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
