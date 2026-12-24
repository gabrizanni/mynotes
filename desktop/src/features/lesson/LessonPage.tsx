import { AudioLines, CircleAlert, CircleDashed, Clock, EyeOff, FileText, LibraryBig } from "lucide-react";
import { useEffect, useMemo, useReducer, useRef, useState, type RefObject } from "react";

import { useNow } from "../../app/useNow";
import { Banner, Button, Card, ChoiceList, EmptyState, Icon, PageHeader, StatusChip } from "../../components";
import { useI18n } from "../../i18n";
import type { Job, LibraryRecording } from "../../rpc";
import { roleProvider } from "../../rpc/courses";
import { backendDate, needsAnotherFile, notesRecordStamp, recordingFile } from "../../rpc/lessons";
import { routeToHash, shallowEqual, useActions, useAppState, useRpc, type AppState } from "../../state";
import { troubleWords } from "../audioTrouble";
import { useWhy } from "../useWhy";
import type { Route } from "../../state/routes";
import { courseRecord, lessonAttachments, notesSummary } from "../courses/model";
import { AbsentAudio, LostAudio } from "./AbsentAudio";
import { AudioPlayer } from "./AudioPlayer";
import { GenerateSheet } from "./generate/GenerateSheet";
import { gatheredFiles } from "./generate/model";
import { EditDialog, LessonActions } from "./LessonActions";
import { LessonRail, type Materials } from "./LessonRail";
import { LinkRecording } from "./LinkRecording";
import { deriveLesson, initialPlayer, isInCloud, isLocal, keyBelongsToControl, lessonSource, ownTitle, parseTranscript, playerKey, playerReducer, type LessonDetail } from "./model";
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

  const [sheet, setSheet] = useState<{ open: boolean; jobId: string | null }>({ open: false, jobId: null });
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
  const transcribe = async (recording?: LibraryRecording) => {
    if (!lesson || starting) return;
    // A numbered lesson uses the recording just preferred; the engine takes one id or the other.
    const source = lessonSource(lesson, recording);
    if (!source) return;
    setStarting(true);
    try {
      if (recording) await rpc.call("library.preferAudio", { recordingId: recording.id });
      await rpc.call("transcription.run", source);
      actions.ui.toast({ message: t.lesson.states.started, tone: "neutral" });
    } catch (error) {
      actions.ui.toast({ message: why(error, t.lesson.states.startError), tone: "danger" });
    } finally {
      setStarting(false);
    }
  };

  /** One lesson in several recordings: all of them are heard, and their texts are joined later (LessonTexts). */
  const transcribeParts = async (recordings: readonly LibraryRecording[]) => {
    if (starting) return;
    setStarting(true);
    const result = await actions.queue.enqueue(recordings.map((recording) => recording.id));
    setStarting(false);
    actions.ui.toast(result.ok ? { message: t.activity.done.enqueued(result.value.added, result.value.skipped), tone: "success" } : { message: why(result, t.lesson.states.startError), tone: "danger" });
  };

  const takeBack = async (recording: LibraryRecording) => {
    if (starting) return;
    setStarting(true);
    const result = await actions.library.leaveOut(recording.id, false);
    setStarting(false);
    actions.ui.toast(result.ok ? { message: t.lesson.audio.takenBack(recordingFile(recording)), tone: "success" } : { message: why(result, t.lesson.audio.error), tone: "danger" });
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
          {lesson.setAside && lesson.registryId && !removed && <SetAside key={`${lesson.id}:${lesson.setAside}`} registryId={lesson.registryId} mark={lesson.setAside} waiting={["notTranscribed", "transcriptProblem", "chooseSource"].includes(lesson.state)} />}
          {lesson.notesBlock && !removed && <ReviewSources key={lesson.id} lesson={lesson} block={lesson.notesBlock} primary={lesson.state === "ready"} onOpen={(path) => void openFile(path)} />}
          {lesson.recording && isInCloud(lesson.recording) && !removed && <AbsentAudio key={lesson.recording.id} recording={lesson.recording} primary={lesson.state === "inCloud"} />}
          {lesson.lostAudio && !removed && <LostAudio key={lesson.lostAudio} lesson={lesson} recordingId={lesson.lostAudio} />}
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
            now={now}
            transcriptRef={transcriptRef}
            transcript={transcript}
            position={player.position}
            onSeek={(to) => dispatch({ type: "seek", to })}
            starting={starting}
            onTranscribe={(recording) => void transcribe(recording)}
            onParts={(recordings) => void transcribeParts(recordings)}
            onTakeBack={(recording) => void takeBack(recording)}
            onRecheck={() => void actions.library.refresh()}
            onEngine={() => actions.ui.navigate({ name: "settings", section: "transcription" })}
            onOpenFull={transcriptPath ? () => void openFile(transcriptPath) : null}
            onNumber={lesson.number === null && lesson.courseCode && lesson.registryId ? () => setNumbering(true) : null}
          />
        </div>
        {!removed && (
          <LessonRail
            lesson={lesson}
            history={lesson.notes.job ? (input.stages[lesson.notes.job.jobId] ?? EMPTY) : EMPTY}
            materials={materials}
            now={now}
            assistant={assistantName(roleProvider(input.config, "notes"))}
            onGenerate={() => (lesson.lectureId ? setSheet({ open: true, jobId: null }) : actions.ui.toast({ message: t.lesson.generate.needsNumber, tone: "warning" }))}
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
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------

interface MainStateProps {
  lesson: LessonDetail;
  now: Date;
  transcriptRef: RefObject<TranscriptHandle | null>;
  transcript: ReturnType<typeof useRpcData<"library.transcript">>;
  position: number;
  onSeek: (seconds: number) => void;
  /** The transcription was asked for, and has not answered yet. */
  starting: boolean;
  onTranscribe: (recording?: LibraryRecording) => void;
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
}

function MainState({ lesson, now, transcriptRef, transcript, position, onSeek, starting, onTranscribe, onRecheck, onParts, onTakeBack, onEngine, onOpenFull, onNumber }: MainStateProps) {
  const { t, format, lang } = useI18n();
  const text = transcript.status === "ready" ? transcript.data.data.text : null;
  const segments = useMemo(() => (text === null ? [] : parseTranscript(text)), [text]);
  const s = t.lesson.states;
  const firstSeen = useRef<{ id: string; at: number } | null>(null);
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
      );
    case "onlyNotes":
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
    case "noAudio":
      if (lesson.setAside) return null;
      return <LinkRecording lesson={lesson} title={s.noAudioTitle} body={s.noAudioBody} />;
    case "transcribing": {
      const queued = lesson.transcription && (lesson.transcription.status === "QUEUED" || lesson.transcription.status === "WAITING") && !lesson.transcriptionJob;
      const key = lesson.transcription?.id ?? lesson.transcriptionJob?.jobId ?? lesson.id;
      if (firstSeen.current?.id !== key) firstSeen.current = { id: key, at: now.getTime() };
      const base = lesson.transcriptionJob ? (now.getTime() - Date.parse(lesson.transcriptionJob.startedAt)) / 1000 : (lesson.transcription?.elapsed_seconds ?? 0) + (now.getTime() - firstSeen.current.at) / 1000;
      return (
        <Card as="section" aria-label={queued ? s.queuedTitle : s.transcribingTitle} className={styles.stateCard}>
          <span className={styles.stateIcon} aria-hidden="true">
            <Icon icon={queued ? Clock : AudioLines} size={20} />
          </span>
          <div className={styles.stateText}>
            <p className={styles.stateTitle}>{queued ? s.queuedTitle : s.transcribingTitle}</p>
            <p className={styles.muted}>{queued ? s.queuedBody : s.transcribingBody}</p>
          </div>
          {!queued && (
            <div className={styles.stateTimer}>
              <span className={styles.timerValue} role="timer" aria-label={`${s.elapsed} ${format.clock(base)}`}>
                {format.clock(base)}
              </span>
              <span className={styles.timerLabel} aria-hidden="true">
                {s.elapsed}
              </span>
            </div>
          )}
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
            <Button variant="primary" loading={starting} onClick={() => onTranscribe(lesson.recordings.find((recording) => recording.id === choice))}>
              {s.transcribeThis}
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
      // The engine asks for a choice among several even when the others are left out: this one is it.
      const onlyOneLeft = recording && lesson.recordings.length > 1 && !recording.source_selected;
      const problem = lesson.state === "transcriptProblem";
      const why = troubleWords(t, lang, lesson.trouble);
      // Trying again with the same file is useless: another one is.
      if (needsAnotherFile(lesson.trouble)) return <LinkRecording lesson={lesson} title={s.problemTitle} body={why ?? s.noAudioBody} />;
      // Not usable yet: the engine would refuse it.
      const waiting = !problem && lesson.trouble !== null;
      return (
        <Card as="section" aria-label={problem ? s.problemTitle : s.notTranscribedTitle} className={styles.stateCard}>
          <span className={problem ? styles.stateIconWarning : styles.stateIcon} aria-hidden="true">
            <Icon icon={problem ? CircleAlert : AudioLines} size={20} />
          </span>
          <div className={styles.stateText}>
            <p className={styles.stateTitle}>{problem ? s.problemTitle : s.notTranscribedTitle}</p>
            <p className={styles.muted}>{why ?? (problem ? s.problemBody : s.notTranscribedBody)}</p>
          </div>
          {lesson.trouble?.code === "ENGINE_MISSING" && (
            <Button variant="soft" onClick={onEngine}>
              {t.lesson.outcome.settings}
            </Button>
          )}
          <Button variant={waiting ? "soft" : "primary"} loading={starting} onClick={() => (waiting ? onRecheck() : onTranscribe(onlyOneLeft ? recording : undefined))}>
            {waiting ? t.lesson.generate.checkFiles : problem ? s.transcribeAgain : s.transcribeNow}
          </Button>
        </Card>
      );
    }
  }
}
