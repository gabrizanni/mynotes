import { FilePen, FileText, FileSearch, Presentation } from "lucide-react";
import { useId, type ReactNode } from "react";

import { Button, Card, Icon, StatusChip } from "../../components";
import { useI18n } from "../../i18n";
import type { Job } from "../../rpc";
import { backendDate, recordingFile } from "../../rpc/lessons";
import { RestoreWordButton } from "../courses/RestoreWord";
import { flowView, jobLessonNumbers, lessonsOf, stageTimeline } from "./generate/model";
import { halvesWords, outcomeWords } from "./generate/texts";
import type { StageTiming } from "../../state/slices/jobs";
import type { LessonDetail } from "./model";
import styles from "./Lesson.module.css";

export interface Materials {
  files: string[];
  /** False until MyNotes has looked in the course folder for this lesson: it does when notes start. */
  gathered: boolean;
}

export interface LessonRailProps {
  lesson: LessonDetail;
  history: readonly StageTiming[];
  materials: Materials;
  now: Date;
  /** The agent that writes the notes. */
  assistant: string;
  /** The page's one primary action lives here when the transcript exists. */
  onGenerate: () => void;
  onShowJob: (job: Job) => void;
  onOpenWord: () => void;
}

/** Right rail (320 px): Notes card, Materials found, recording metadata. */
export function LessonRail({ lesson, history, materials, now, assistant, onGenerate, onShowJob, onOpenWord }: LessonRailProps) {
  const { t, lang, format } = useI18n();
  const r = t.lesson.rail;
  const notesId = useId();
  const materialsId = useId();
  const recordingId = useId();
  const { notes } = lesson;
  const view = flowView(notes.job);
  // The engine refuses to write while the lesson's files wait for a confirmation (ReviewSources).
  const blocked = lesson.notesBlock !== null;
  const transcriptReady = lesson.state === "ready" && !blocked;
  const onlyNotes = lesson.state === "onlyNotes";

  const lost = notes.word.missing ? (notes.word.restorable ? t.courses.notes.wordRestorable : t.courses.notes.wordMissing) : null;

  // Notes that are ready can be written again from here: the sheet says what it costs, and asks.
  const writeAgain = transcriptReady && (
    <Button variant={notes.outdated ? "primary" : "ghost"} fullWidth onClick={onGenerate}>
      {notes.outdated ? r.update : r.generateAgain}
    </Button>
  );

  // In the Word, but of before the files changed; or nobody knows yet.
  const stale = notes.outdated ? (lang === "it" && notes.outdated.words) || r.outdated(notes.outdated.files.join(", ")) : notes.toCheck && transcriptReady ? r.toCheck : null;

  let notesBody: string;
  let action: ReactNode = null;
  if (view.view === "running") {
    const timeline = stageTimeline(view.job, history, now);
    const label = t.lesson.generate.stages[timeline.current as keyof typeof t.lesson.generate.stages] ?? t.lesson.generate.stages.CHECKING;
    const { chain } = view.job;
    // Its turn comes after another lesson of the same request.
    notesBody = chain && chain.lectureId !== lesson.lectureId ? t.today.notes.waiting(t.lesson.lessonsLabel(jobLessonNumbers({ lectureIds: [chain.lectureId] }))) : r.running(label, format.clock(timeline.totalSeconds));
    action = (
      <Button variant="soft" fullWidth onClick={() => onShowJob(view.job)}>
        {r.showProgress}
      </Button>
    );
  } else if (view.view === "outcome" && !notes.kept) {
    const { kind } = view.outcome;
    const details = (
      <Button variant="ghost" fullWidth onClick={() => onShowJob(view.job)}>
        {r.seeDetails}
      </Button>
    );
    if (kind === "completed" || kind === "warnings" || kind === "unchanged" || kind === "incomplete" || kind === "partWritten") {
      notesBody = lost ?? (notes.half ? halvesWords(t, lang, [notes.half], 1).headline : (stale ?? r.notesReady));
      action = (
        <>
          {!notes.word.missing && (
            <Button variant="soft" fullWidth onClick={onOpenWord}>
              {r.openInWord}
            </Button>
          )}
          {details}
          {writeAgain}
        </>
      );
    } else if (blocked && kind !== "awaitingApproval") {
      notesBody = r.confirmFirst;
    } else {
      const numbers = jobLessonNumbers({ lectureIds: lessonsOf(view.job) });
      const words = outcomeWords(t, lang, view.outcome, { assistant, lessons: t.lesson.lessonsLabel(numbers), count: numbers.length });
      notesBody = kind === "partial" && words.detail ? words.detail : words.headline;
      // Without a transcript the page itself has what to do: transcribing, or adding a file.
      action = kind === "needsTranscript" ? null : (
        <Button variant={blocked ? "soft" : "primary"} fullWidth icon={kind === "awaitingApproval" ? FileSearch : undefined} onClick={() => onShowJob(view.job)}>
          {kind === "awaitingApproval" ? r.reviewNotes : r.seeDetails}
        </Button>
      );
    }
  } else if (notes.undone && !blocked) {
    const { undone } = notes;
    const o = t.lesson.outcome;
    notesBody = notes.setBack ? `${o.setBackHere} ${o.undoneBody}` : o.undoneBody;
    action = (
      <>
        <Button variant="primary" fullWidth onClick={() => onShowJob(undone)}>
          {o.putBack}
        </Button>
        {notes.setBack && !notes.word.missing && (
          <Button variant="soft" fullWidth onClick={onOpenWord}>
            {r.openInWord}
          </Button>
        )}
      </>
    );
  } else if (notes.inWord && notes.word.missing) {
    // They exist: writing them again would only be paid twice. The file has to come back.
    notesBody = lost ?? t.courses.notes.wordMissing;
  } else if (notes.inWord) {
    const attempt = notes.kept ? notes.job : null;
    notesBody = attempt ? `${stale ?? r.notesReady} ${r.lastTry}` : (stale ?? r.notesReady);
    action = (
      <>
        <Button variant={onlyNotes ? "primary" : "soft"} fullWidth onClick={onOpenWord}>
          {r.openInWord}
        </Button>
        {attempt && (
          <Button variant="ghost" fullWidth onClick={() => onShowJob(attempt)}>
            {r.seeDetails}
          </Button>
        )}
        {writeAgain}
      </>
    );
  } else if (transcriptReady) {
    notesBody = r.noNotes;
    action = (
      <Button variant="primary" fullWidth icon={FilePen} onClick={onGenerate}>
        {t.lesson.generateNotes}
      </Button>
    );
  } else {
    notesBody = blocked ? r.confirmFirst : lesson.state === "ready" ? r.noNotes : r.afterTranscript;
  }

  const recording = lesson.recording;
  const recorded = backendDate(recording?.recorded_at);
  return (
    <aside className={styles.rail} aria-label={t.lesson.title}>
      <Card as="section" aria-labelledby={notesId} className={styles.railCard}>
        <div className={styles.railHead}>
          <h2 id={notesId} className={styles.cardTitle}>
            {r.notesTitle}
          </h2>
          <StatusChip kind="notes" status={lesson.chips.notes.status} />
        </div>
        <p className={styles.railBody}>{notesBody}</p>
        {action && <div className={styles.railActions}>{action}</div>}
        <RestoreWordButton code={lesson.courseCode} show={lesson.notes.inWord && notes.word.restorable} variant="primary" fullWidth />
      </Card>

      {(!onlyNotes || materials.files.length > 0) && (
        <Card as="section" aria-labelledby={materialsId} className={styles.railCard}>
          <h2 id={materialsId} className={styles.cardTitle}>
            {r.materialsTitle}
          </h2>
          <ul role="list" className={styles.facts}>
            {materials.files.length === 0 && (
              <li className={styles.fact}>
                <Icon icon={Presentation} size={16} className={styles.factIcon} />
                <span className={styles.muted}>{materials.gathered ? r.noMaterials : r.materialsLater}</span>
              </li>
            )}
            {materials.files.map((name) => (
              <li key={name} className={styles.fact}>
                <Icon icon={FileText} size={16} className={styles.factIcon} />
                <span className={styles.factText}>{name}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {!onlyNotes && (
        <Card as="section" aria-labelledby={recordingId} className={styles.railCard}>
          <h2 id={recordingId} className={styles.cardTitle}>
            {r.recordingTitle}
          </h2>
          {recording ? (
            <dl className={styles.meta}>
              {recording.duration ? (
                <div>
                  <dt>{r.length}</dt>
                  <dd className={styles.tabular}>{format.minutes(recording.duration)}</dd>
                </div>
              ) : null}
              {recorded && (
                <div>
                  <dt>{r.recorded}</dt>
                  <dd className={styles.tabular}>
                    {format.dayShort(recorded)} · {format.time(recorded)}
                  </dd>
                </div>
              )}
              <div>
                <dt>{r.source}</dt>
                <dd>{r.origin(recording.origin ?? "")}</dd>
              </div>
              <div>
                <dt>{r.file}</dt>
                <dd className={styles.fileName}>{recordingFile(recording)}</dd>
              </div>
            </dl>
          ) : (
            <p className={styles.muted}>{r.noRecording}</p>
          )}
        </Card>
      )}
    </aside>
  );
}
