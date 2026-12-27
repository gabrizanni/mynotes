import { CircleAlert, CircleCheck, CircleStop, FileText, RefreshCw, Send, TriangleAlert, Undo2, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useNow } from "../../../app/useNow";
import { Banner, Button, Icon, Sheet, StageStepper, type Stage } from "../../../components";
import { cx } from "../../../design/cx";
import { useI18n } from "../../../i18n";
import { refusalOf, type Job, type MethodParams } from "../../../rpc";
import { roleProvider } from "../../../rpc/courses";
import { runJob } from "../../../rpc/jobs";
import { backendDate, courseWord, publishedNotes } from "../../../rpc/lessons";
import { shallowEqual, useActions, useAppState, useAppStore, useRpc } from "../../../state";
import { useWhy } from "../../useWhy";
import type { StageTiming } from "../../../state/slices/jobs";
import { courseRecord, notesSummary } from "../../courses/model";
import { RestoreWord } from "../../courses/RestoreWord";
import { UndoUpdate } from "../../courses/UndoUpdate";
import { useOpenAssistant } from "../../assistant";
import { assistantName, copyText } from "../platform";
import { useOpenFile } from "../useOpenFile";
import { refusalCode } from "../../../rpc/errors";
import { canProcess, deriveLesson, lessonToOpen } from "../model";
import { useRpcData } from "../useRpcData";
import { ConfirmRun } from "./ConfirmRun";
import {
  alreadyWritten,
  askedLessons,
  blocked,
  blocksOf,
  declinedIn,
  DEFAULT_OPTIONS,
  DONE_STAGE,
  flowView,
  jobDetails,
  jobLessonNumbers,
  leftOut,
  lessonWords,
  mayCost,
  normalizeLessonList,
  NOTES_STAGES,
  notComparedBy,
  outcomeOf,
  othersParams,
  planBlocks,
  processParams,
  replaceTextParams,
  resumeParams,
  rewriteParams,
  runAnswer,
  runParams,
  runScope,
  sourceChecklist,
  sourcesStamp,
  stagesOf,
  stageTimeline,
  stillWaiting,
  waitingIn,
  warningsOf,
  knowBefore,
  putBackParams,
  lessonsOf,
  writtenBy,
  type GenerateOptions,
  type Outcome,
  type OutcomeAction,
} from "./model";
import { DeclineNotes } from "./DeclineNotes";
import { SetupView, type SetupNote, type WayOut } from "./SetupView";
import { StopNotes } from "./StopNotes";
import { halvesWords, notComparedWords, outcomeWords, placeWords, pointLines, rewrittenWords, type OutcomeWords } from "./texts";
import { useRunModel } from "./useRunModel";
import { useTranscribe, type Transcribe } from "./useTranscribe";
import { completedToast, watchNotesJob } from "./watch";
import styles from "./Generate.module.css";

export interface GenerateSheetProps {
  open: boolean;
  onClose: () => void;
  courseCode: string;
  /** Lessons of one course, e.g. ["STAT-L05", "STAT-L06"]. */
  lectureIds: readonly string[];
  /** The job to show when the sheet opens (running or finished); `null` starts a new run. */
  initialJobId: string | null;
  /** Their notes are ready and the student wants others: what is saved is not offered. */
  rewrite?: boolean;
}

const NO_TIMINGS: readonly StageTiming[] = [];
const numbersOf = (lectureIds: readonly string[]): number[] => jobLessonNumbers({ lectureIds: [...lectureIds] });

type NotesParams = MethodParams<"notes.run">;

/** A request that waits for a yes. */
interface Question {
  kind: "rewrite" | "resume" | "write" | "keep";
  params: NotesParams;
  /** For `keep`: the lesson that stays as it is. */
  kept?: number | null;
  /** Until the engine counts them. */
  requests?: number | null;
  reason?: string | null;
  /** When it is not `notes.run` that starts it. */
  process?: MethodParams<"lesson.process">;
}

/**
 * "Notes for Lesson 7 · Statistics" (UX-SPEC §3 Generate notes flow): sources and options,
 * then the live stepper, then one outcome with one fix. The sheet can close at any time;
 * the job keeps going and its toast finds the student wherever they are.
 */
export function GenerateSheet({ open, onClose, courseCode, lectureIds, initialJobId, rewrite = false }: GenerateSheetProps) {
  const { t, lang } = useI18n();
  const g = t.lesson.generate;
  const actions = useActions();
  const { store } = useAppStore();
  const why = useWhy();
  const rpc = useRpc();
  const now = useNow(1000);
  const config = useAppState((state) => state.config.config);
  const course = useMemo(() => courseRecord(config, courseCode), [config, courseCode]);
  const courseName = typeof course?.name === "string" ? course.name : courseCode;
  const assistant = assistantName(roleProvider(config, "notes"));
  const lectureKey = lectureIds.join(",");

  const [jobId, setJobId] = useState<string | null>(initialJobId);
  const [options, setOptions] = useState<GenerateOptions>(DEFAULT_OPTIONS);
  /** What was asked for last, until its job is known. */
  const [asked, setAsked] = useState<Pick<Job, "kind" | "request"> | null>(null);
  const [busy, setBusy] = useState(false);
  const [contextError, setContextError] = useState(false);
  /** What waits for a yes: a new writing, which is paid again, or stopping one that is under way. */
  const [asking, setAsking] = useState<Question | { kind: "stop" } | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [restoring, setRestoring] = useState(false);
  /** The lessons among which to say what stays out of the Word. */
  const [declining, setDeclining] = useState<{ among: readonly string[]; decline: (lectureIds: readonly string[]) => void } | null>(null);
  const { openWord } = useOpenFile();
  const shown = useRef({ open, jobId });
  shown.current = { open, jobId };
  // Gone with its page, it shows nothing any more: from then on the notices speak.
  useEffect(() => {
    const sheet = shown;
    return () => {
      sheet.current = { open: false, jobId: null };
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setJobId(initialJobId);
    setOptions(DEFAULT_OPTIONS);
    setContextError(false);
    setAsking(null);
    setUndoing(false);
    setRestoring(false);
    setDeclining(null);
    // Each opening starts from the lesson's current job; edits made while open stay.
  }, [open, initialJobId, lectureKey]);

  const job = useAppState((state) => (jobId ? (state.jobs.byId[jobId] ?? null) : null));
  const history = useAppState((state) => (jobId ? (state.jobs.stages[jobId] ?? NO_TIMINGS) : NO_TIMINGS));
  const library = useAppState((state) => state.library.library);
  const starting = jobId !== null && job === null;
  // One lesson that lacks only its transcript: the same job can hear the audio first.
  const hearable = useAppState((state) => {
    if (!open || lectureIds.length !== 1) return false;
    const detail = deriveLesson(lectureIds[0] ?? "", {
      library: state.library.library,
      queue: state.queue.status,
      dashboard: state.capture.dashboard,
      config: state.config.config,
      jobs: state.jobs.order.flatMap((id) => state.jobs.byId[id] ?? []),
      now: new Date(),
    });
    return detail !== null && canProcess(detail);
  });
  const view = starting ? ({ view: "running" } as const) : flowView(job, library, now);

  // Of all the lessons asked for: the engine says which are done, which are written again and why, and what is paid for.
  const settingUp = open && view.view === "setup";
  const plan = useRpcData("notes.plan", settingUp ? { course: courseCode, lessons: numbersOf(lectureIds).join(",") } : null, `${courseCode}:${lectureKey}:${open}`, sourcesStamp(library, lectureKey.split(",")));
  const { reload } = plan;
  // Files are added in another window: on the way back the list is read again.
  useEffect(() => {
    if (!settingUp) return undefined;
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [settingUp, reload]);
  const planned = plan.status === "ready" ? plan.data.data : null;
  const scope = useMemo(() => runScope(planned, library, lectureKey.split(",")), [planned, library, lectureKey]);
  // A lesson that has its notes keeps them: it is written again only when it is the one asked for.
  const again = rewrite || scope.todo.length === 0;
  const blocks = useMemo(() => planBlocks(planned, library, again ? lectureKey.split(",") : scope.todo), [planned, library, again, lectureKey, scope]);
  const fromAudio = hearable && !again && blocks.length === 1 && blocks[0]?.code === "MISSING_TRANSCRIPT";
  /** Without those the student said no to, unless there are no others. */
  const stillAbout = (of: Job) => {
    const left = lessonsOf(of).filter((id) => !declinedIn(library).has(id));
    return left.length > 0 ? left : lessonsOf(of);
  };
  // The lessons that are ready do not wait for the others.
  const writable = (again ? lectureIds : scope.todo).filter((id) => !blocks.some((block) => block.lectureId === id));
  const askedKey = (job?.lectureIds?.length ? stillAbout(job) : writable.length > 0 ? writable : blocks.map((block) => block.lectureId)).join(",") || lectureKey;
  const numbers = useMemo(() => numbersOf(askedKey.split(",")), [askedKey]);
  const lessons = t.lesson.lessonsLabel(numbers);
  const rows = useMemo(() => sourceChecklist(planned, library, askedKey.split(",")), [planned, library, askedKey]);
  /** As it opens: any other choice asks for another writing. */
  const plain = Object.entries(DEFAULT_OPTIONS).every(([key, value]) => options[key as keyof GenerateOptions] === value);
  const free = plain && !again && !fromAudio && !scope.paid.some((id) => writable.includes(id));
  const rewritten = scope.rewritten.filter((row) => writable.includes(row.lectureId));
  const transcribe = useTranscribe(open);
  const writer = useRunModel(planned?.requested_model, assistant);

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

  /** Where the student settles what was refused, when trying again is useless. Null for any other refusal. */
  const wayOut = useCallback(
    (error: unknown): WayOut | null => {
      if (refusalCode(error) === "AGENT_NOT_CHOSEN") {
        const run = () => {
          actions.ui.navigate({ name: "settings", section: "assistant" });
          onClose();
        };
        return { ours: g.agentNotChosen, label: t.lesson.outcome.settings, run };
      }
      if (lessonToOpen(error, null, lectureIds) === null) return null;
      // The lesson changed under this window: its page, read again, says what to confirm.
      const run = async () => {
        await actions.library.refresh();
        actions.ui.navigate({ name: "lesson", id: lessonToOpen(error, store.getState().library.library, lectureIds) ?? "" });
        onClose();
      };
      return { ours: g.settleFirst, label: g.openLesson, run: () => void run() };
    },
    [actions, store, lectureIds, onClose, g, t],
  );

  const start = useCallback(
    async (params: NotesParams, process?: MethodParams<"lesson.process">) => {
      setAsking(null);
      setBusy(true);
      try {
        setAsked(process ? { kind: "lesson", request: process } : null);
        const id = await (process ? actions.jobs.processLesson(process) : actions.jobs.runNotes(params));
        watchNotesJob(id, { ...watchContext(lectureIds[0] ?? ""), isShown: () => shown.current.open && shown.current.jobId === id });
        setJobId(id);
      } catch (error) {
        const out = wayOut(error);
        actions.ui.toast({ message: why(error, out?.ours ?? g.startError), tone: "danger", ...(out ? { action: { label: out.label, run: out.run } } : {}) });
      } finally {
        setBusy(false);
      }
    },
    [actions, watchContext, lectureIds, g, why, wayOut],
  );

  const planOut = plan.status === "error" ? wayOut(plan.error) : undefined;
  const named = (lectureId: string, words: string) => (lectureIds.length > 1 ? `${t.lesson.lessonsLabel(numbersOf([lectureId]))}: ${words}` : words);
  const rewriteReasons = rewritten.map((row) => named(row.lectureId, rewrittenWords(t, lang, row)));
  // The same sentence may come with the row of the lesson it is about.
  const saidByRows = new Set([...scope.before, ...scope.notCompared, ...scope.rewritten, ...scope.halves].map((row) => row.words));
  const toKnow = pointLines(t, lang, knowBefore(planned).filter((point) => !saidByRows.has(point.text)), lectureIds.length > 1).map((text): SetupNote => ({ text, tone: "warning" }));
  const rewriteOnly = (lectureId: string): SetupNote["action"] =>
    again && lectureIds.length === 1 ? undefined : { label: t.lesson.outcome.rewrite, onSelect: () => setAsking({ kind: "rewrite", params: { ...runParams(courseCode, numbersOf([lectureId]), options), regenerate: true } }) };
  const doubts = scope.notCompared.map((row): SetupNote => ({ text: named(row.lectureId, notComparedWords(t, lang, row)), action: rewriteOnly(row.lectureId) }));
  // Written, but not to the end: said here too when the run that wrote them is long gone.
  const halves = again && scope.halves.length === numbers.length ? [] : scope.halves.map((half): SetupNote => ({ text: sentencesOf(halvesWords(t, lang, [half], lectureIds.length)), action: rewriteOnly(half.lectureId) }));
  const readiness = (): SetupNote[] => {
    if (blocks.length === 0 || fromAudio) return [];
    const list = (two: boolean) => numbersOf(blocks.filter((block) => (block.code === "AMBIGUOUS_TRANSCRIPT") === two).map((block) => block.lectureId));
    const [without, two] = [list(false), list(true)];
    const parts = [g.lessonsReady(writable.length), without.length > 0 && g.withoutTranscript(without.length, without.join(", ")), two.length > 0 && g.withTwoTexts(two.length, two.join(", "))];
    return [{ text: `${parts.filter(Boolean).join(", ")}.`, tone: "warning" }];
  };
  const ready = scope.ready.filter((id) => !scope.before.some((row) => row.lectureId === id));
  const setupNotes: SetupNote[] = [
    ...readiness(),
    ...(again
      ? [{ text: rewrite ? g.declinedAgain(lessons) : scope.halves.length > 0 && scope.halves.length === numbers.length ? sentencesOf(halvesWords(t, lang, scope.halves, numbers.length)) : g.writtenAll(lessons, numbers.length) }]
      : [
          ...(scope.done.length > 0 ? [{ text: g.written(t.lesson.lessonsLabel(numbersOf(scope.done)), scope.done.length, lessons) }] : []),
          ...rewriteReasons.map((text) => ({ text })),
          ...(ready.length > 0 ? [{ text: g.ready(t.lesson.lessonsLabel(numbersOf(ready))) }] : []),
          ...scope.before.map((row) => ({ text: lang === "it" && row.words ? (lectureIds.includes(row.lectureId) ? named(row.lectureId, row.words) : `${t.lesson.lessonsLabel(numbersOf([row.lectureId]))}: ${row.words}`) : g.readyBefore(t.lesson.lessonsLabel(numbersOf([row.lectureId])), row.files.join(", ")) })),
        ]),
    ...toKnow,
    ...halves,
    ...doubts,
  ];

  // Once for each lesson. The plan counts them for the choices the sheet opens with; an older engine writes them all in one.
  const requests = fromAudio ? 1 : planned?.requests === undefined || planned.requests === null ? 1 : plain && !again ? planned.requests : writable.length;

  const onGenerate = () => {
    if (options.contextLessons.trim() && normalizeLessonList(options.contextLessons) === null) {
      setContextError(true);
      return;
    }
    if (fromAudio) {
      void start(runParams(courseCode, numbers, options), processParams(askedKey, options));
      return;
    }
    const { quality, ...params } = runParams(courseCode, numbers, options);
    // Without a quality, saved notes go in the Word as they were asked for.
    const run = plain && !rewrite && scope.ready.length > 0 ? params : { ...params, quality };
    if (again) setAsking({ kind: "rewrite", params: { ...run, regenerate: true } });
    else if (rewritten.length > 0) setAsking({ kind: "rewrite", params: run, reason: rewriteReasons.join(" ") });
    else void start(run);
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
    } catch (error) {
      actions.ui.toast({ message: why(error, g.stopError), tone: "danger" });
    }
  };

  const title = g.title(lessons, courseName);

  const outcomeArgs: OutcomeArgs | null =
    view.view === "outcome" || (view.view === "setup" && blocks.length > 0 && writable.length === 0 && !fromAudio)
      ? {
          outcome: view.view === "outcome" ? view.outcome : blocked(blocks),
          job: view.view === "outcome" ? view.job : null,
          history,
          courseCode,
          courseName,
          lessons,
          count: numbers.length,
          numbers,
          blockedLectures: view.view === "setup" ? blocks.map((block) => block.lectureId) : null,
          assistant,
          now,
          starting: busy,
          isShown: () => shown.current.open,
          firstRun: runParams(courseCode, numbers, options),
          onClose: close,
          onRun: start,
          onAsk: setAsking,
          onUndo: () => setUndoing(true),
          onRestore: () => setRestoring(true),
          onDecline: (among, decline) => setDeclining({ among, decline }),
          onSetup: () => setJobId(null),
          transcribe,
          hearable,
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
    body = <RunningView job={job ?? asked} chain={job?.chain ?? null} current={timeline.current} timings={timeline.timings} totalSeconds={timeline.totalSeconds} now={now} />;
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
        planError={planOut === undefined || plan.status !== "error" ? null : { words: why(plan.error, planOut?.ours ?? g.planError), way: planOut }}
        onReloadPlan={reload}
        rewrite={rewrite}
        options={options}
        setOptions={(next) => {
          setOptions(next);
          if (contextError) setContextError(false);
        }}
        contextError={contextError}
        courseCode={courseCode}
        course={course}
        notes={setupNotes}
        notReady={fromAudio ? [] : blocks}
        fromAudio={fromAudio}
        fixOf={(block) => (block.code === "AMBIGUOUS_TRANSCRIPT" ? "choose" : transcribe.hearing(block.lectureId) ? "transcribing" : transcribe.silent(block.lectureId) ? "add" : "transcribe")}
        onFix={(block) => {
          if (block.code !== "AMBIGUOUS_TRANSCRIPT" && !transcribe.silent(block.lectureId)) void transcribe.start([block.lectureId]);
          else {
            actions.ui.navigate({ name: "lesson", id: block.lectureId });
            onClose();
          }
        }}
      />
    );
    footer = (
      <>
        <p className={styles.disclosureLine}>
          <Icon icon={Send} size={16} />
          <span>{free ? g.free : `${fromAudio ? `${g.hearsFirst} ` : ""}${g.provider(writer.assistant, writer.model, requests)}`}</span>
        </p>
        <Button variant="ghost" onClick={close}>
          {t.common.cancel}
        </Button>
        <Button variant="primary" loading={busy} disabled={plan.status !== "ready"} onClick={onGenerate}>
          {fromAudio ? t.lesson.transcribeAndNotes : again || rewritten.length === writable.length ? t.lesson.outcome.rewrite : free ? g.putInWord : blocks.length > 0 ? g.startReady(writable.length) : g.start}
        </Button>
      </>
    );
  }

  return (
    <>
      <Sheet open={open} onClose={close} title={title} footer={footer}>
        {body}
      </Sheet>
      {open && asking && asking.kind !== "stop" && (
        <ConfirmRun
          kind={asking.kind}
          params={asking.params}
          assistant={assistant}
          reason={asking.reason}
          kept={asking.kept ?? null}
          requests={asking.requests ?? askedLessons(asking.params, askedKey.split(",")).length}
          beforeSaid={view.view === "setup"}
          inWord={alreadyWritten(library, askedLessons(asking.params, askedKey.split(","))).length > 0}
          onClose={() => setAsking(null)}
          onConfirm={() => void start(asking.params, asking.process)}
        />
      )}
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
      {open && declining && (
        <DeclineNotes
          lectureIds={declining.among}
          onClose={() => setDeclining(null)}
          onDecline={(lectureIds) => {
            setDeclining(null);
            declining.decline(lectureIds);
          }}
        />
      )}
      <RestoreWord open={open && restoring} onClose={() => setRestoring(false)} code={courseCode} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------

function useStages(job: Pick<Job, "kind" | "request"> | null): Stage[] {
  const { t } = useI18n();
  const labels = t.lesson.generate.stages;
  return [...stagesOf(job).map((id) => ({ id, label: labels[id] })), { id: DONE_STAGE, label: labels.DONE }];
}

function RunningView({ job, chain, current, timings, totalSeconds, now }: { job: Pick<Job, "kind" | "request" | "stage"> | null; chain: Job["chain"]; current: string; timings: Record<string, { startedAt: string; finishedAt: string | null }>; totalSeconds: number; now: Date }) {
  const { t, format } = useI18n();
  const g = t.lesson.generate;
  const stages = useStages(job);
  const lesson = chain ? g.chain(t.lesson.lessonsLabel(numbersOf([chain.lectureId])), chain.position, chain.total) : null;
  return (
    <div className={styles.stack}>
      <div className={styles.runHead}>
        <p className={styles.elapsed} role="timer" aria-live="off">
          {g.elapsed(format.clock(totalSeconds))}
        </p>
        {lesson && <p>{lesson}</p>}
        <p className={styles.muted}>{job?.stage === "WAITING_FOR_OFFICE" ? `${t.activity.live.waitingOffice}.` : g.runningBody}</p>
      </div>
      {/* The stage label is announced politely when it changes; the clock is not. */}
      <p className="visually-hidden" aria-live="polite">
        {[lesson, stages.find((stage) => stage.id === current)?.label].filter(Boolean).join(" ")}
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
  /** What keeps these lessons from starting, when it is the plan that says so. */
  blockedLectures: readonly string[] | null;
  assistant: string;
  now: Date;
  /** A run is being asked for: a second click must not ask for another. */
  starting: boolean;
  /** False once the student has closed the sheet, whatever was still going on. */
  isShown: () => boolean;
  /** The first writing of these lessons, when no job says what was asked. */
  firstRun: NotesParams;
  onClose: () => void;
  onRun: (params: NotesParams) => Promise<void>;
  /** Asks before a request the agent may charge for. */
  onAsk: (question: Question) => void;
  onUndo: () => void;
  onRestore: () => void;
  /** Asks which of these stay out of the Word. */
  onDecline: (among: readonly string[], decline: (lectureIds: readonly string[]) => void) => void;
  /** Leaves this job behind, and shows what the notes would start from. */
  onSetup: () => void;
  transcribe: Transcribe;
  /** The lesson can go from its audio to the Word in one job. */
  hearable: boolean;
}

/** These lessons are what the last update of the course added, so undoing it takes back just them. */
function canUndo(summary: ReturnType<typeof notesSummary>, numbers: readonly number[], job: Job | null): boolean {
  const { updatedAt, lastUpdate } = summary;
  if (!summary.canUndo || lastUpdate.length === 0 || !lastUpdate.every((number) => numbers.includes(number))) return false;
  // Several lessons are as many updates, and the last one is of this run if it was made while it ran.
  const [from, to] = [backendDate(job?.startedAt), backendDate(job?.finishedAt)];
  return lastUpdate.length === numbers.length || Boolean(job?.chain && updatedAt && from && to && updatedAt >= from && updatedAt <= to);
}

const toneIcon: Record<Outcome["tone"], LucideIcon> = { success: CircleCheck, warning: TriangleAlert, danger: CircleAlert };

const sentencesOf = ({ headline, detail }: OutcomeWords): string => [headline, detail].filter(Boolean).join(" ");

/** Body and footer of the outcome face; a hook so the Sheet stays mounted across faces. */
function useOutcomeParts(args: OutcomeArgs | null): { body: ReactNode; footer: ReactNode } | null {
  const { t, format, lang } = useI18n();
  const o = t.lesson.outcome;
  const actions = useActions();
  const why = useWhy();
  const rpc = useRpc();
  const { store } = useAppStore();
  const openAssistant = useOpenAssistant();
  const config = useAppState((state) => state.config.config);
  const library = useAppState((state) => state.library.library);
  const jobs = useAppState((state) => state.jobs.order.flatMap((id) => state.jobs.byId[id] ?? []), shallowEqual);
  const { openFile, openWord } = useOpenFile();
  const stages = useStages(args?.job ?? null);
  const [previewed, setPreviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const resetKey = args ? `${args.job?.jobId ?? "plan"}:${args.outcome.kind}` : "";
  useEffect(() => {
    setPreviewed(false);
  }, [resetKey]);
  if (!args) return null;
  const { job, history, courseCode, courseName, lessons, count, numbers, blockedLectures, assistant, now, starting, isShown, firstRun, onClose, onRun, onAsk, onUndo, onRestore, onDecline, onSetup, transcribe, hearable } = args;
  // One Word can wait with several lessons, and a no to one of them leaves the others there.
  const waiting = job ? waitingIn(job, library, jobs) : [];
  const said = job ? writtenBy(job).filter((id) => declinedIn(library).has(id)) : [];
  const outcome = stillWaiting(args.outcome, waiting);
  // The code lets the assistant find the course; the name is what the student recognises.
  const courseLabel = courseName === courseCode ? courseCode : `${courseName} (${courseCode})`;
  const answer = job ? runAnswer(job) : null;
  // Which lesson a point is about matters only when there are more.
  const saidAlready = outcome.halves?.map((half) => half.words) ?? [];
  const warnings = pointLines(t, lang, warningsOf(answer).filter((point) => !saidAlready.includes(point.text)), count > 1);
  const apart = ["partial", "conflict", "wordMissing", "wordUnreadable", "wordLocked", "partOnly"].includes(outcome.kind) || outcome.halves?.some((half) => half.kept);
  const separate = apart ? lessonWords(answer) : [];

  const inTheWay = blockedLectures ?? blocksOf(job?.result).map((block) => block.lectureId);
  const without = inTheWay.length > 0 ? inTheWay : (job?.lectureIds ?? []);
  const silent = without.filter(transcribe.silent);
  const transcribing = outcome.kind === "needsTranscript" && without.length > 0 && without.every(transcribe.hearing);
  // The run stopped at a few of its lessons: the others can go now.
  const readyNow = inTheWay.length > 0 && outcome.kind !== "warnings" ? (job?.lectureIds ?? []).filter((id) => !inTheWay.includes(id)) : [];
  // Without audio there is nothing to transcribe: a file has to be added, on the lesson's page.
  const fix = outcome.fix === "transcribe" && silent.length > 0 ? "openLesson" : outcome.fix;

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
  const needsPreview = (message: string) => actions.ui.toast({ message, tone: "warning", ...(job?.batchId ? { action: { label: o.resume, run: () => void run("resume") } } : {}) });
  const noPreview = () => needsPreview(o.previewMissing);

  // The assistant panel opens beside the sheet's screen with the message prefilled; nothing is sent.
  const ask = (text: string) => {
    openAssistant(text);
    onClose();
  };

  /** Nothing is lost, so nothing is asked: their page has them, and the way back. */
  const decline = async (lectureIds: readonly string[]) => {
    setBusy(true);
    try {
      const path = await candidate();
      for (const lecture of lectureIds) await rpc.call("notes.decline", { lecture, ...(path ? { candidate: path } : {}) });
      await actions.library.refresh();
      actions.ui.toast({ message: o.declined(lectureIds.length), tone: "neutral" });
      if (lectureIds.length === waiting.length && isShown() && !outcome.place) onClose();
    } catch (error) {
      await actions.library.refresh();
      actions.ui.toast({ message: why(error, o.declineError), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  const run = async (action: OutcomeAction) => {
    switch (action) {
      case "undo":
        onUndo();
        return;
      case "openWord": {
        const word = courseWord(courseCode, { library, config, jobs: job ? [job] : [] });
        if (word.restorable) onRestore();
        else openWord(word);
        return;
      }
      case "resume": {
        const part = outcome.takenOut ?? (outcome.kind === "awaitingApproval" && said.length > 0 && waiting.length > 0 ? waiting : undefined);
        const params = job && (part ? putBackParams(job, part, jobs) : resumeParams(job));
        // Without the saved work by name only the plan can say that it is free.
        if (params && part && !params.resume) {
          onAsk({ kind: "resume", params, requests: 0 });
          return;
        }
        // Resuming after a lesson that came out short keeps it, and writes the others.
        if (params && outcome.kind === "partOnly") onAsk({ kind: "keep", params, kept: outcome.place?.at, requests: numbers.length - 1 });
        else if (params && mayCost(outcome)) onAsk({ kind: "resume", params, requests: outcome.place?.requests });
        else if (params) await onRun(params);
        return;
      }
      case "rewrite": {
        const params = job && rewriteParams(job, jobs);
        if (params) onAsk({ kind: "rewrite", params, requests: outcome.cost === "rewrite" ? outcome.place?.requests : null });
        return;
      }
      case "restoreWord":
        onRestore();
        return;
      case "findWord":
        // Choosing the folder again finds the Word that was moved.
        actions.ui.navigate({ name: "course", code: courseCode, tab: "files" });
        onClose();
        return;
      case "setup":
        onSetup();
        return;
      case "writeOthers": {
        const params = job && outcome.short && othersParams(job, outcome.short.missing, jobs);
        if (params) onAsk({ kind: "write", params });
        return;
      }
      case "replaceText": {
        const process = job && replaceTextParams(job);
        if (process) onAsk({ kind: "rewrite", params: { ...firstRun, regenerate: true }, reason: o.replaceReason, process });
        return;
      }
      case "openLesson": {
        const lectureId = (outcome.kind === "needsTranscript" ? silent[0] : undefined) ?? without[0];
        if (lectureId) actions.ui.navigate({ name: "lesson", id: lectureId });
        onClose();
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
          const lecture = job && (writtenBy(job)[0] ?? job.lectureIds?.[0]);
          if (!path || !lecture) {
            noPreview();
            return;
          }
          // Once, whatever the number of lessons: this Word has them all, and publishing changes
          // the file it was compared with, so the engine refuses it a second time.
          await runJob(rpc, "notes.publish", { lecture, candidate: path });
          const ended = store.getState().jobs.byId[job.jobId];
          const settled = ended && outcomeOf(ended)?.kind;
          if (isShown() && (settled === "completed" || settled === "warnings")) return; // The sheet says it.
          const approved = outcome.place ? outcome.place.written : numbers;
          completedToast({ actions, t, lessons: t.lesson.lessonsLabel(approved), count: approved.length, openWord: () => openWord(courseWord(courseCode, { library, config, jobs })) });
        } catch (error) {
          const refused = refusalOf(error)?.status;
          // The new pages meet the student's own edits: closing Word and trying again won't help,
          // and the run now shows why (settleApprovals).
          if (refusalCode(error) === "PREVIEW_OUTDATED") needsPreview(why(error, o.previewMissing));
          else if (refused !== "PERSONAL_CONTENT_CONFLICT" && refused !== "PARTIALLY_PUBLISHED") actions.ui.toast({ message: why(error, o.approveError), tone: "danger" });
        } finally {
          setBusy(false);
        }
        return;
      }
      case "decline":
        // An older run wrote its lessons in one answer: they go in the Word together, or stay out together.
        if (waiting.length > 1 && job?.chain) onDecline(waiting, (chosen) => void decline(chosen));
        else await decline(waiting);
        return;
      case "askAssistant":
        ask(outcome.kind === "conflict" || outcome.kind === "partial" ? t.assistant.handoff.personalContentConflict(courseLabel, separate.length > 0 ? t.lesson.lessonsLabel(separate.map((word) => word.lessonNumber)) : lessons) : t.assistant.handoff.needsReview(courseLabel, lessons));
        return;
      case "copyDetails": {
        const copied = job ? await copyText(jobDetails(job)) : false;
        actions.ui.toast({ message: copied ? o.copied : o.copyError, tone: copied ? "neutral" : "danger" });
        return;
      }
      case "transcribe": {
        // The sheet says first what it sends and what it costs.
        if (hearable) return onSetup();
        setBusy(true);
        // From here on it is what the plan says: this job's answer is already old.
        if (job) onSetup();
        await transcribe.start(without.filter((id) => !transcribe.hearing(id)));
        setBusy(false);
        return;
      }
    }
  };

  const kept = job ? numbersOf(leftOut(job)) : [];
  const again = (lectureId: string) => {
    const params = job && rewriteParams(job, jobs);
    if (params) onAsk({ kind: "rewrite", params: { ...params, lessons: numbersOf([lectureId]).join(",") } });
  };
  const words = outcomeWords(t, lang, outcome, { assistant, lessons: outcome.takenOut ? t.lesson.lessonsLabel(numbersOf(outcome.takenOut)) : lessons, count: outcome.takenOut?.length ?? count, points: warnings.length, separate: separate.length > 0, leftOut: kept.length > 0 ? { lessons: t.lesson.lessonsLabel(kept), count: kept.length } : null });
  const place = placeWords(t, lang, outcome, job ? numbersOf(lessonsOf(job)) : [], (number) => (library?.lessons ?? []).some((lesson) => lesson.course === courseCode && lesson.number === number && publishedNotes(lesson)?.inWord));
  // Only the last update of the course can be undone: offered here, it must be the one on screen.
  const undoable = outcome.others.includes("undo") && canUndo(notesSummary(courseCode, { library, config, backups: [], jobs }), numbers, job);

  const label: Record<OutcomeAction, string> = {
    openWord: o.openInWord,
    undo: o.undo,
    transcribe: hearable ? t.lesson.transcribeAndNotes : o.transcribeNow,
    resume: outcome.kind === "undone" ? o.putBack : outcome.kind === "earlierAnswer" ? o.useReady : outcome.kind === "notStarted" ? o.resumeAgain : outcome.kind === "partOnly" ? o.keepAndGoOn : o.resume,
    rewrite: outcome.kind === "partOnly" && outcome.others.includes("resume") ? o.rewriteAndGoOn : o.rewrite,
    openLesson: outcome.kind === "twoTexts" ? o.chooseText : outcome.kind === "notStarted" || outcome.kind === "warnings" ? t.lesson.generate.openLesson : o.addSource,
    replaceText: o.replaceText,
    setup: outcome.kind === "occupied" ? o.keepText : t.lesson.generate.startReady(readyNow.length),
    writeOthers: o.writeOthers(outcome.short?.missing.length ?? 0),
    restoreWord: o.restoreWord,
    findWord: o.findWord,
    signIn: o.signIn,
    settings: o.settings,
    openPreview: previewed ? o.openPreviewAgain : o.openPreview,
    approve: o.approve,
    decline: o.decline,
    askAssistant: outcome.kind === "conflict" || outcome.kind === "partial" ? o.askToMerge : o.askAssistant,
    copyDetails: o.copyDetails,
  };
  // After the preview, approving becomes the one primary action and the preview steps back.
  const approving = outcome.fix === "openPreview" && previewed;
  const primary = approving ? "approve" : fix;
  const others = approving ? (["openPreview"] as const) : [...outcome.others.filter((action) => action !== "undo" || undoable).flatMap((action): OutcomeAction[] => (action === "openPreview" && previewed ? ["openPreview", "approve"] : [action])), ...(readyNow.length > 0 && !outcome.others.includes("setup") ? (["setup"] as const) : [])];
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
        <Button key={action} variant="soft" icon={action === "undo" ? Undo2 : action === "rewrite" ? RefreshCw : undefined} disabled={starting || busy} onClick={() => void run(action)}>
          {label[action]}
        </Button>
      ))}
      {/* The yes and the no stay side by side when the preview goes on a line of its own. */}
      <div className={styles.answers}>
        {approving && outcome.others.includes("decline") && (
          <Button variant="soft" disabled={starting || busy} onClick={() => void run("decline")}>
            {o.decline}
          </Button>
        )}
        {primary && !(outcome.kind === "needsTranscript" && transcribing) && (
          <Button variant="primary" loading={busy || starting} onClick={() => void run(primary)}>
            {label[primary]}
          </Button>
        )}
      </div>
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
          {place && <p className={styles.outcomeDetail}>{place}</p>}
          {outcome.kind === "awaitingApproval" && said.length > 0 && waiting.length > 0 && <p className={styles.outcomeDetail}>{o.staysOut(t.lesson.lessonsLabel(numbersOf(said)), said.length)}</p>}
          {outcome.kind === "needsTranscript" && transcribing && <p className={styles.outcomeDetail}>{o.transcribing}</p>}
        </div>
      </div>
      {(job ? notComparedBy(job) : []).map((row) => (
        <Banner key={row.lectureId} tone="info" action={{ label: o.rewrite, onSelect: () => again(row.lectureId) }}>
          {count > 1 || kept.length > 0 ? `${t.lesson.lessonsLabel(numbersOf([row.lectureId]))}: ${notComparedWords(t, lang, row)}` : notComparedWords(t, lang, row)}
        </Banner>
      ))}
      {separate.length > 0 && (
        <div className={styles.separate}>
          {separate.map((word) => (
            <Button key={word.path} size="sm" variant="soft" icon={FileText} onClick={() => void openFile(word.path)}>
              {o.openNewNotes(t.lesson.lessonsLabel([word.lessonNumber]))}
            </Button>
          ))}
        </div>
      )}
      {(outcome.kind === "warnings" || (["partial", "incomplete", "partWritten"].includes(outcome.kind) && warnings.length > 0)) && (
        <ul className={styles.warnings}>
          {(warnings.length ? warnings : [o.lookCloser]).map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      {timeline && (
        <div className={styles.doneSteps}>
          <p className={styles.muted}>{t.lesson.generate.took(format.clock(timeline.totalSeconds))}</p>
          {/* The times of the stages are those of the last lesson only. */}
          {!job?.chain && <StageStepper label={t.lesson.generate.stagesLabel} stages={stages} current="done" timings={timeline.timings} now={now} />}
        </div>
      )}
    </div>
  );
  return { body, footer };
}
