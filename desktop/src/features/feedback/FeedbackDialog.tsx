import { ClipboardCopy, Send } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { version } from "../../../package.json";
import { Banner, Button, Dialog, Disclosure, Segmented, TextArea, TextField, Toggle } from "../../components";
import { useI18n } from "../../i18n";
import { refusalOf, type PendingReport } from "../../rpc";
import { recentFailures } from "../../rpc/failures";
import { useAppStore, useRpc } from "../../state";
import { browserStorage } from "../onboarding/storage";
import { useWhy } from "../useWhy";
import styles from "./Feedback.module.css";
import { emailFits, EMAIL_MAX, EMPTY_DRAFT, errorRows, KINDS, loadDraft, newStamp, saveDraft, screenOf, TEXT_MAX, writeReport, type Draft, type Technical } from "./model";

/** The technical data: not there when they name the student (`refused`) or MyNotes cannot read them now (`failed`). */
type Collected = { state: "collecting" } | { state: "ready"; technical: Technical } | { state: "refused" } | { state: "failed" };
type Note = { tone: "success" | "warning" | "danger"; text: string };

const savedBecause = (reason: unknown) => (reason === "OFFLINE" ? "OFFLINE" : "SERVICE");

/**
 * A problem or an idea for the person who makes MyNotes. `report` is one text: what is shown, copied
 * and sent (Copy does not wait for the technical data). It leaves only with the button, never with Enter nor by itself, not even what waits.
 */
export function FeedbackDialog({ onClose }: { onClose: () => void }) {
  const { t, lang } = useI18n();
  const f = t.feedback;
  const rpc = useRpc();
  const { store } = useAppStore();
  const why = useWhy();
  const [draft, setDraft] = useState(() => loadDraft(browserStorage()));
  const [stamp] = useState(() => newStamp());
  const [collected, setCollected] = useState<Collected>({ state: "collecting" });
  const [attach, setAttach] = useState(true);
  const [wrong, setWrong] = useState<{ text?: string; email?: string }>({});
  const [busy, setBusy] = useState<"send" | "retry" | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  /** It left, or waits on this computer: there is nothing more to write. */
  const [finished, setFinished] = useState(false);
  const [waiting, setWaiting] = useState<readonly PendingReport[]>([]);
  /** What could not be copied, to select by hand. */
  const [byHand, setByHand] = useState<string | null>(null);

  useEffect(() => {
    let here = true;
    const screen = screenOf(store.getState().ui.route);
    const errors = errorRows(window.__mynotesErrors ?? [], recentFailures).map((row) => ({ ...row }));
    rpc.call("feedback.technical", { app: version, language: lang, screen, errors }).then(
      ({ data }) => here && setCollected(data?.technical ? { state: "ready", technical: data.technical } : { state: "refused" }),
      () => here && setCollected({ state: "failed" }),
    );
    return () => {
      here = false;
    };
  }, [rpc, store, lang]);

  const look = useCallback(() => rpc.call("feedback.pending").then(({ data }) => setWaiting(data?.items ?? []), () => undefined), [rpc]);
  useEffect(() => void look(), [look]);

  const attached = attach && (collected.state === "collecting" || collected.state === "ready");
  const collecting = attached && collected.state === "collecting";
  const report = writeReport({ ...stamp, ...draft, technical: attached && collected.state === "ready" ? collected.technical : null });

  const change = (patch: Partial<Draft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    saveDraft(browserStorage(), next);
    setWrong({});
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setByHand(null);
      setNote({ tone: "success", text: f.copied });
    } catch {
      setByHand(text);
      setNote({ tone: "warning", text: f.copyFailed });
    }
  };

  const send = async () => {
    const mistakes = { ...(draft.text.trim() === "" && { text: f.textMissing }), ...(!emailFits(draft.email) && { email: f.emailWrong }) };
    setWrong(mistakes);
    if (Object.keys(mistakes).length > 0) return;
    setBusy("send");
    setNote(null);
    setByHand(null);
    try {
      await rpc.call("feedback.send", { report });
      setNote({ tone: "success", text: `${f.sent} ${f.sentCode(stamp.id)}` });
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal?.status !== "SAVED") {
        setNote({ tone: "danger", text: why(error, f.sendFailed) });
        setBusy(null);
        return;
      }
      setNote({ tone: "warning", text: f.saved[savedBecause(refusal.reason)] });
    }
    saveDraft(browserStorage(), EMPTY_DRAFT);
    setFinished(true);
    await look();
    setBusy(null);
  };

  const retry = async () => {
    setBusy("retry");
    try {
      await rpc.call("feedback.retry");
      setNote({ tone: "success", text: f.allSent });
    } catch (error) {
      const refusal = refusalOf(error);
      setNote(refusal?.status === "SAVED" ? { tone: "warning", text: f.saved[savedBecause(refusal.reason)] } : { tone: "danger", text: why(error, f.sendFailed) });
    }
    await look();
    setBusy(null);
  };

  const discard = async (id: string) => {
    try {
      await rpc.call("feedback.discard", { id });
      await look();
    } catch (error) {
      setNote({ tone: "danger", text: why(error, f.discardFailed) });
    }
  };

  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      dismissible={busy === null}
      title={f.title}
      description={f.lede}
      footer={
        finished ? (
          <Button variant="primary" disabled={busy !== null} onClick={onClose}>
            {t.common.close}
          </Button>
        ) : (
          <>
            <Button variant="ghost" icon={ClipboardCopy} onClick={() => void copy(report)}>
              {f.copy}
            </Button>
            <Button variant="primary" icon={Send} loading={busy === "send"} disabled={collecting || busy !== null} onClick={() => void send()}>
              {f.send}
            </Button>
          </>
        )
      }
    >
      <div className={styles.form}>
        {!finished && (
          <>
            <Segmented label={f.kind} options={KINDS.map((value) => ({ value, label: f[value] }))} value={draft.kind} onChange={(kind) => change({ kind })} />
            <TextArea label={f.text[draft.kind]} hint={f.textHint} error={wrong.text} rows={5} maxLength={TEXT_MAX} data-autofocus value={draft.text} onChange={(event) => change({ text: event.target.value })} />
            <TextField label={f.email} hint={f.emailHint} error={wrong.email} optional type="email" autoComplete="email" maxLength={EMAIL_MAX} value={draft.email} onChange={(event) => change({ email: event.target.value })} />
            <Toggle label={f.attach} description={f.attachBody} checked={attached} disabled={collected.state === "refused" || collected.state === "failed"} onChange={setAttach} />
            {(collected.state === "refused" || collected.state === "failed") && <Banner tone="info">{f[collected.state]}</Banner>}
            {collecting && (
              <p className={styles.note} role="status">
                {f.collecting}
              </p>
            )}
            <Disclosure label={f.preview}>
              {collecting ? <p className={styles.note}>{f.previewWaiting}</p> : <pre className={styles.report} role="region" aria-label={f.preview} tabIndex={0}>{report}</pre>}
            </Disclosure>
          </>
        )}
        {note && <Banner tone={note.tone}>{note.text}</Banner>}
        {byHand !== null && (
          <pre className={styles.report} role="region" aria-label={f.copyText} tabIndex={0}>
            {byHand}
          </pre>
        )}
        {waiting.length > 0 && (
          <section className={styles.waiting} aria-labelledby="feedback-waiting">
            <div className={styles.waitingHead}>
              <h3 id="feedback-waiting" className={styles.waitingTitle}>
                {f.waiting(waiting.length)}
              </h3>
              <Button size="sm" variant="outline" loading={busy === "retry"} disabled={busy !== null} onClick={() => void retry()}>
                {t.common.retry}
              </Button>
            </div>
            <ul className={styles.rows} role="list">
              {waiting.map((item) => (
                <li key={item.id} className={styles.row}>
                  <span id={`feedback-${item.id}`} className={styles.excerpt}>
                    {item.text}
                  </span>
                  <Button size="sm" variant="ghost" about={`feedback-${item.id}`} disabled={busy !== null} onClick={() => void copy(item.report)}>
                    {f.copy}
                  </Button>
                  <Button size="sm" variant="ghost" about={`feedback-${item.id}`} disabled={busy !== null} onClick={() => void discard(item.id)}>
                    {f.discard}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Dialog>
  );
}
