import { CalendarClock, CircleCheck, Clock, FileAudio, FileText, Info, Keyboard, LoaderCircle, X } from "lucide-react";
import { useEffect, useState } from "react";

import { Banner, Button, Card, ChoiceCards, Icon, IconButton, List, ListRow, TextField } from "../../../components";
import { useI18n, useT } from "../../../i18n";
import type { Job } from "../../../rpc";
import { runJob } from "../../../rpc/jobs";
import { lectureIdOf } from "../../../rpc/lessons";
import { isTauriRuntime } from "../../../rpc/transports/tauri";
import { useActions, useAppState, useRpc } from "../../../state";
import { useWhy } from "../../useWhy";
import { recordKeys, recordShortcut } from "../../../app/platform";
import { useRecordShortcut } from "../../../app/useRecordShortcut";
import { fileName } from "../../courses/model";
import { validNumber } from "../../lesson/edit";
import { PathDropZone } from "../../library/PathDropZone";
import { lessonFileKind, nextLessonNumber, takenWords, TRANSCRIPT_EXTENSIONS, type LessonFileKind } from "../../library/transcripts";
import { useAudioExtensions } from "../../library/useAudioExtensions";
import { useOnboarding } from "../controller";
import { onRecordKeys } from "../platform";
import { isRecordShortcut, readySummary, TODAY_SETUP, type StepId } from "../model";
import styles from "../Onboarding.module.css";
import { StepLayout } from "../StepLayout";

/** 11 · Automatic recording: off by default; shortcut test is checked once the keys arrive. */
export function AutomaticStep() {
  const t = useT();
  const rpc = useRpc();
  const { record, complete, skip } = useOnboarding();
  const a = t.onboarding.automatic;
  const recorderOn = useAppState((state) => state.capture.dashboard?.enabled === true);
  const alreadyOn = useAppState((state) => state.capture.dashboard?.enabled === true && !state.capture.dashboard.paused);
  const [pressed, setPressed] = useState(false);
  const [busy, setBusy] = useState(false);
  const why = useWhy();
  const [failed, setFailed] = useState<string | null>(null);
  const keys = recordKeys();
  const shortcutGiven = useRecordShortcut();

  useEffect(() => {
    // In the app the keys go to the system, which keeps them from the window: what counts is that they come back as
    // a request to record. Nothing records during the setup (useRecordRequest is of the pages).
    if (isTauriRuntime()) return onRecordKeys(() => setPressed(true));
    const onKey = (event: KeyboardEvent) => {
      if (!isRecordShortcut(event)) return;
      event.preventDefault();
      setPressed(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const turnOn = async () => {
    setBusy(true);
    setFailed(null);
    try {
      // The recorder service may still be off (microphone step skipped): turning it on is a job.
      if (!recorderOn) await runJob(rpc, "capture.enable", undefined);
      await rpc.call("capture.resume");
      complete("automatic");
    } catch (error) {
      setFailed(why(error, a.failed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <StepLayout
      title={t.onboarding.steps.automatic}
      lede={a.lede}
      primary={alreadyOn && !busy ? { label: t.common.continue, onSelect: () => complete("automatic") } : { label: a.turnOn, onSelect: () => void turnOn(), loading: busy }}
      secondary={alreadyOn && !busy ? [] : [{ label: a.notNow, onSelect: () => skip("automatic") }]}
    >
      <div className={styles.stack}>
        <div className={styles.offRow}>
          <span className="type-heading">{a.status}</span>
          <span className={styles.tag}>
            <Icon icon={CalendarClock} size={14} />
            {alreadyOn ? a.on : a.off}
          </span>
        </div>
        <p className={styles.note}>
          <Icon icon={Info} size={16} />
          <span>{a.awake}</span>
        </p>
        {!record.calendar && (
          <p className={styles.note}>
            <Icon icon={Info} size={16} />
            <span>{a.noSchedule}</span>
          </p>
        )}
      </div>
      {shortcutGiven && (
        <Card title={a.shortcutTitle} padding="lg">
          <div className={styles.stack}>
            <p className="type-body">{a.shortcutBody(recordShortcut())}</p>
            <div className={styles.offRow}>
              <span className={styles.keys} aria-hidden="true">
                {keys.map((key) => (
                  <kbd key={key} className={styles.key}>
                    {key}
                  </kbd>
                ))}
              </span>
              <span className={styles.liveLine} role="status">
                {pressed ? (
                  <>
                    <Icon icon={CircleCheck} size={20} className={styles.success} />
                    {a.shortcutDone}
                  </>
                ) : (
                  <>
                    <Icon icon={Keyboard} size={20} className={styles.checkIcon} />
                    <span className="text-muted">{a.shortcutWaiting}</span>
                  </>
                )}
              </span>
            </div>
          </div>
        </Card>
      )}
      {failed && <Banner tone="danger">{failed}</Banner>}
    </StepLayout>
  );
}

type Choice = "have" | "later";

/** 12 · First notes: drop a recording or transcript, say which lesson it is and generate; or finish and wait for class. */
export function FirstNotesStep() {
  const { t, lang } = useI18n();
  const rpc = useRpc();
  const actions = useActions();
  const why = useWhy();
  const { complete, skip, courseCode, courseName, providerName, speech } = useOnboarding();
  const library = useAppState((state) => state.library.library);
  const f = t.onboarding.firstNotes;
  const [choice, setChoice] = useState<Choice | null>(null);
  const [file, setFile] = useState<{ name: string; path: string; kind: LessonFileKind; numbered: boolean } | null>(null);
  const [number, setNumber] = useState("");
  const [numberError, setNumberError] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** The lesson has another text or its notes, in words: nothing was added, and the student chooses. */
  const [taken, setTaken] = useState<{ words: string; hasText: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const extensions = useAudioExtensions();

  const onPaths = async ([path]: string[]) => {
    if (!path || !courseCode) return;
    const name = fileName(path) ?? path;
    const kind = lessonFileKind(path, extensions);
    if (!kind) {
      setProblem(f.unsupported);
      return;
    }
    const said = (await actions.library.readNames([name])).get(name)?.lesson ?? null;
    setProblem(null);
    setNumber(String(said ?? nextLessonNumber(library, courseCode)));
    setNumberError(false);
    setFile({ name, path, kind, numbered: said !== null });
  };

  const remove = () => {
    setFile(null);
    setTaken(null);
    setProblem(null);
  };

  const generate = async (instead?: "replace" | "join") => {
    if (!file) {
      setProblem(f.pickFile);
      return;
    }
    const lectureId = validNumber(number) ? lectureIdOf(courseCode, Number(number)) : null;
    if (!courseCode || !lectureId) {
      setNumberError(true);
      return;
    }
    setBusy(true);
    setProblem(null);
    setTaken(null);
    try {
      if (file.kind === "transcript") {
        // The text comes in first, at once: whether the lesson already had one is asked here, not of a job that ends later.
        const added = await actions.library.importTranscript({ path: file.path, course: courseCode, lesson: Number(number), ...(instead ? { [instead]: true } : {}) });
        if (!added.ok) throw added.cause;
        if (added.value.kind === "refused") {
          setProblem(lang === "it" ? added.value.message : t.library.transcript.unreadable);
          return;
        }
        if (added.value.kind === "taken") {
          setTaken({ words: takenWords(t, lang, added.value, Number(number)), hasText: added.value.hasText });
          return;
        }
      }
      await rpc.call("lesson.process", file.kind === "transcript" ? { lectureId } : { lectureId, audio: file.path });
      complete("first-notes", (record) => ({ ...record, firstLecture: lectureId }));
    } catch (error) {
      setProblem(why(error, f.failed));
    } finally {
      setBusy(false);
    }
  };

  // Asked now, it would only fail.
  const tooEarly = choice === "have" && file?.kind === "audio" && speech.state !== null;
  const primary = choice === "have" ? { label: f.generate, onSelect: () => void generate(), loading: busy, disabled: tooEarly } : { label: f.finish, onSelect: () => skip("first-notes") };

  return (
    <StepLayout title={t.onboarding.steps["first-notes"]} lede={f.lede} primary={primary}>
      <ChoiceCards<Choice>
        label={f.choiceLabel}
        hideLabel
        columns={2}
        options={[
          { value: "have", title: f.have.title, description: f.have.body },
          { value: "later", title: f.later.title, description: f.later.body },
        ]}
        value={choice}
        onChange={setChoice}
      />
      {choice === "have" && !file && <PathDropZone title={f.dropTitle} body={f.dropBody} extensions={[...extensions, ...TRANSCRIPT_EXTENSIONS]} onPaths={onPaths} />}
      {choice === "have" && file && (
        <>
          <div className={styles.folderRow}>
            <Icon icon={file.kind === "transcript" ? FileText : FileAudio} size={20} />
            <span className={styles.folderPath}>{file.name}</span>
            <span className={`${styles.tag} ${styles.tagSuccess}`}>
              <Icon icon={CircleCheck} size={14} />
              {f.chosen}
            </span>
            <IconButton label={f.remove} icon={X} size="sm" onClick={remove} />
          </div>
          <TextField
            label={f.number}
            hint={file.numbered ? f.numberFromName : f.numberProposed(courseName)}
            error={numberError ? t.calendar.dialog.invalidNumber : undefined}
            inputMode="numeric"
            value={number}
            disabled={busy}
            onChange={(event) => {
              setNumber(event.target.value);
              setNumberError(false);
              setTaken(null);
            }}
          />
        </>
      )}
      {tooEarly && <Banner tone="info">{f.modelFirst}</Banner>}
      {choice === "have" && <p className={styles.note}>{f.sends(providerName)}</p>}
      {taken && (
        <Banner tone="warning" action={{ label: t.library.transcript.useThis, onSelect: () => void generate("replace") }}>
          {taken.words}
          {taken.hasText && (
            <Button variant="ghost" size="sm" onClick={() => void generate("join")}>
              {t.library.transcript.nextPart}
            </Button>
          )}
        </Banner>
      )}
      {problem && <Banner tone="danger">{problem}</Banner>}
    </StepLayout>
  );
}

/** 13 · You're ready: what's done, what's left for later (Today's Finish setup card). */
export function ReadyStep() {
  const t = useT();
  const { record, backend, finish, goTo, providerName } = useOnboarding();
  const r = t.onboarding.ready;
  const lectureId = record.firstLecture;
  const firstNotes = useAppState(
    (state) => state.jobs.order.map((id) => state.jobs.byId[id]).find((job): job is Job => (job?.kind === "lesson" || job?.kind === "notes") && lectureId !== null && (job.lectureIds ?? []).includes(lectureId)) ?? null,
  );
  const summary = readySummary(record, backend, firstNotes);
  const itemName = (step: StepId) => r.items[step as keyof typeof r.items];
  const left = summary.filter((item) => item.state === "later" && item.step !== "first-notes").map((item) => item.step);
  const inToday = left.filter((step) => TODAY_SETUP.has(step));
  const elsewhere = left.filter((step) => !TODAY_SETUP.has(step) && step !== "sign-in");
  const notes = firstNotes ? summary.find((item) => item.step === "first-notes")?.state : undefined;
  const transcribing = firstNotes?.stage === "TRANSCRIBING";
  return (
    <StepLayout display title={t.onboarding.steps.ready} lede={r.lede} primary={{ label: r.open, onSelect: finish }}>
      {notes && (
        <p className={styles.note} role="status">
          {notes === "running" ? (transcribing ? r.notesTranscribing : r.notesRunning) : notes === "done" ? r.notesReady : r.notesStopped}
        </p>
      )}
      {left.includes("sign-in") && (
        <Banner tone="info" action={{ label: t.onboarding.signIn.action, onSelect: () => goTo("sign-in") }}>
          {r.signInLeft(providerName)}
        </Banner>
      )}
      <section aria-labelledby="ready-summary">
        <h2 id="ready-summary" className="visually-hidden">
          {r.summary}
        </h2>
        <List className={styles.summaryList}>
          {summary.map((item) => (
            <li key={item.step}>
              <ListRow
                title={itemName(item.step)}
                meta={
                  item.state === "done" ? (
                    <span className={`${styles.tag} ${styles.tagSuccess}`}>
                      <Icon icon={CircleCheck} size={14} />
                      {r.done}
                    </span>
                  ) : (
                    <span className={styles.tag}>
                      <Icon icon={item.state === "running" ? LoaderCircle : Clock} size={14} className={item.state === "running" ? styles.spin : undefined} />
                      {item.state === "running" ? r.running : r.later}
                    </span>
                  )
                }
              />
            </li>
          ))}
        </List>
      </section>
      {inToday.length > 0 && <p className={styles.note}>{r.laterToday(inToday.map(itemName).join(", "))}</p>}
      {elsewhere.length > 0 && <p className={styles.note}>{r.laterElsewhere(elsewhere.map(itemName).join(", "))}</p>}
    </StepLayout>
  );
}
