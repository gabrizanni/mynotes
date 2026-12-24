import { CalendarClock, CircleCheck, Clock, FileAudio, FileText, Info, Keyboard, LoaderCircle, X } from "lucide-react";
import { useEffect, useState } from "react";

import { Banner, Card, ChoiceCards, Icon, IconButton, List, ListRow } from "../../../components";
import { useT } from "../../../i18n";
import type { Job } from "../../../rpc";
import { runJob } from "../../../rpc/jobs";
import { useAppState, useRpc } from "../../../state";
import { isMac } from "../../../app/platform";
import { fileName } from "../../courses/model";
import { PathDropZone } from "../../library/PathDropZone";
import { useAudioExtensions } from "../../library/useAudioExtensions";
import { useOnboarding } from "../controller";
import { classifyImport, isRecordShortcut, lectureIdFor, readySummary, TODAY_SETUP, type StepId } from "../model";
import styles from "../Onboarding.module.css";
import { StepLayout } from "../StepLayout";

function shortcutKeys(): string[] {
  return isMac() ? ["⌥", "⇧", "R"] : ["Alt", "Shift", "R"];
}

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
  const [failed, setFailed] = useState(false);
  const keys = shortcutKeys();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isRecordShortcut(event)) return;
      // Inside the window the press is only a test; Rust suppresses the global action meanwhile.
      event.preventDefault();
      setPressed(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const turnOn = async () => {
    setBusy(true);
    setFailed(false);
    try {
      // The recorder service may still be off (microphone step skipped): turning it on is a job.
      if (!recorderOn) await runJob(rpc, "capture.enable", undefined);
      await rpc.call("capture.resume");
      complete("automatic");
    } catch {
      setFailed(true);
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
      <Card title={a.shortcutTitle} padding="lg">
        <div className={styles.stack}>
          <p className="type-body">{a.shortcutBody(keys.join(isMac() ? "" : "+"))}</p>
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
      {failed && <Banner tone="danger">{a.failed}</Banner>}
    </StepLayout>
  );
}

type Choice = "have" | "later";

/** 12 · First notes: drop a recording or transcript and generate, or finish and wait for class. */
export function FirstNotesStep() {
  const t = useT();
  const rpc = useRpc();
  const { complete, skip, courseCode, providerName } = useOnboarding();
  const f = t.onboarding.firstNotes;
  const [choice, setChoice] = useState<Choice | null>(null);
  const [file, setFile] = useState<{ name: string; path: string; kind: "audio" | "transcript" } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const extensions = useAudioExtensions();

  const onPaths = ([path]: string[]) => {
    if (!path) return;
    const name = fileName(path) ?? path;
    // `lesson.process` takes an audio file (`audio`) or a TXT transcript (`transcript`, no speech recognition).
    const kind = classifyImport(name);
    if (!kind) {
      setProblem(f.unsupported);
      return;
    }
    setProblem(null);
    setFile({ name, path, kind });
  };

  const generate = async () => {
    if (!file) {
      setProblem(f.pickFile);
      return;
    }
    if (!courseCode) return;
    setBusy(true);
    try {
      const lectureId = lectureIdFor(courseCode);
      await rpc.call("lesson.process", file.kind === "transcript" ? { lectureId, transcript: file.path } : { lectureId, audio: file.path });
      complete("first-notes");
    } catch {
      setProblem(f.failed);
    } finally {
      setBusy(false);
    }
  };

  const primary = choice === "have" ? { label: f.generate, onSelect: () => void generate(), loading: busy } : { label: f.finish, onSelect: () => skip("first-notes") };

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
      {choice === "have" && !file && <PathDropZone title={f.dropTitle} body={f.dropBody} extensions={[...extensions, "txt"]} onPaths={onPaths} />}
      {choice === "have" && file && (
        <div className={styles.folderRow}>
          <Icon icon={file.kind === "transcript" ? FileText : FileAudio} size={20} />
          <span className={styles.folderPath}>{file.name}</span>
          <span className={`${styles.tag} ${styles.tagSuccess}`}>
            <Icon icon={CircleCheck} size={14} />
            {f.chosen}
          </span>
          <IconButton label={f.remove} icon={X} size="sm" onClick={() => setFile(null)} />
        </div>
      )}
      {choice === "have" && <p className={styles.note}>{f.sends(providerName)}</p>}
      {problem && <Banner tone="danger">{problem}</Banner>}
    </StepLayout>
  );
}

/** 13 · You're ready: what's done, what's left for later (Today's Finish setup card). */
export function ReadyStep() {
  const t = useT();
  const { record, backend, courseCode, finish } = useOnboarding();
  const r = t.onboarding.ready;
  const lectureId = courseCode ? lectureIdFor(courseCode) : null;
  const firstNotes = useAppState(
    (state) => state.jobs.order.map((id) => state.jobs.byId[id]).find((job): job is Job => (job?.kind === "lesson" || job?.kind === "notes") && lectureId !== null && (job.lectureIds ?? []).includes(lectureId)) ?? null,
  );
  const summary = readySummary(record, backend, firstNotes);
  const itemName = (step: StepId) => r.items[step as keyof typeof r.items];
  const left = summary.filter((item) => item.state === "later" && item.step !== "first-notes").map((item) => item.step);
  const inToday = left.filter((step) => TODAY_SETUP.has(step));
  const elsewhere = left.filter((step) => !TODAY_SETUP.has(step));
  const notes = firstNotes ? summary.find((item) => item.step === "first-notes")?.state : undefined;
  const transcribing = firstNotes?.stage === "TRANSCRIBING";
  return (
    <StepLayout display title={t.onboarding.steps.ready} lede={r.lede} primary={{ label: r.open, onSelect: finish }}>
      {notes && (
        <p className={styles.note} role="status">
          {notes === "running" ? (transcribing ? r.notesTranscribing : r.notesRunning) : notes === "done" ? r.notesReady : r.notesStopped}
        </p>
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
