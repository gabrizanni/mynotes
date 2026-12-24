import { Check, CircleAlert, CircleCheck, CircleStop, FileText, RefreshCw, Send, TriangleAlert, Undo2, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { useNow } from "../../../app/useNow";
import { Banner, Button, ChoiceList, Dialog, Disclosure, Icon, Sheet, StageStepper, Stepper, TextArea, TextField, Toggle, type Stage } from "../../../components";
import { cx } from "../../../design/cx";
import { useI18n } from "../../../i18n";
import { refusalOf, type Job } from "../../../rpc";
import { courseRevision, roleProvider, saveCourse } from "../../../rpc/courses";
import { runJob } from "../../../rpc/jobs";
import { courseWord } from "../../../rpc/lessons";
import { shallowEqual, useActions, useAppState, useRpc } from "../../../state";
import type { StageTiming } from "../../../state/slices/jobs";
import { courseRecord, notesSummary, reviewFirst, withPublicationMode } from "../../courses/model";
import { UndoUpdate } from "../../courses/UndoUpdate";
import { useOpenAssistant } from "../../assistant";
import { assistantName, copyText } from "../platform";
import { useOpenFile } from "../useOpenFile";
import { useRpcData } from "../useRpcData";
import {
  alreadyWritten,
  DEFAULT_OPTIONS,
  DONE_STAGE,
  flowView,
  jobDetails,
  jobLessonNumbers,
  mayCost,
  lessonWords,
  missingTranscripts,
  normalizeLessonList,
  NOTES_STAGES,
  resumeParams,
  rewriteParams,
  runParams,
  sourceChecklist,
  stageTimeline,
  warningsOf,
  type GenerateOptions,
  type Outcome,
  type OutcomeAction,
  type SourceRow,
} from "./model";
import { StopNotes } from "./StopNotes";
import { outcomeWords } from "./texts";
import { afterTranscriptions, completedToast, watchNotesJob } from "./watch";
import styles from "./Generate.module.css";

export interface GenerateSheetProps {
  open: boolean;
  onClose: () => void;
  courseCode: string;
  /** Lessons of one course, e.g. ["STAT-L05", "STAT-L06"]. */
  lectureIds: readonly string[];
  /** The job to show when the sheet opens (running or finished); `null` starts a new run. */
  initialJobId: string | null;
}

const NO_TIMINGS: readonly StageTiming[] = [];
const numbersOf = (lectureIds: readonly string[]): number[] => jobLessonNumbers({ lectureIds: [...lectureIds] });

type NotesParams = Parameters<ReturnType<typeof useActions>["jobs"]["runNotes"]>[0];

/**
 * "Notes for Lesson 7 · Statistics" (UX-SPEC §3 Generate notes flow): sources and options,
 * then the live stepper, then one outcome with one fix. The sheet can close at any time;
 * the job keeps going and its toast finds the student wherever they are.
 */
export function GenerateSheet({ open, onClose, courseCode, lectureIds, initialJobId }: GenerateSheetProps) {
  const { t, lang } = useI18n();
  const g = t.lesson.generate;
  const actions = useActions();
  const rpc = useRpc();
  const now = useNow(1000);
  const config = useAppState((state) => state.config.config);
  const course = useMemo(() => courseRecord(config, courseCode), [config, courseCode]);
  const courseName = typeof course?.name === "string" ? course.name : courseCode;
  const assistant = assistantName(roleProvider(config, "notes"));
  const lectureKey = lectureIds.join(",");

  const [jobId, setJobId] = useState<string | null>(initialJobId);
  const [options, setOptions] = useState<GenerateOptions>(DEFAULT_OPTIONS);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(() => reviewFirst(course));
  const [savingReview, setSavingReview] = useState(false);
  const [contextError, setContextError] = useState(false);
  /** What waits for a yes: a new writing, which is paid again, or stopping one that is under way. */
  const [asking, setAsking] = useState<{ kind: "rewrite" | "resume"; params: NotesParams } | { kind: "stop" } | null>(null);
  const [undoing, setUndoing] = useState(false);
  const { openWord } = useOpenFile();
  const shown = useRef({ open, jobId });
  shown.current = { open, jobId };

  useEffect(() => {
    if (!open) return;
    setJobId(initialJobId);
    setOptions(DEFAULT_OPTIONS);
    setContextError(false);
    setAsking(null);
    setUndoing(false);
    // Each opening starts from the lesson's current job; edits made while open stay.
  }, [open, initialJobId, lectureKey]);
  useEffect(() => setReview(reviewFirst(course)), [course]);

  const job = useAppState((state) => (jobId ? (state.jobs.byId[jobId] ?? null) : null));
  const history = useAppState((state) => (jobId ? (state.jobs.stages[jobId] ?? NO_TIMINGS) : NO_TIMINGS));
  const library = useAppState((state) => state.library.library);
  const starting = jobId !== null && job === null;
  const view = starting ? ({ view: "running" } as const) : flowView(job, library, now);

  // A lesson that has its notes keeps them: it is written again only when it is the one asked for.
  const written = useMemo(() => alreadyWritten(library, lectureIds), [library, lectureIds]);
  const again = written.length > 0 && written.length === lectureIds.length;
  const asked = useMemo(() => (job?.lectureIds?.length ? job.lectureIds : again ? lectureIds : lectureIds.filter((id) => !written.includes(id))), [job, again, lectureIds, written]);
  const askedKey = asked.join(",");
  const numbers = useMemo(() => numbersOf(askedKey.split(",")), [askedKey]);
  const lessons = t.lesson.lessonsLabel(numbers);

  const plan = useRpcData("notes.plan", open && view.view === "setup" ? { course: courseCode, lessons: numbers.join(",") } : null, `${courseCode}:${askedKey}:${open}`);
  const rows = useMemo(() => sourceChecklist(plan.status === "ready" ? plan.data.data : null, library, askedKey.split(",")), [plan, library, askedKey]);
  const missing = plan.status === "ready" ? missingTranscripts(rows) : [];

  const watchContext = useCallback(
    (lectureId: string) => ({
      rpc,
      actions,
      t,
      lang,
      course: courseCode,
      lessons,
      count: numbers.length,
      lectureId,
      assistant,
      openWord,
      isShown: () => false,
    }),
    [rpc, actions, t, lang, courseCode, lessons, numbers.length, assistant, openWord],
  );

  const start = useCallback(
    async (params: NotesParams) => {
      setAsking(null);
      setBusy(true);
      try {
        const id = await actions.jobs.runNotes(params);
        watchNotesJob(id, { ...watchContext(lectureIds[0] ?? ""), isShown: () => shown.current.open && shown.current.jobId === id });
        setJobId(id);
      } catch {
        actions.ui.toast({ message: g.startError, tone: "danger" });
      } finally {
        setBusy(false);
      }
    },
    [actions, watchContext, lectureIds, g.startError],
  );

  const onGenerate = () => {
    if (options.contextLessons.trim() && normalizeLessonList(options.contextLessons) === null) {
      setContextError(true);
      return;
    }
    const params = runParams(courseCode, numbers, options);
    if (again) setAsking({ kind: "rewrite", params: { ...params, regenerate: true } });
    else void start(params);
  };

  const onReviewChange = async (next: boolean) => {
    if (!course) return;
    setReview(next);
    setSavingReview(true); // A second choice waits for the revision this one makes.
    try {
      const result = await saveCourse(rpc, courseCode, withPublicationMode(course, next), courseRevision(config, courseCode));
      if (result === "changed") {
        setReview(!next);
        actions.ui.toast({ message: g.reviewFirstChanged, tone: "warning" });
      }
      await actions.config.refresh(); // The toggle follows the course as it is now.
    } catch {
      setReview(!next);
      actions.ui.toast({ message: g.reviewFirstError, tone: "danger" });
    } finally {
      setSavingReview(false);
    }
  };

  const close = () => {
    if (view.view === "running") actions.ui.toast({ message: g.minimized, tone: "neutral", action: { label: g.openActivity, run: () => actions.ui.navigate({ name: "activity" }) } });
    onClose();
  };

  const stop = async () => {
    setAsking(null);
    if (!jobId) return;
    try {
      await actions.jobs.cancel(jobId);
    } catch {
      actions.ui.toast({ message: g.stopError, tone: "danger" });
    }
  };

  const title = g.title(lessons, courseName);

  const needsTranscript: Outcome = { kind: "needsTranscript", status: "NEEDS_TRANSCRIPT", tone: "warning", fix: "transcribe", others: [], cost: null, message: null };
  const outcomeArgs: OutcomeArgs | null =
    view.view === "outcome" || (view.view === "setup" && missing.length > 0)
      ? {
          outcome: view.view === "outcome" ? view.outcome : needsTranscript,
          job: view.view === "outcome" ? view.job : null,
          history,
          courseCode,
          courseName,
          lessons,
          count: numbers.length,
          numbers,
          missingLectures: view.view === "outcome" ? (view.job.lectureIds ?? []) : missing.map((row) => row.lectureId),
          assistant,
          now,
          starting: busy,
          firstRun: runParams(courseCode, numbers, options),
          onClose: close,
          onRun: start,
          onAsk: (kind, params) => setAsking({ kind, params }),
          onUndo: () => setUndoing(true),
        }
      : null;
  const outcomeParts = useOutcomeParts(outcomeArgs);

  let body: ReactNode;
  let footer: ReactNode;
  if (outcomeParts) {
    body = outcomeParts.body;
    footer = outcomeParts.footer;
  } else if (view.view === "running") {
    const timeline = job ? stageTimeline(job, history, now) : { current: NOTES_STAGES[0], timings: {}, totalSeconds: 0 };
    body = <RunningView current={timeline.current} timings={timeline.timings} totalSeconds={timeline.totalSeconds} now={now} />;
    footer = (
      <>
        <Button variant="ghost" icon={CircleStop} disabled={starting} onClick={() => (timeline.current === "GENERATING" ? setAsking({ kind: "stop" }) : void stop())}>
          {g.stop}
        </Button>
        <Button variant="primary" onClick={close}>
          {g.minimize}
        </Button>
      </>
    );
  } else {
    body = (
      <SetupView
        rows={rows}
        planStatus={plan.status}
        onRetryPlan={plan.reload}
        options={options}
        setOptions={(next) => {
          setOptions(next);
          if (contextError) setContextError(false);
        }}
        contextError={contextError}
        review={review}
        onReviewChange={(next) => void onReviewChange(next)}
        reviewDisabled={!course || savingReview}
        courseCode={courseCode}
        note={again ? g.writtenAll(lessons, numbers.length) : written.length > 0 ? g.written(t.lesson.lessonsLabel(numbersOf(written)), written.length, lessons) : null}
      />
    );
    footer = (
      <>
        <p className={styles.disclosureLine}>
          <Icon icon={Send} size={16} />
          <span>{g.provider(assistant)}</span>
        </p>
        <Button variant="ghost" onClick={close}>
          {t.common.cancel}
        </Button>
        <Button variant="primary" loading={busy} disabled={plan.status !== "ready"} onClick={onGenerate}>
          {again ? t.lesson.outcome.rewrite : g.start}
        </Button>
      </>
    );
  }

  const o = t.lesson.outcome;
  const inWord = alreadyWritten(library, asked).length > 0;
  return (
    <>
      <Sheet open={open} onClose={close} title={title} footer={footer}>
        {body}
      </Sheet>
      <Dialog
        open={open && (asking?.kind === "rewrite" || asking?.kind === "resume")}
        role="alertdialog"
        onClose={() => setAsking(null)}
        title={asking?.kind === "resume" ? o.resumeTitle : o.rewriteTitle}
        description={`${asking?.kind === "resume" ? o.resumeBody(assistant) : o.rewriteBody(assistant)}${inWord ? ` ${o.rewriteKeeps}` : ""}`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setAsking(null)}>
              {t.common.cancel}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                if (asking && asking.kind !== "stop") void start(asking.params);
              }}
            >
              {asking?.kind === "resume" ? o.resume : o.rewriteConfirm}
            </Button>
          </>
        }
      />
      {/* Nothing is left to stop once the writing is over. */}
      <StopNotes open={open && asking?.kind === "stop" && view.view === "running"} assistant={assistant} onClose={() => setAsking(null)} onStop={() => void stop()} />
      <UndoUpdate
        open={open && undoing}
        onClose={() => setUndoing(false)}
        code={courseCode}
        onHistory={() => {
          actions.ui.navigate({ name: "course", code: courseCode, tab: "notes" });
          onClose();
        }}
      />
    </>
  );
}

// ---------------------------------------------------------------------------------------------

interface SetupViewProps {
  rows: readonly SourceRow[];
  planStatus: "loading" | "ready" | "error";
  onRetryPlan: () => void;
  options: GenerateOptions;
  setOptions: (options: GenerateOptions) => void;
  contextError: boolean;
  review: boolean;
  onReviewChange: (review: boolean) => void;
  reviewDisabled: boolean;
  courseCode: string;
  /** Lessons that have their notes already, and what happens to them. */
  note: string | null;
}

function SetupView({ rows, planStatus, onRetryPlan, options, setOptions, contextError, review, onReviewChange, reviewDisabled, courseCode, note }: SetupViewProps) {
  const { t } = useI18n();
  const g = t.lesson.generate;
  const actions = useActions();
  const sourcesId = useId();
  const many = rows.length > 1;
  const addFiles = () => actions.ui.navigate({ name: "course", code: courseCode, tab: "files" });

  return (
    <div className={styles.stack}>
      {note && <Banner tone="info">{note}</Banner>}
      <section className={styles.group} aria-labelledby={sourcesId} aria-busy={planStatus === "loading" || undefined}>
        <h3 id={sourcesId} className={styles.groupTitle}>
          {g.sources}
        </h3>
        {planStatus === "error" ? (
          <Banner tone="danger" action={{ label: t.common.retry, onSelect: onRetryPlan }}>
            {g.planError}
          </Banner>
        ) : planStatus === "loading" ? (
          <p className={styles.muted}>{g.checkingSources}</p>
        ) : (
          rows.map((row) => (
            <div key={row.lectureId} className={styles.sourceBlock}>
              {many && row.lessonNumber !== null && <p className={styles.sourceLesson}>{t.common.lesson(row.lessonNumber)}</p>}
              <ul role="list" className={styles.sources}>
                <SourceItem ok={row.transcript} label={g.transcript} value={row.transcript ? null : g.missingTranscript} />
                <SourceItem
                  ok={row.files !== null && row.files.length > 0}
                  label={g.files}
                  value={row.files === null ? g.filesLater : row.files.length > 0 ? row.files.join(", ") : g.noneFound}
                  action={row.files?.length === 0 ? { label: g.addFiles, onSelect: addFiles } : undefined}
                  optional={row.files === null}
                />
              </ul>
            </div>
          ))
        )}
      </section>

      <ChoiceList
        label={g.quality}
        value={options.quality}
        onChange={(quality) => setOptions({ ...options, quality })}
        choices={[
          { value: "standard", label: g.standard, description: g.standardHint },
          { value: "approfondito", label: g.thorough, description: g.thoroughHint },
          { value: "revisione", label: g.fullReview, description: g.fullReviewHint },
        ]}
      />

      <Toggle label={g.reviewFirst} description={g.reviewFirstHint} checked={review} disabled={reviewDisabled} onChange={onReviewChange} />

      <Disclosure label={g.more} summary={g.moreSummary}>
        <TextArea label={g.instructions} hint={g.instructionsHint} optional rows={3} value={options.instructions} onChange={(event) => setOptions({ ...options, instructions: event.target.value })} />
        <Stepper
          label={g.imageLimit}
          value={options.imageLimit ?? 4}
          min={0}
          max={12}
          onChange={(imageLimit) => setOptions({ ...options, imageLimit })}
          valueText={g.imageLimitText}
        />
        <Toggle label={g.focusLecturer} description={g.focusLecturerHint} checked={options.focusLecturer} onChange={(focusLecturer) => setOptions({ ...options, focusLecturer })} />
        <TextField
          label={g.contextLessons}
          hint={g.contextLessonsHint}
          optional
          inputMode="numeric"
          value={options.contextLessons}
          error={contextError ? g.contextLessonsError : undefined}
          onChange={(event) => setOptions({ ...options, contextLessons: event.target.value })}
        />
      </Disclosure>
    </div>
  );
}

function SourceItem({ ok, label, value, action, optional = false }: { ok: boolean; label: string; value: string | null; action?: { label: string; onSelect: () => void }; optional?: boolean }) {
  return (
    <li className={styles.source}>
      <span className={cx(styles.sourceMark, ok ? styles.sourceOk : optional ? styles.sourceNone : styles.sourceMissing)} aria-hidden="true">
        {ok ? <Icon icon={Check} size={14} /> : optional ? null : <Icon icon={CircleAlert} size={14} />}
      </span>
      <span className={styles.sourceText}>
        <span className={styles.sourceLabel}>{label}</span>
        {value && <span className={styles.sourceValue}>{value}</span>}
      </span>
      {action && (
        <Button variant="ghost" size="sm" onClick={action.onSelect}>
          {action.label}
        </Button>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------------------------

function useStages(): Stage[] {
  const { t } = useI18n();
  const labels = t.lesson.generate.stages;
  return [...NOTES_STAGES.map((id) => ({ id, label: labels[id] })), { id: DONE_STAGE, label: labels.DONE }];
}

function RunningView({ current, timings, totalSeconds, now }: { current: string; timings: Record<string, { startedAt: string; finishedAt: string | null }>; totalSeconds: number; now: Date }) {
  const { t, format } = useI18n();
  const g = t.lesson.generate;
  const stages = useStages();
  return (
    <div className={styles.stack}>
      <div className={styles.runHead}>
        <p className={styles.elapsed} role="timer" aria-live="off">
          {g.elapsed(format.clock(totalSeconds))}
        </p>
        <p className={styles.muted}>{g.runningBody}</p>
      </div>
      {/* The stage label is announced politely when it changes; the clock is not. */}
      <p className="visually-hidden" aria-live="polite">
        {stages.find((stage) => stage.id === current)?.label ?? ""}
      </p>
      <StageStepper label={g.stagesLabel} stages={stages} current={current} timings={timings} now={now} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

interface OutcomeArgs {
  outcome: Outcome;
  job: Job | null;
  history: readonly StageTiming[];
  courseCode: string;
  courseName: string;
  lessons: string;
  count: number;
  numbers: readonly number[];
  missingLectures: readonly string[];
  assistant: string;
  now: Date;
  /** A run is being asked for: a second click must not ask for another. */
  starting: boolean;
  /** The first writing of these lessons, when no job says what was asked. */
  firstRun: NotesParams;
  onClose: () => void;
  onRun: (params: NotesParams) => Promise<void>;
  /** Asks before a request the agent may charge for. */
  onAsk: (kind: "rewrite" | "resume", params: NotesParams) => void;
  onUndo: () => void;
}

/** These lessons are what the last update of the course added, so undoing it takes back just them. */
function canUndo(summary: ReturnType<typeof notesSummary>, numbers: readonly number[]): boolean {
  return summary.canUndo && numbers.length === summary.lastUpdate.length && numbers.every((number) => summary.lastUpdate.includes(number));
}

const toneIcon: Record<Outcome["tone"], LucideIcon> = { success: CircleCheck, warning: TriangleAlert, danger: CircleAlert };

/** Body and footer of the outcome face; a hook so the Sheet stays mounted across faces. */
function useOutcomeParts(args: OutcomeArgs | null): { body: ReactNode; footer: ReactNode } | null {
  const { t, format, lang } = useI18n();
  const o = t.lesson.outcome;
  const actions = useActions();
  const rpc = useRpc();
  const openAssistant = useOpenAssistant();
  const config = useAppState((state) => state.config.config);
  const library = useAppState((state) => state.library.library);
  const jobs = useAppState((state) => state.jobs.order.flatMap((id) => state.jobs.byId[id] ?? []), shallowEqual);
  const { openFile, openWord } = useOpenFile();
  const stages = useStages();
  const [listOpen, setListOpen] = useState(false);
  const [previewed, setPreviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [whenReady, setWhenReady] = useState(true);
  const [transcribing, setTranscribing] = useState(false);
  const resetKey = args ? `${args.job?.jobId ?? "plan"}:${args.outcome.kind}` : "";
  useEffect(() => {
    setListOpen(false);
    setPreviewed(false);
    setTranscribing(false);
  }, [resetKey]);
  if (!args) return null;
  const { outcome, job, history, courseCode, courseName, lessons, count, numbers, missingLectures, assistant, now, starting, firstRun, onClose, onRun, onAsk, onUndo } = args;
  // The code lets the assistant find the course; the name is what the student recognises.
  const courseLabel = courseName === courseCode ? courseCode : `${courseName} (${courseCode})`;
  const answer = job?.result ?? null;
  // Which lesson a point is about matters only when there are more.
  const warnings = warningsOf(answer).map((point) => {
    const line = point.text ?? o.lookCloser;
    return count > 1 && point.lessonNumber !== null ? `${t.lesson.lessonsLabel([point.lessonNumber])}: ${line}` : line;
  });
  const separate = outcome.kind === "partial" || outcome.kind === "conflict" || outcome.kind === "wordMissing" ? lessonWords(answer) : [];

  /** The course Word with the new pages, waiting for approval: one for all the lessons of the run. */
  const candidate = async (): Promise<string | null> => {
    if (job?.candidate) return job.candidate;
    if (!job?.batchId) return null;
    try {
      const { data } = await rpc.call("notes.batchStatus", { batchId: job.batchId });
      return data.notes_request?.publication?.candidate ?? null;
    } catch {
      return null;
    }
  };

  // Nothing is approved unseen. Resuming builds the Word again from the saved notes.
  const noPreview = () => actions.ui.toast({ message: o.previewMissing, tone: "warning", ...(job?.batchId ? { action: { label: o.resume, run: () => void run("resume") } } : {}) });

  // The assistant panel opens beside the sheet's screen with the message prefilled; nothing is sent.
  const ask = (text: string) => {
    openAssistant(text);
    onClose();
  };

  const run = async (action: OutcomeAction) => {
    switch (action) {
      case "undo":
        onUndo();
        return;
      case "openWord":
        openWord(courseWord(courseCode, { library, config, jobs: job ? [job] : [] }));
        return;
      case "viewWarnings":
        setListOpen((value) => !value);
        return;
      case "resume": {
        const params = job && resumeParams(job);
        if (params && mayCost(outcome)) onAsk("resume", params);
        else if (params) await onRun(params);
        return;
      }
      case "rewrite": {
        const params = job && rewriteParams(job, jobs);
        if (params) onAsk("rewrite", params);
        return;
      }
      case "settings":
      case "signIn":
        actions.ui.navigate({ name: "settings", section: "assistant" });
        onClose();
        return;
      case "openPreview": {
        const path = await candidate();
        if (!path) {
          noPreview();
          return;
        }
        void openFile(path);
        setPreviewed(true);
        return;
      }
      case "approve": {
        setBusy(true);
        try {
          const path = await candidate();
          const lecture = job?.lectureIds?.[0];
          if (!path || !lecture) {
            noPreview();
            return;
          }
          // Once, whatever the number of lessons: this Word has them all, and publishing changes
          // the file it was compared with, so the engine refuses it a second time.
          await runJob(rpc, "notes.publish", { lecture, candidate: path });
          completedToast({ actions, t, lessons, count, openWord: () => openWord(courseWord(courseCode, { library, config, jobs })) });
        } catch (error) {
          const refused = refusalOf(error)?.status;
          // The new pages meet the student's own edits: closing Word and trying again won't help,
          // and the run now shows why (settleApprovals).
          if (refused !== "PERSONAL_CONTENT_CONFLICT" && refused !== "PARTIALLY_PUBLISHED") actions.ui.toast({ message: o.approveError, tone: "danger" });
        } finally {
          setBusy(false);
        }
        return;
      }
      case "askAssistant":
        ask(outcome.kind === "conflict" || outcome.kind === "partial" ? t.assistant.handoff.personalContentConflict(courseLabel, separate.length > 0 ? t.lesson.lessonsLabel(separate.map((word) => word.lessonNumber)) : lessons) : t.assistant.handoff.needsReview(courseLabel, lessons));
        return;
      case "copyDetails": {
        const copied = job ? await copyText(jobDetails(job)) : false;
        actions.ui.toast({ message: copied ? o.copied : o.copyError, tone: copied ? "neutral" : "danger" });
        return;
      }
      case "transcribe": {
        setBusy(true);
        try {
          const ids: string[] = [];
          for (const lectureId of missingLectures) {
            const { jobId } = await rpc.call("transcription.run", { lectureId });
            ids.push(jobId);
          }
          setTranscribing(true);
          actions.ui.toast({ message: t.lesson.states.started, tone: "neutral" });
          if (whenReady) {
            afterTranscriptions(rpc, ids, () => void onRun((job && resumeParams({ ...job, batchId: null })) ?? firstRun), () => actions.ui.toast({ message: t.lesson.states.startError, tone: "danger" }));
          }
        } catch {
          actions.ui.toast({ message: t.lesson.states.startError, tone: "danger" });
        } finally {
          setBusy(false);
        }
        return;
      }
    }
  };

  const words = outcomeWords(t, lang, outcome, { assistant, lessons, count, points: warnings.length, separate: separate.length > 0 });
  // Only the last update of the course can be undone: offered here, it must be the one on screen.
  const undoable = outcome.others.includes("undo") && canUndo(notesSummary(courseCode, { library, config, backups: [], jobs }), numbers);

  const label: Record<OutcomeAction, string> = {
    openWord: o.openInWord,
    viewWarnings: listOpen ? o.hideList : o.viewList,
    undo: o.undo,
    transcribe: o.transcribeNow,
    resume: outcome.kind === "undone" ? o.putBack : outcome.kind === "notStarted" ? o.resumeAgain : o.resume,
    rewrite: o.rewrite,
    signIn: o.signIn,
    settings: o.settings,
    openPreview: previewed ? o.openPreviewAgain : o.openPreview,
    approve: o.approve,
    askAssistant: outcome.kind === "conflict" || outcome.kind === "partial" ? o.askToMerge : o.askAssistant,
    copyDetails: o.copyDetails,
  };
  // After the preview, approving becomes the one primary action and the preview steps back.
  const approving = outcome.fix === "openPreview" && previewed;
  const primary = approving ? "approve" : outcome.fix;
  const others = approving ? (["openPreview"] as const) : outcome.others.filter((action) => action !== "undo" || undoable);
  const timeline = job && (outcome.kind === "completed" || outcome.kind === "warnings") ? stageTimeline(job, history, now) : null;

  const footer = (
    <>
      {/* The header's close button is always there; a footer Close only when space allows. */}
      {others.length === 0 && (
        <Button variant="ghost" onClick={onClose}>
          {t.common.close}
        </Button>
      )}
      {others.map((action) => (
        <Button key={action} variant="soft" icon={action === "undo" ? Undo2 : action === "rewrite" ? RefreshCw : undefined} disabled={starting} onClick={() => void run(action)}>
          {label[action]}
        </Button>
      ))}
      {primary && !(outcome.kind === "needsTranscript" && transcribing) && (
        <Button variant="primary" loading={busy || starting} onClick={() => void run(primary)}>
          {label[primary]}
        </Button>
      )}
    </>
  );

  const body = (
    <div className={styles.stack}>
      <div className={cx(styles.outcome, styles[outcome.tone])} role={outcome.tone === "danger" ? "alert" : "status"}>
        <span className={styles.outcomeBadge} aria-hidden="true">
          <Icon icon={toneIcon[outcome.tone]} size={20} />
        </span>
        <div className={styles.outcomeText}>
          <p className={styles.outcomeHeadline}>{words.headline}</p>
          {words.detail && <p className={styles.outcomeDetail}>{words.detail}</p>}
          {outcome.kind === "needsTranscript" && transcribing && <p className={styles.outcomeDetail}>{o.transcribing}</p>}
        </div>
      </div>
      {separate.length > 0 && (
        <div className={styles.separate}>
          {separate.map((word) => (
            <Button key={word.path} size="sm" variant="soft" icon={FileText} onClick={() => void openFile(word.path)}>
              {o.openNewNotes(t.lesson.lessonsLabel([word.lessonNumber]))}
            </Button>
          ))}
        </div>
      )}
      {((outcome.kind === "warnings" && listOpen) || (outcome.kind === "partial" && warnings.length > 0)) && (
        <ul className={styles.warnings}>
          {(warnings.length ? warnings : [o.lookCloser]).map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      {outcome.kind === "needsTranscript" && !transcribing && (
        <Toggle label={o.generateWhenReady} description={o.generateWhenReadyHint} checked={whenReady} onChange={setWhenReady} />
      )}
      {timeline && (
        <div className={styles.doneSteps}>
          <p className={styles.muted}>{t.lesson.generate.took(format.clock(timeline.totalSeconds))}</p>
          <StageStepper label={t.lesson.generate.stagesLabel} stages={stages} current="done" timings={timeline.timings} now={now} />
        </div>
      )}
    </div>
  );
  return { body, footer };
}
