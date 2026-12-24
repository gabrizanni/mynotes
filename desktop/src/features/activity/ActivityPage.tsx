import { AudioLines, CircleCheck, Clock, FileAudio, FilePen, ListX, Pause, Play, TriangleAlert, type LucideIcon } from "lucide-react";
import { useId, useMemo, useState, type ReactNode } from "react";

import { useNow } from "../../app/useNow";
import { Banner, Button, Card, Dialog, EmptyState, Icon, List, ListRow, Menu, PageHeader, Segmented, StatusChip } from "../../components";
import { useI18n, type Messages } from "../../i18n";
import type { Job } from "../../rpc";
import { roleProvider } from "../../rpc/courses";
import { routeToHash, shallowEqual, useActions, useAppState, type AppState } from "../../state";
import { troubleWords } from "../audioTrouble";
import { useWhy } from "../useWhy";
import { attempt, type ActionResult } from "../../state/result";
import type { Enqueued } from "../../state/slices/queue";
import { useCourseList } from "../courses/useCourseList";
import { jobLessonNumbers } from "../lesson/generate/model";
import { StopNotes } from "../lesson/generate/StopNotes";
import { assistantName } from "../lesson/platform";
import { requestImport } from "../library/importRequest";
import { deriveActivity, type ActivityLesson, type NotesRow, type QueueRow, type RowAction } from "./model";
import styles from "./Activity.module.css";

const select = (state: AppState) => ({
  queue: state.queue.status,
  queueLoad: state.queue.load,
  library: state.library.library,
  jobsById: state.jobs.byId,
  stages: state.jobs.stages,
  jobOrder: state.jobs.order,
});

const PARALLEL = ["1", "2", "3", "4"] as const;
/** A folder just connected can hold a year of recordings: one click must not start days of work unasked. */
const ASK_FROM = 3;
const READY_SHOWN = 20;

export function activityLessonLabel(t: Messages, lesson: ActivityLesson): string {
  if (lesson.courseName && lesson.lessonNumber) return t.common.courseLesson(lesson.courseName, lesson.lessonNumber);
  return lesson.courseName ?? lesson.title;
}

function actionLabel(t: Messages, action: RowAction, row: QueueRow): string {
  return action === "finish" && !row.archivePending ? t.activity.actions.recreateText : t.activity.actions[action];
}

function Section({ title, count, icon, children }: { title: string; count: number; icon: LucideIcon; children: ReactNode }) {
  const id = useId();
  return (
    <section className={styles.section} aria-labelledby={id}>
      <div className={styles.sectionHead}>
        <Icon icon={icon} size={20} className={styles.sectionIcon} />
        <h2 id={id} className={styles.sectionTitle}>
          {title}
        </h2>
        <span className={styles.count}>{count}</span>
      </div>
      <Card padding="none">
        <List>{children}</List>
      </Card>
    </section>
  );
}

function LiveElapsed({ startedAt, elapsedSeconds }: { startedAt: string | null; elapsedSeconds: number | null }) {
  const { t, format } = useI18n();
  const now = useNow(1000);
  // Older queue snapshots can report elapsed time without a start timestamp.
  const [sampledAt] = useState(now);
  if (!startedAt && elapsedSeconds === null) return null;
  const seconds = Math.max(0, Math.floor(startedAt
    ? (now.getTime() - Date.parse(startedAt)) / 1000
    : (elapsedSeconds ?? 0) + (now.getTime() - sampledAt.getTime()) / 1000));
  const minutes = Math.floor(seconds / 60) * 60;
  const duration = minutes ? `${format.minutes(minutes)} ${format.minutes(seconds % 60)}` : format.minutes(seconds);
  return <span className={styles.elapsed}> · {t.activity.live.elapsed(duration)}</span>;
}

function LiveJob({ stage, assistant, startedAt, elapsedSeconds = null, showSteps = false }: {
  stage: string | null;
  assistant?: string;
  startedAt: string | null;
  elapsedSeconds?: number | null;
  showSteps?: boolean;
}) {
  const { t } = useI18n();
  const live = t.activity.live;
  const transcribing = stage === "TRANSCRIBING";
  const buildingWord = stage === "BUILDING_WORD" || stage === "UPDATING_WORD";
  const message = transcribing ? live.transcribing
    : buildingWord ? live.word
    : stage === "GENERATING" && assistant ? live.writing(assistant)
    : live.checking;
  const step = buildingWord ? "word" : stage === "GENERATING" || stage === "PREPARING" ? "notes" : "transcription";

  return (
    <span className={styles.live}>
      <span>
        <span role="status">{message}</span>
        <LiveElapsed key={startedAt ?? elapsedSeconds} startedAt={startedAt} elapsedSeconds={elapsedSeconds} />
      </span>
      <span className={styles.liveTrack} aria-hidden="true" />
      {transcribing && <span className={styles.liveHint}>{live.transcriptionHint}</span>}
      {showSteps && (
        <span className={styles.steps} role="list">
          {(["transcription", "notes", "word"] as const).map((id, index) => (
            <span key={id} role="listitem" aria-current={id === step ? "step" : undefined}>
              {index > 0 && <span aria-hidden="true"> → </span>}
              {live.steps[id]}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

/** Activity (UX-SPEC §3): the transcription queue by section, plus notes jobs. */
export function ActivityPage() {
  const { t, format, lang } = useI18n();
  const actions = useActions();
  const why = useWhy();
  const now = useNow(30_000);
  const input = useAppState(select, shallowEqual);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [stopping, setStopping] = useState<string | null>(null);
  const [askingAll, setAskingAll] = useState(false);
  const [showAllReady, setShowAllReady] = useState(false);
  const assistant = useAppState((state) => assistantName(roleProvider(state.config.config, "notes")));

  const jobs = useMemo(() => input.jobOrder.map((id) => input.jobsById[id]).filter((job): job is Job => job !== undefined), [input.jobOrder, input.jobsById]);
  const courses = useCourseList();
  const model = useMemo(() => deriveActivity({ queue: input.queue, library: input.library, jobs, courses }), [input.queue, input.library, jobs, courses]);

  const run = async <T,>(key: string, task: () => Promise<ActionResult<T>>, success: string | ((value: T) => string)) => {
    // Each row waits for its own answer: another one's must not free this button.
    setBusy((keys) => new Set(keys).add(key));
    const result = await task();
    setBusy((keys) => new Set([...keys].filter((other) => other !== key)));
    if (result.ok) actions.ui.toast({ message: typeof success === "string" ? success : success(result.value), tone: "neutral" });
    else actions.ui.toast({ message: why(result, t.activity.failed), tone: "danger" });
  };
  const enqueued = ({ added, skipped }: Enqueued) => t.activity.done.enqueued(added, skipped);

  const togglePause = () =>
    void run("pause", () => actions.queue.setPaused(!model.paused), model.paused ? t.activity.done.resumed : t.activity.done.paused);
  const hold = (t.activity.holds as Readonly<Record<string, string>>)[model.hold ?? ""];
  const readyIds = model.readyToTranscribe.map((row) => row.recordingId);
  const transcribeAll = () => void run("all", () => actions.queue.enqueue(), enqueued);

  const queueRow = (row: QueueRow, extra?: ReactNode) => {
    const label = activityLessonLabel(t, row.lesson);
    let description: ReactNode;
    if (row.chip.status === "RUNNING") description = <LiveJob stage="TRANSCRIBING" startedAt={row.startedAt} elapsedSeconds={row.elapsedSeconds} />;
    else if (row.chip.status === "QUEUED") description = row.queuePosition ? t.activity.position(row.queuePosition) : t.activity.queued;
    else if (row.chip.status === "CANCELLING") description = t.activity.stopping;
    else if (row.reason) description = (row.reason !== "archive" && troubleWords(t, lang, row.trouble)) || t.activity.reasons[row.reason];
    else if (row.chip.status === "COMPLETED") description = row.elapsedSeconds ? t.activity.historyDone(format.minutes(row.elapsedSeconds)) : undefined; // The chip says it.
    else if (row.chip.status === "CANCELLED") description = t.activity.historyRemoved;
    else description = row.lesson.courseCode ? t.activity.readyBody : `${t.activity.noCourse} · ${t.activity.readyBody}`;
    const { primary, more } = row;
    const act = (action: RowAction) => {
      if (action === "finish") return void run(row.id, () => actions.queue.finishSaving(row.recordingId), row.archivePending ? t.activity.done.saved : t.activity.done.textRecreated);
      if (row.jobId) {
        const jobId = row.jobId;
        void run(row.id, () => actions.queue.jobAction(jobId, action), t.activity.done.action);
      }
    };
    return (
      <li key={row.id}>
        <ListRow
          title={label}
          description={description}
          meta={
            <>
              <StatusChip kind={row.chip.kind} status={row.chip.status} />
              {extra}
              {primary && (
                <Button size="sm" variant={primary === "remove" || primary === "cancel" ? "ghost" : "outline"} loading={busy.has(row.id)} onClick={() => act(primary)}>
                  {actionLabel(t, primary, row)}
                </Button>
              )}
              {more.length > 0 && (
                <Menu
                  trigger="icon"
                  size="sm"
                  align="end"
                  label={t.activity.actions.more(label)}
                  items={more.map((action) => ({ id: action, label: actionLabel(t, action, row), tone: action === "remove" ? "danger" : undefined, onSelect: () => act(action) }))}
                />
              )}
            </>
          }
        />
      </li>
    );
  };

  const stopNotes = (jobId: string) => void run(jobId, () => attempt(() => actions.jobs.cancel(jobId)), t.activity.notes.stopped);
  const notesRow = (row: NotesRow) => {
    const label = row.lessons.length > 0 ? row.lessons.map((lesson) => activityLessonLabel(t, lesson)).join(", ") : t.activity.notesJobs;
    const stageStartedAt = input.stages[row.jobId]?.at(-1)?.startedAt ?? row.startedAt;
    const when = row.running ? (
      <>
        <LiveJob stage={row.stage} assistant={assistant} startedAt={stageStartedAt} showSteps={row.isLessonProcess} />
        {row.chain && <span>{t.lesson.lessonsLabel(jobLessonNumbers({ lectureIds: [row.chain.lectureId] }))}: {row.chain.position}/{row.chain.total}</span>}
      </>
    ) : t.activity.notes.finished(format.relative(new Date(row.finishedAt ?? row.startedAt), now));
    const lectureId = row.stoppedAt ?? row.lessons[0]?.lectureId ?? null;
    return (
      <li key={row.jobId}>
        <ListRow
          title={label}
          description={when}
          meta={
            <>
              <StatusChip kind={row.chip.kind} status={row.chip.status} />
              {row.running ? (
                <Button size="sm" variant="ghost" loading={busy.has(row.jobId)} onClick={() => (row.stage === "GENERATING" ? setStopping(row.jobId) : stopNotes(row.jobId))}>
                  {t.activity.notes.stop}
                </Button>
              ) : (
                lectureId && (
                  <a className={styles.rowLink} href={routeToHash({ name: "lesson", id: lectureId })}>
                    {t.activity.notes.open}
                  </a>
                )
              )}
            </>
          }
        />
      </li>
    );
  };

  // What works now is in one place, whether the queue or a lesson started it.
  const running = model.notes.filter((row) => row.running);
  const finished = model.notes.filter((row) => !row.running);
  const workingNow = model.inProgress.length + running.length;
  const nowSection = workingNow > 0 && (
    <Section title={t.activity.inProgress} count={workingNow} icon={AudioLines}>
      {running.map(notesRow)}
      {model.inProgress.map((row) => queueRow(row))}
    </Section>
  );
  const notesSection = finished.length > 0 && (
    <Section title={t.activity.notesJobs} count={finished.length} icon={FilePen}>
      {finished.map(notesRow)}
    </Section>
  );

  const stopDialog = (
    <StopNotes
      open={stopping !== null && model.notes.some((row) => row.jobId === stopping && row.running && row.stage === "GENERATING")}
      assistant={assistant}
      onClose={() => setStopping(null)}
      onStop={() => {
        if (stopping) stopNotes(stopping);
        setStopping(null);
      }}
    />
  );

  const subtitle = model.ready || model.transcribing + model.writing + model.otherActive > 0
    ? t.activity.summary({ ...model, toCheck: model.toCheck.length })
    : undefined;
  const header = <PageHeader title={t.activity.title} subtitle={subtitle} />;

  if (!model.ready) {
    return (
      <>
        {header}
        {input.queueLoad.status === "error" ? (
          <Banner tone="danger" action={{ label: t.common.retry, onSelect: () => void actions.queue.refresh() }}>
            {t.activity.loadError}
          </Banner>
        ) : (
          <div className={styles.skeleton} aria-busy="true" aria-label={t.common.loading} />
        )}
        {nowSection}
        {notesSection}
        {stopDialog}
      </>
    );
  }

  // Pause and how many at once are about the queue: with nothing to transcribe they would only be in the way.
  const queueInUse = model.paused || model.inProgress.length + readyIds.length > 0;
  const nothing = model.inProgress.length + model.readyToTranscribe.length + model.toCheck.length + model.history.length + model.notes.length === 0;

  return (
    <>
      {header}
      <div className={styles.page}>
        {queueInUse && <section className={styles.controls} aria-label={t.activity.controls}>
          <div className={styles.controlsGroup}>
            <Button variant="outline" icon={model.paused ? Play : Pause} loading={busy.has("pause")} onClick={togglePause}>
              {model.paused ? t.activity.resumeAll : t.activity.pauseAll}
            </Button>
            <div className={styles.parallel} title={t.activity.atTheSameTimeHint}>
              <span className={styles.parallelLabel} aria-hidden="true">
                {t.activity.atTheSameTime}
              </span>
              <Segmented
                label={t.activity.atTheSameTime}
                hideLabel
                value={String(model.parallel) as (typeof PARALLEL)[number]}
                options={PARALLEL.map((value) => ({ value, label: value }))}
                onChange={(value) => void run("parallel", () => actions.queue.setParallel(Number(value)), t.activity.done.parallel(Number(value)))}
              />
            </div>
          </div>
          <div className={styles.controlsGroup}>
            {model.waiting > 0 && <Button variant="ghost" icon={ListX} loading={busy.has("clear")} onClick={() => void run("clear", () => actions.queue.clearWaiting(), t.activity.done.cleared)}>
              {t.activity.clearWaiting}
            </Button>}
            {readyIds.length > 0 && <Button
              variant="primary"
              icon={AudioLines}
              loading={busy.has("all")}
              onClick={() => (readyIds.length > ASK_FROM ? setAskingAll(true) : transcribeAll())}
            >
              {t.activity.transcribeAll(readyIds.length)}
            </Button>}
          </div>
        </section>}

        {model.paused && (
          <Banner tone="warning">
            <strong className={styles.bannerStrong}>{t.activity.paused(model.waiting, model.finishing)}</strong> {t.activity.pausedBody}
          </Banner>
        )}
        {hold && <Banner tone="warning">{hold}</Banner>}

        {nothing && (
          <div className={styles.emptyCard}>
            <EmptyState
              icon={FileAudio}
              title={t.activity.empty}
              body={t.activity.emptyBody}
              align="start"
              action={
                <Button
                  variant="soft"
                  onClick={() => {
                    requestImport();
                    actions.ui.navigate({ name: "library", course: null, q: "", unassigned: false });
                  }}
                >
                  {t.activity.importAudio}
                </Button>
              }
            />
          </div>
        )}

        {nowSection}
        {model.toCheck.length > 0 && (
          <Section title={t.activity.toCheck} count={model.toCheck.length} icon={TriangleAlert}>
            {model.toCheck.map((row) => queueRow(row))}
          </Section>
        )}
        {model.readyToTranscribe.length > 0 && (
          <Section title={t.activity.readyToTranscribe} count={model.readyToTranscribe.length} icon={Clock}>
            {(showAllReady ? model.readyToTranscribe : model.readyToTranscribe.slice(0, READY_SHOWN)).map((row) =>
              queueRow(
                row,
                <Button size="sm" variant="outline" loading={busy.has(row.id)} onClick={() => void run(row.id, () => actions.queue.enqueue([row.recordingId]), enqueued)}>
                  {t.activity.actions.transcribe}
                </Button>,
              ),
            )}
            {!showAllReady && model.readyToTranscribe.length > READY_SHOWN && (
              <li className={styles.showAll}>
                <Button size="sm" variant="ghost" onClick={() => setShowAllReady(true)}>
                  {t.activity.showAll(model.readyToTranscribe.length)}
                </Button>
              </li>
            )}
          </Section>
        )}
        {notesSection}
        {model.history.length > 0 && (
          <Section title={t.activity.history} count={model.history.length} icon={CircleCheck}>
            {model.history.map((row) => queueRow(row))}
          </Section>
        )}
      </div>
      {stopDialog}
      <Dialog
        open={askingAll}
        role="alertdialog"
        onClose={() => setAskingAll(false)}
        title={t.activity.askAll.title(readyIds.length)}
        description={t.activity.askAll.body}
        footer={
          <>
            <Button variant="ghost" onClick={() => setAskingAll(false)}>
              {t.common.cancel}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setAskingAll(false);
                transcribeAll();
              }}
            >
              {t.activity.transcribeAll(readyIds.length)}
            </Button>
          </>
        }
      />
    </>
  );
}
