import { AudioLines, CircleAlert, CircleDashed, Clock, EyeOff, FilePen, FileText, LibraryBig, Mic } from "lucide-react";
import { useEffect, useMemo, useReducer, useRef, useState, type RefObject } from "react";

import { useNow } from "../../app/useNow";
import { Banner, Button, Card, ChoiceList, EmptyState, Icon, PageHeader, StatusChip } from "../../components";
import { useI18n } from "../../i18n";
import type { Job, LibraryRecording, QueueStatus } from "../../rpc";
import { roleProvider } from "../../rpc/courses";
import { heardSince } from "../../rpc/jobs";
import { backendDate, needsAnotherFile, notesRecordStamp, recordingFile } from "../../rpc/lessons";
import { routeToHash, shallowEqual, useActions, useAppState, useRpc, type AppState } from "../../state";
import type { StageTiming } from "../../state/slices/jobs";
import { troubleWords } from "../audioTrouble";
import { LiveJob } from "../live";
import { useWhy } from "../useWhy";
import type { Route } from "../../state/routes";
import { courseRecord, lessonAttachments, notesSummary, profileDraft } from "../courses/model";
import { AbsentAudio, FailedRecording, LostAudio } from "./AbsentAudio";
import { AudioPlayer } from "./AudioPlayer";
import { GenerateSheet } from "./generate/GenerateSheet";
import { gatheredFiles } from "./generate/model";
import { outdatedWords } from "./generate/texts";
import { useTranscribeOnly, useTranscribeParts } from "./generate/useTranscribe";
import { EditDialog, LessonActions } from "./LessonActions";
import { LessonRail, type Materials } from "./LessonRail";
import { LinkRecording } from "./LinkRecording";
import { canProcess, deriveLesson, initialPlayer, isInCloud, isLocal, keyBelongsToControl, ownTitle, parseTranscript, playerKey, playerReducer, type LessonDetail } from "./model";
import { NewAudio } from "./NewAudio";
import { assistantName } from "./platform";
import { RestoreLesson } from "./RestoreLesson";
import { ReviewSources } from "./ReviewSources";
import { SetAside } from "./SetAside";
import { TranscriptPanel, type TranscriptHandle } from "./TranscriptPanel";
import { useOpenFile } from "./useOpenFile";
import { useRpcData } from "./useRpcData";
import styles from "./Lesson.module.css";

const selectInput = (state: AppState) => ({
  library: state.library.library,
  libraryLoad: state.library.load,
  queue: state.queue.status,
  dashboard: state.capture.dashboard,
  config: state.config.config,
  jobsById: state.jobs.byId,
  jobOrder: state.jobs.order,
  stages: state.jobs.stages,
});

const EMPTY: never[] = [];

/**
 * Lesson detail (UX-SPEC §3): header with chips and the ⋯ menu, audio player, searchable
 * transcript with timestamps that seek, and the right rail with the one primary action.
 */
export function LessonPage({ route }: { route: Extract<Route, { name: "lesson" }> }) {
  const { t, format } = useI18n();
  const actions = useActions();
  const why = useWhy();
  const rpc = useRpc();
  const now = useNow(1000);
  // The lesson itself changes with the clock only when it ends: no need to derive it every second.
  const clock = useNow();
  const state = useAppState(selectInput, shallowEqual);
  const input = useMemo(() => ({ ...state, now: clock }), [state, clock]);
  const jobs = useMemo(() => input.jobOrder.map((id) => input.jobsById[id]).filter((job): job is Job => job !== undefined), [input.jobOrder, input.jobsById]);
  const history = useRpcData("notes.history", {}, "all", useMemo(() => notesRecordStamp(state.library), [state.library]));
  const backups = history.status === "ready" ? history.data.data : EMPTY;

  const base = useMemo(() => deriveLesson(route.id, { ...input, jobs }), [route.id, input, jobs]);
  const inNotes = base?.courseCode && base.number !== null ? notesSummary(base.courseCode, { library: input.library, config: input.config, backups, jobs }).lessons.includes(base.number) : false;
  const lesson = useMemo(() => (inNotes ? deriveLesson(route.id, { ...input, jobs }, true) : base), [inNotes, base, route.id, input, jobs]);

  const [sheet, setSheet] = useState<{ open: boolean; jobId: string | null; rewrite?: boolean }>({ open: false, jobId: null });
  const [player, dispatch] = useReducer(playerReducer, initialPlayer(lesson?.recording?.duration ?? 0));
  useEffect(() => dispatch({ type: "duration", duration: lesson?.recording?.duration ?? 0 }), [lesson?.recording?.duration]);
  const transcriptRef = useRef<TranscriptHandle>(null);

  const [numbering, setNumbering] = useState(false);

  const transcriptSource = lesson?.state === "ready" ? lesson.transcriptSource : null;
  const transcript = useRpcData("library.transcript", transcriptSource, `${route.id}:${lesson?.transcriptId ?? ""}:${JSON.stringify(transcriptSource)}`);
  const plan = useRpcData(
    "notes.plan",
    lesson?.state === "ready" && !lesson.notesBlock && lesson.courseCode && lesson.number !== null ? { course: lesson.courseCode, lessons: String(lesson.number) } : null,
    `${route.id}:${lesson?.state ?? ""}:${lesson?.notesBlock?.kind ?? ""}`,
  );

  const course = courseRecord(input.config, lesson?.courseCode ?? "");
  const materials: Materials = useMemo(() => {
    const gathered = plan.status === "ready" ? gatheredFiles(plan.data.data, input.library, lesson?.lectureId ?? "") : null;
    const pinned = lessonAttachments(course).filter((item) => item.lectureId === lesson?.lectureId).map((item) => item.path.split(/[\\/]/).pop() ?? item.path);
    return { files: [...new Set([...pinned, ...(gathered ?? [])])], gathered: gathered !== null };
  }, [plan, course, input.library, lesson?.lectureId]);

  // Space / ← / → drive the player, ⌘F / Ctrl+F searches the transcript (UX-SPEC §3).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === "f" && !event.altKey && !event.shiftKey) {
        if (!transcriptRef.current) return;
        event.preventDefault();
        transcriptRef.current.focusSearch();
        return;
      }
      if (mod || event.altKey || keyBelongsToControl(event.target, event.key)) return;
      const action = playerKey(event.key);
      if (!action || !lesson?.recording || !isLocal(lesson.recording)) return;
      event.preventDefault();
      dispatch(action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lesson?.recording]);

  const { openFile, openWord } = useOpenFile();

  const [starting, setStarting] = useState(false);
  const transcribeOnly = useTranscribeOnly();
  const transcribeParts = useTranscribeParts();
  /** The page on screen, for what ends after the student has left it. */
  const onScreen = useRef<string | null>(route.id);
  useEffect(() => {
    onScreen.current = route.id;
    return () => {
      onScreen.current = null;
    };
  }, [route.id]);
  const transcribe = async () => {
    if (!lesson || starting) return;
    setStarting(true);
    await transcribeOnly(lesson, () => onScreen.current === route.id);
    setStarting(false);
  };

  /** One lesson in several recordings: all of them are heard. */
  const transcribeAll = async (recordings: readonly LibraryRecording[]) => {
    if (starting) return;
    setStarting(true);
    await transcribeParts(recordings);
    setStarting(false);
  };

  const takeBack = async (recording: LibraryRecording) => {
    if (starting) return;
    setStarting(true);
    const result = await actions.library.leaveOut(recording.id, false);
    setStarting(false);
    actions.ui.toast(result.ok ? { message: t.lesson.audio.takenBack(recordingFile(recording)), tone: "success" } : { message: why(result, t.lesson.audio.error), tone: "danger" });
  };

  /** One of several: from here on the page is that of a lesson with one recording. */
  const choose = async (recording: LibraryRecording) => {
    if (starting) return;
    setStarting(true);
    try {
      await rpc.call("library.preferAudio", { recordingId: recording.id });
      await actions.library.refresh();
    } catch (error) {
      actions.ui.toast({ message: why(error, t.lesson.player.switchError), tone: "danger" });
    } finally {
      setStarting(false);
    }
  };

  const useForTranscription = async (recording: LibraryRecording) => {
    try {
      await rpc.call("library.preferAudio", { recordingId: recording.id });
      await actions.library.refresh();
      actions.ui.toast({ message: t.lesson.player.switched, tone: "neutral" });
    } catch (error) {
      actions.ui.toast({ message: why(error, t.lesson.player.switchError), tone: "danger" });
    }
  };

  if (!lesson) {
    // Written from a TXT a moment ago, or with an older engine: not in the library, but there is a Word.
    const written = jobs.find((job) => job.word && (job.lectureIds ?? []).includes(route.id));
    const loading = input.libraryLoad.status === "loading" || input.libraryLoad.status === "idle";
    return (
      <>
        <PageHeader title={t.lesson.title} />
        {input.libraryLoad.status === "error" ? (
          <Banner tone="danger" action={{ label: t.common.retry, onSelect: () => void actions.library.refresh() }}>
            {t.lesson.loadError}
          </Banner>
        ) : loading ? (
          <div className={styles.skeleton} aria-busy="true" aria-label={t.common.loading}>
            <div className={styles.skeletonBlock} />
          </div>
        ) : written ? (
          <EmptyState
            icon={FileText}
            title={t.lesson.onlyNotes}
            action={
              <Button variant="primary" icon={FileText} onClick={() => openWord({ path: written.word ?? null, missing: false })}>
                {t.courses.openInWord}
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={LibraryBig}
            title={t.lesson.notFound}
            action={
              <Button variant="soft" onClick={() => actions.ui.navigate({ name: "library", course: null, q: "", unassigned: false })}>
                {t.lesson.notFoundAction}
              </Button>
            }
          />
        )}
      </>
    );
  }

  const title = lesson.number !== null ? t.common.lesson(lesson.number) : lesson.title;
  const subject = lesson.number !== null ? ownTitle(lesson) : null;
  const removed = lesson.state === "removed";
  const { transcriptPath } = lesson;
  const assistant = assistantName(roleProvider(input.config, "notes"));
  const showJob = (job: Job) => setSheet({ open: true, jobId: job.jobId });

  return (
    <>
      <PageHeader
        title={title}
        subtitle={
          <span className={styles.subtitle}>
            {lesson.courseCode ? (
              <a className={styles.courseLink} href={routeToHash({ name: "course", code: lesson.courseCode, tab: "lessons" })}>
                {lesson.courseName}
              </a>
            ) : (
              <span>{lesson.courseName}</span>
            )}
            {subject && (
              <>
                <span aria-hidden="true">·</span>
                <span>{subject}</span>
              </>
            )}
            {lesson.startsAt && (
              <>
                <span aria-hidden="true">·</span>
                <span>{format.dayLong(lesson.startsAt)}</span>
              </>
            )}
          </span>
        }
        actions={removed ? undefined : <LessonActions lesson={lesson} />}
      />
      <ul role="list" className={styles.chips} aria-label={t.lesson.statusLabel}>
        {[lesson.chips.recording, lesson.chips.transcript, lesson.chips.notes].map(
          (chip) =>
            chip && (
              <li key={chip.kind}>
                <StatusChip kind={chip.kind} status={chip.status} />
              </li>
            ),
        )}
      </ul>

      <div className={styles.layout}>
        <div className={styles.main}>
          {lesson.setAside && lesson.registryId && !removed && <SetAside key={`${lesson.id}:${lesson.setAside}`} registryId={lesson.registryId} mark={lesson.setAside} waiting={["notTranscribed", "transcriptProblem", "chooseSource"].includes(lesson.state)} noAudio={lesson.state === "noAudio"} />}
          {lesson.notesBlock && !removed && <ReviewSources key={lesson.id} lesson={lesson} block={lesson.notesBlock} primary={lesson.state === "ready"} onOpen={(path) => void openFile(path)} />}
          {lesson.recording && isInCloud(lesson.recording) && !removed && <AbsentAudio key={lesson.recording.id} recording={lesson.recording} primary={lesson.state === "inCloud"} />}
          {lesson.unheard.inCloud.map((recording) => recording.id !== lesson.recording?.id && <AbsentAudio key={recording.id} recording={recording} primary={false} />)}
          {lesson.lostAudio && !removed && <LostAudio key={lesson.lostAudio} lesson={lesson} recordingId={lesson.lostAudio} />}
          <NewAudio key={`new:${lesson.id}`} lesson={lesson} />
          {lesson.recording && isLocal(lesson.recording) && (
            <AudioPlayer
              recording={lesson.recording}
              alternatives={lesson.state === "chooseSource" || removed ? [] : lesson.recordings.filter((recording) => recording.id !== lesson.recording?.id && isLocal(recording))}
              state={player}
              dispatch={dispatch}
              onUseForTranscription={(recording) => void useForTranscription(recording)}
            />
          )}
          <MainState
            lesson={lesson}
            transcriptRef={transcriptRef}
            transcript={transcript}
            position={player.position}
            onSeek={(to) => dispatch({ type: "seek", to })}
            starting={starting}
            queue={input.queue}
            history={lesson.transcriptionJob ? (input.stages[lesson.transcriptionJob.jobId] ?? EMPTY) : EMPTY}
            assistant={assistant}
            onTranscribe={() => void transcribe()}
            onProcess={canProcess(lesson) ? () => setSheet({ open: true, jobId: null }) : null}
            onChoose={(recording) => void choose(recording)}
            onParts={(recordings) => void transcribeAll(recordings)}
            onTakeBack={(recording) => void takeBack(recording)}
            onRecheck={() => void actions.library.refresh()}
            onEngine={() => actions.ui.navigate({ name: "settings", section: "transcription" })}
            onOpenFull={transcriptPath ? () => void openFile(transcriptPath) : null}
            onNumber={lesson.number === null && lesson.courseCode && lesson.registryId ? () => setNumbering(true) : null}
            onCourseLanguage={() => lesson.courseCode && actions.ui.navigate({ name: "course", code: lesson.courseCode, tab: "profile" })}
          />
        </div>
        {!removed && (
          <LessonRail
            lesson={lesson}
            history={lesson.notes.job ? (input.stages[lesson.notes.job.jobId] ?? EMPTY) : EMPTY}
            materials={materials}
            now={now}
            assistant={assistant}
            onGenerate={() => (lesson.lectureId ? setSheet({ open: true, jobId: null }) : actions.ui.toast({ message: t.lesson.generate.needsNumber, tone: "warning" }))}
            onWriteAgain={() => setSheet({ open: true, jobId: null, rewrite: true })}
            onShowJob={showJob}
            onOpenWord={() => openWord(lesson.notes.word)}
          />
        )}
      </div>

      {numbering && lesson.registryId && <EditDialog lesson={lesson} registryId={lesson.registryId} onClose={() => setNumbering(false)} />}
      {lesson.courseCode && lesson.lectureId && !removed && (
        <GenerateSheet
          open={sheet.open}
          onClose={() => setSheet((value) => ({ ...value, open: false }))}
          courseCode={lesson.courseCode}
          lectureIds={[lesson.lectureId]}
          initialJobId={sheet.jobId}
          rewrite={sheet.rewrite}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------

interface MainStateProps {
  lesson: LessonDetail;
  transcriptRef: RefObject<TranscriptHandle | null>;
  transcript: ReturnType<typeof useRpcData<"library.transcript">>;
  position: number;
  onSeek: (seconds: number) => void;
  /** The transcription was asked for, and has not answered yet. */
  starting: boolean;
  queue: QueueStatus | null;
  /** The stages of the job that is hearing it. */
  history: readonly StageTiming[];
  assistant: string;
  onTranscribe: () => void;
  /** Transcribes and writes the notes in one job; null when this lesson can only be transcribed. */
  onProcess: (() => void) | null;
  /** Uses this recording, of several. */
  onChoose: (recording: LibraryRecording) => void;
  /** Reads the library again: the audio could not be used yet. */
  onRecheck: () => void;
  /** All of them: they are the parts of one lesson. */
  onParts: (recordings: readonly LibraryRecording[]) => void;
  /** Uses again a recording the student had left out. */
  onTakeBack: (recording: LibraryRecording) => void;
  onEngine: () => void;
  onOpenFull: (() => void) | null;
  /** Opens Edit lesson, for a lesson that still needs its number. */
  onNumber: (() => void) | null;
  /** Opens the profile of the course, where the language of the lectures is. */
  onCourseLanguage: () => void;
}

function MainState({ lesson, transcriptRef, transcript, position, onSeek, starting, queue, history, assistant, onTranscribe, onProcess, onChoose, onRecheck, onParts, onTakeBack, onEngine, onOpenFull, onNumber, onCourseLanguage }: MainStateProps) {
  const { t, format, lang } = useI18n();
  const text = transcript.status === "ready" ? transcript.data.data.text : null;
  const other = transcript.status === "ready" ? transcript.data.data.other_language : undefined;
  // Said once: over the transcript, not in it too.
  const segments = useMemo(() => (text === null ? [] : parseTranscript(text).filter((segment) => segment.text !== other?.message)), [text, other?.message]);
  const course = useAppState((state) => courseRecord(state.config.config, lesson.courseCode ?? ""), shallowEqual);
  const s = t.lesson.states;
  const outdated = outdatedWords(t, lang, lesson);
  const [choice, setChoice] = useState(lesson.recording?.id ?? "");
  useEffect(() => setChoice(lesson.recording?.id ?? ""), [lesson.recording?.id]);

  switch (lesson.state) {
    case "removed":
      return (
        <Card as="section" aria-label={t.lesson.removed.title} className={styles.chooseCard}>
          <div className={styles.removedHead}>
            <span className={styles.stateIcon} aria-hidden="true">
              <Icon icon={EyeOff} size={20} />
            </span>
            <div className={styles.stateText}>
              <p className={styles.stateTitle}>{t.lesson.removed.title}</p>
              <p className={styles.muted}>{t.lesson.removed.body}</p>
            </div>
          </div>
          {lesson.registryId && <RestoreLesson registryId={lesson.registryId} variant="primary" />}
        </Card>
      );
    case "ready":
      if (!lesson.transcriptSource) {
        return (
          <Card as="section" aria-label={s.fileOnlyTitle} className={styles.chooseCard}>
            <div className={styles.removedHead}>
              <span className={styles.stateIcon} aria-hidden="true">
                <Icon icon={FileText} size={20} />
              </span>
              <div className={styles.stateText}>
                <p className={styles.stateTitle}>{s.fileOnlyTitle}</p>
                <p className={styles.muted}>{onNumber ? s.fileOnlyNumber : s.fileOnlyBody}</p>
              </div>
            </div>
            <div className={styles.stateActions}>
              {onOpenFull && (
                <Button variant={onNumber ? "ghost" : "soft"} onClick={onOpenFull}>
                  {t.lesson.openFullText}
                </Button>
              )}
              {onNumber && (
                <Button variant="soft" onClick={onNumber}>
                  {s.fileOnlyAddNumber}
                </Button>
              )}
            </div>
          </Card>
        );
      }
      return (
        <>
          {other && course && profileDraft(course).lectureLanguage !== other.language && (
            <Banner tone="info" action={{ label: s.otherLanguageAction, onSelect: onCourseLanguage }}>
              {lang === "it" ? other.message : s.otherLanguage(new Intl.DisplayNames([lang], { type: "language" }).of(other.language) ?? other.language)}
            </Banner>
          )}
          <TranscriptPanel
            ref={transcriptRef}
            status={transcript.status}
            segments={segments}
            truncated={transcript.status === "ready" && transcript.data.data.truncated}
            position={position}
            onSeek={onSeek}
            onRetry={transcript.reload}
            onOpenFull={onOpenFull}
          />
        </>
      );
    case "onlyNotes":
      // They are to be written again, and there is nothing here to write them from.
      if (outdated) return <LinkRecording lesson={lesson} title={s.noAudioTitle} body={outdated} />;
      return (
        <Card as="section" aria-label={t.lesson.onlyNotes} className={styles.stateCard}>
          <span className={styles.stateIcon} aria-hidden="true">
            <Icon icon={FileText} size={20} />
          </span>
          <div className={styles.stateText}>
            <p className={styles.stateTitle}>{t.lesson.onlyNotes}</p>
            <p className={styles.muted}>{s.onlyNotesBody}</p>
          </div>
        </Card>
      );
    case "inCloud":
      return null; // AbsentAudio, where the player would be, says it all.
    case "lostAudio":
      return <LinkRecording lesson={lesson} title={s.lostAudioTitle} body={s.noAudioBody} />;
    case "recording": {
      const title = lesson.chips.recording?.status === "EXPORTING" ? t.capture.saving : s.recordingTitle;
      return (
        <Card as="section" aria-label={title} className={styles.stateCard}>
          <span className={styles.stateIcon} aria-hidden="true">
            <Icon icon={Mic} size={20} />
          </span>
          <div className={styles.stateText}>
            <p className={styles.stateTitle}>{title}</p>
            <p className={styles.muted}>{lesson.chips.recording?.status === "MIC_WAITING" ? s.recordingWaits : s.recordingBody}</p>
          </div>
        </Card>
      );
    }
    case "noAudio": {
      if (lesson.setAside === "cancelled") return null;
      const ahead = lesson.chips.recording?.status === "SCHEDULED";
      return (
        <>
          {lesson.failed && <FailedRecording key={lesson.failed.id} attempt={lesson.failed} />}
          <LinkRecording lesson={lesson} title={ahead ? s.aheadTitle : s.noAudioTitle} body={ahead ? s.aheadBody : s.noAudioBody} />
        </>
      );
    }
    case "transcribing": {
      const { transcription: queued, transcriptionJob: job } = lesson;
      if (!job && queued && queued.status !== "RUNNING") return <Queued status={queued.status} position={queued.queue_position ?? null} queue={queue} />;
      return (
        <Card as="section" aria-label={s.transcribingTitle} className={styles.stateCard}>
          <span className={styles.stateIcon} aria-hidden="true">
            <Icon icon={AudioLines} size={20} />
          </span>
          <div className={styles.stateText}>
            {job ? (
              <LiveJob stage={job.kind === "transcription" ? "TRANSCRIBING" : (job.stage ?? null)} assistant={assistant} startedAt={history.at(-1)?.startedAt ?? job.startedAt} showSteps={job.kind === "lesson"} />
            ) : (
              <LiveJob stage="TRANSCRIBING" startedAt={queued && heardSince(queued)} elapsedSeconds={queued?.elapsed_seconds ?? null} />
            )}
          </div>
        </Card>
      );
    }
    case "chooseSource": {
      if (lesson.setAside) return null;
      const parts = lesson.recordings.filter((recording) => isLocal(recording) && !recording.source_excluded);
      return (
        <Card as="section" aria-label={s.chooseTitle} className={styles.chooseCard}>
          <ChoiceList
            label={s.chooseTitle}
            value={choice}
            onChange={setChoice}
            choices={parts.map((recording) => {
              const recorded = backendDate(recording.recorded_at);
              return {
                value: recording.id,
                label: recording.title,
                description: recorded ? `${format.dayShort(recorded)} · ${format.time(recorded)} · ${t.lesson.rail.origin(recording.origin ?? "")}` : undefined,
                meta: format.clock(recording.duration ?? 0),
              };
            })}
          />
          <p className={styles.muted}>{s.chooseBody}</p>
          <div className={styles.stateActions}>
            <Button variant="soft" disabled={starting} onClick={() => onParts(parts)}>
              {s.transcribeParts}
            </Button>
            <Button
              variant="primary"
              loading={starting}
              onClick={() => {
                const chosen = parts.find((recording) => recording.id === choice);
                if (chosen) onChoose(chosen);
              }}
            >
              {s.useThis}
            </Button>
          </div>
        </Card>
      );
    }
    case "transcriptProblem":
    case "notTranscribed": {
      if (lesson.setAside) return null; // SetAside says why, and undoes it.
      const { recording } = lesson;
      if (lesson.leftOut && recording) {
        return (
          <Card as="section" aria-label={s.leftOutTitle} className={styles.stateCard}>
            <span className={styles.stateIcon} aria-hidden="true">
              <Icon icon={CircleDashed} size={20} />
            </span>
            <div className={styles.stateText}>
              <p className={styles.stateTitle}>{s.leftOutTitle}</p>
              <p className={styles.muted}>{s.leftOutBody}</p>
            </div>
            <Button variant="primary" loading={starting} onClick={() => onTakeBack(recording)}>
              {t.lesson.audio.takeBack}
            </Button>
          </Card>
        );
      }
      const problem = lesson.state === "transcriptProblem";
      const why = troubleWords(t, lang, lesson.trouble);
      // Trying again with the same file is useless: another one is.
      if (needsAnotherFile(lesson.trouble)) return <LinkRecording lesson={lesson} title={s.problemTitle} body={why ?? s.noAudioBody} />;
      // Not usable yet: the engine would refuse it.
      const waiting = !problem && lesson.trouble !== null;
      const title = !problem ? s.notTranscribedTitle : why ? s.failedTitle : s.problemTitle;
      return (
        <Card as="section" aria-label={title} className={styles.chooseCard}>
          <div className={styles.removedHead}>
            <span className={problem ? styles.stateIconWarning : styles.stateIcon} aria-hidden="true">
              <Icon icon={problem ? CircleAlert : AudioLines} size={20} />
            </span>
            <div className={styles.stateText}>
              <p className={styles.stateTitle}>{title}</p>
              <p className={styles.muted}>{why ?? (problem ? s.problemBody : onProcess ? s.processBody : s.notTranscribedBody)}</p>
            </div>
          </div>
          <div className={styles.stateActions}>
            {lesson.trouble?.code === "ENGINE_MISSING" && (
              <Button variant="soft" onClick={onEngine}>
                {t.lesson.outcome.settings}
              </Button>
            )}
            <Button variant={waiting || onProcess ? "soft" : "primary"} loading={starting} onClick={() => (waiting ? onRecheck() : onTranscribe())}>
              {waiting ? t.lesson.generate.checkFiles : problem ? s.transcribeAgain : onProcess ? s.transcribeOnly : s.transcribeNow}
            </Button>
            {onProcess && (
              <Button variant="primary" icon={FilePen} disabled={starting} onClick={onProcess}>
                {t.lesson.transcribeAndNotes}
              </Button>
            )}
          </div>
        </Card>
      );
    }
  }
}

/** In the queue, and why it has not started: a queue in pause waits for the student. */
function Queued({ status, position, queue }: { status: string; position: number | null; queue: QueueStatus | null }) {
  const { t } = useI18n();
  const actions = useActions();
  const s = t.lesson.states;
  const paused = queue?.paused === true && status === "QUEUED";
  const hold = (t.activity.holds as Readonly<Record<string, string>>)[queue?.wait_code ?? ""];
  const body = status === "CANCELLING" ? t.activity.stopping : status === "WAITING" ? t.activity.reasons.waiting : paused ? s.queuedPaused : (hold ?? (position === 1 ? s.queuedNext : s.queuedBody));
  return (
    <Card as="section" aria-label={s.queuedTitle} className={styles.stateCard}>
      <span className={styles.stateIcon} aria-hidden="true">
        <Icon icon={Clock} size={20} />
      </span>
      <div className={styles.stateText}>
        <p className={styles.stateTitle}>{s.queuedTitle}</p>
        <p className={styles.muted}>{body}</p>
      </div>
      {paused && (
        <Button variant="primary" onClick={() => actions.ui.navigate({ name: "activity" })}>
          {t.today.working.open}
        </Button>
      )}
    </Card>
  );
}
