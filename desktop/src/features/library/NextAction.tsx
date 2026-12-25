import { AudioLines, FileAudio, FilePen, FileSearch, FileText, Hash } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useNow } from "../../app/useNow";
import { Banner, Button, Dialog } from "../../components";
import { cx } from "../../design/cx";
import { useI18n } from "../../i18n";
import { recordingFile } from "../../rpc/lessons";
import { shallowEqual, useActions, useAppState, routeToHash, type AppState } from "../../state";
import { RestoreWordButton } from "../courses/RestoreWord";
import { troubleWords } from "../audioTrouble";
import { GenerateSheet } from "../lesson";
import { outdatedWords } from "../lesson/generate/texts";
import { useTranscribeOnly } from "../lesson/generate/useTranscribe";
import { EditDialog } from "../lesson/LessonActions";
import { LinkRecording } from "../lesson/LinkRecording";
import { deriveLesson } from "../lesson/model";
import { NewAudio } from "../lesson/NewAudio";
import { RestoreLesson } from "../lesson/RestoreLesson";
import { useOpenFile } from "../lesson/useOpenFile";
import { useWhy } from "../useWhy";
import type { LibraryItem } from "./model";
import { nextStep } from "./nextStep";
import styles from "./NextAction.module.css";

const select = (state: AppState) => ({
  library: state.library.library,
  queue: state.queue.status,
  dashboard: state.capture.dashboard,
  config: state.config.config,
  jobsById: state.jobs.byId,
  jobOrder: state.jobs.order,
});

/** What to do now with the lesson, with one primary button, and the way to its page. */
export function NextAction({ item }: { item: LibraryItem }) {
  const { t, lang } = useI18n();
  const n = t.library.detail.next;
  const actions = useActions();
  const why = useWhy();
  const now = useNow();
  const state = useAppState(select, shallowEqual);
  const { openWord } = useOpenFile();
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<"number" | "audio" | null>(null);
  /** The run to show; null: the choices for a new one. */
  const [sheet, setSheet] = useState<{ jobId: string | null } | null>(null);

  // Two lessons can have the same number, and so the same lecture id: the registry's is its own.
  const pageId = item.lessonId ?? item.lectureId;
  const lesson = useMemo(() => {
    const jobs = state.jobOrder.flatMap((id) => state.jobsById[id] ?? []);
    return pageId ? deriveLesson(pageId, { ...state, jobs, now }) : null;
  }, [pageId, state, now]);
  const step = nextStep(item, lesson);

  const transcribeOnly = useTranscribeOnly();
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const transcribe = async (recordingId?: string) => {
    setBusy(true);
    if (!recordingId) {
      if (lesson) await transcribeOnly(lesson, () => shown.current);
      return setBusy(false);
    }
    const result = await actions.queue.enqueue([recordingId]);
    setBusy(false);
    actions.ui.toast(result.ok ? { message: t.activity.done.enqueued(result.value.added, result.value.skipped), tone: "success" } : { message: why(result, t.library.detail.transcribeFailed), tone: "danger" });
  };

  const outdated = lesson && outdatedWords(t, lang, lesson);
  let words: string | null = null;
  let action = null;
  switch (step.kind) {
    case "restore":
      action = item.lessonId && <RestoreLesson key={item.lessonId} registryId={item.lessonId} variant="primary" />;
      break;
    case "number":
      words = n.numberWhy;
      action = <Button variant="primary" icon={Hash} onClick={() => setDialog("number")}>{n.number}</Button>;
      break;
    case "addAudio":
      action = <Button variant="primary" icon={FileAudio} onClick={() => setDialog("audio")}>{n.addAudio}</Button>;
      break;
    case "addText":
      words = outdated;
      action = (
        <>
          <Button variant="primary" icon={FileAudio} onClick={() => setDialog("audio")}>{t.lesson.menu.linkRecording}</Button>
          {lesson?.notes.word.path && <Button variant="ghost" icon={FileText} onClick={() => openWord(lesson.notes.word)}>{t.courses.openInWord}</Button>}
        </>
      );
      break;
    case "process":
      words = troubleWords(t, lang, lesson?.trouble ?? null) ?? (step.again ? t.lesson.states.problemBody : t.lesson.states.processBody);
      action = (
        <>
          <Button variant="primary" icon={FilePen} disabled={busy} onClick={() => setSheet({ jobId: null })}>{t.lesson.transcribeAndNotes}</Button>
          <Button variant="ghost" loading={busy} onClick={() => void transcribe()}>{step.again ? t.lesson.states.transcribeAgain : t.lesson.states.transcribeOnly}</Button>
        </>
      );
      break;
    case "transcribe":
      action = <Button variant="primary" icon={AudioLines} loading={busy} onClick={() => void transcribe(step.recordingId)}>{t.library.detail.transcribe}</Button>;
      break;
    case "write":
      words = step.update ? outdated : null;
      action = <Button variant="primary" icon={FilePen} onClick={() => setSheet({ jobId: null })}>{step.update ? t.lesson.rail.update : t.lesson.generateNotes}</Button>;
      break;
    case "notes":
      action = (
        <Button variant={step.view === "progress" ? "soft" : "primary"} icon={step.view === "review" ? FileSearch : undefined} onClick={() => setSheet({ jobId: step.job.jobId })}>
          {{ progress: t.lesson.rail.showProgress, review: t.lesson.rail.reviewNotes, details: t.lesson.rail.seeDetails }[step.view]}
        </Button>
      );
      break;
    case "word":
      action = lesson && <Button variant="primary" icon={FileText} onClick={() => openWord(lesson.notes.word)}>{t.courses.openInWord}</Button>;
      break;
    case "lesson":
      words = step.reason === "other" ? null : ((step.reason === "problem" ? troubleWords(t, lang, lesson?.trouble ?? null) : null) ?? n.openWhy[step.reason]);
      action = pageId && <Button variant="primary" onClick={() => actions.ui.navigate({ name: "lesson", id: pageId })}>{t.library.detail.openLesson}</Button>;
      break;
    case "none":
      words = step.busy ? n.busy : null;
      break;
    case "course": // The form below has the button.
    case "restoreWord": // Its button stays mounted.
      break;
  }

  const link = pageId && step.kind !== "lesson" && step.kind !== "course";
  return (
    <>
      {lesson && <NewAudio key={lesson.id} lesson={lesson} />}
      {lesson && lesson.unheard.inCloud.length > 0 && <Banner tone="info">{t.lesson.newAudio.inCloud(lesson.unheard.inCloud.map(recordingFile))}</Banner>}
      {words && <p className={styles.words}>{words}</p>}
      {(action || link || step.kind === "restoreWord") && (
        <div className={styles.step}>
          {action}
          {/* Mounted either way: its window says how it went after the Word is there again. */}
          <RestoreWordButton code={item.courseCode} show={step.kind === "restoreWord"} variant="primary" />
          {link && (
            <a className={cx(styles.link, !action && step.kind !== "restoreWord" && styles.alone)} href={routeToHash({ name: "lesson", id: pageId })}>
              {t.library.detail.openLesson}
            </a>
          )}
        </div>
      )}
      {dialog === "number" && lesson?.registryId && <EditDialog lesson={lesson} registryId={lesson.registryId} onClose={() => setDialog(null)} />}
      {lesson && (
        <Dialog open={dialog === "audio"} onClose={() => setDialog(null)} title={t.lesson.link.recordingTitle} description={t.lesson.link.recordingBody}>
          <LinkRecording lesson={lesson} title={t.common.dropHere} body={t.lesson.link.formats} onLinked={() => setDialog(null)} />
        </Dialog>
      )}
      {sheet && lesson?.courseCode && lesson.lectureId && <GenerateSheet open onClose={() => setSheet(null)} courseCode={lesson.courseCode} lectureIds={[lesson.lectureId]} initialJobId={sheet.jobId} />}
    </>
  );
}
