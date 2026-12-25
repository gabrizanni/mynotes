import { AudioLines, CircleCheck, FileText, LoaderCircle, Mic, NotebookPen, Presentation, Settings, ShieldCheck, UserRound } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Banner, Card, ChoiceCards, Icon, Segmented, StatusChip } from "../../../components";
import { useT, type Lang } from "../../../i18n";
import { useActions, useAppState, useRpc } from "../../../state";
import { speechUnchecked } from "../../settings/diagnostics";
import { isWindows } from "../../settings/platform";
import { useOnboarding } from "../controller";
import { AUTO_ADVANCE_MS, commandReady, LOGIN_POLL_MS, LOGIN_TIMEOUT_MS, PROVIDERS, signInPhase, type Provider } from "../model";
import styles from "../Onboarding.module.css";
import { GUIDES } from "../platform";
import { jobOutcome, untilJobFinished } from "../../../rpc/jobs";
import { isTauriRuntime } from "../../../rpc/transports/tauri";
import { StepLayout } from "../StepLayout";

/** In the app, Rust opens the guide in the browser (https, known hosts); the preview uses a tab. */
function openGuide(url: string) {
  if (!isTauriRuntime()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  void import("../../../rpc/native").then(({ openExternal }) => openExternal(url)).catch(() => undefined);
}

/** 1 · Language: defaults to the OS language and switches the window at once. */
export function LanguageStep() {
  const t = useT();
  const { record, update, complete } = useOnboarding();
  const uiLang = useAppState((state) => state.ui.lang);
  const { ui } = useActions();
  const value: Lang = record.language ?? uiLang;
  const choose = (lang: Lang) => {
    ui.setLang(lang);
    update((current) => ({ ...current, language: lang }));
  };
  return (
    <StepLayout
      display
      title={t.onboarding.steps.language}
      lede={t.onboarding.intro}
      primary={{ label: t.onboarding.getStarted, onSelect: () => complete("language", (current) => ({ ...current, language: value })) }}
    >
      <Segmented
        label={t.onboarding.language.label}
        hint={t.onboarding.language.hint}
        options={[
          { value: "en", label: t.onboarding.language.options.en },
          { value: "it", label: t.onboarding.language.options.it },
        ]}
        value={value}
        onChange={choose}
      />
    </StepLayout>
  );
}

/** 2 · AI assistant: three cards; Continue starts the background install. */
export function AssistantStep() {
  const t = useT();
  const { record, provider, savedProvider, chooseProvider, complete, startSetup, setup, setupKnown } = useOnboarding();
  const a = t.onboarding.assistant;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [explain, setExplain] = useState(false);
  const confirmed = useRef(record.marks.assistant === "done" ? record.provider : null);
  // The Windows installer carries everything but the speech model, which has its button in Settings.
  const { settings } = useActions();
  const speech = useAppState((state) => state.settings.doctor.value?.checks.transcription);
  const installed = setup.phase === "complete";
  useEffect(() => {
    if (installed && isWindows()) void settings.loadDoctor();
  }, [installed, settings]);

  const onContinue = async () => {
    if (!provider) {
      setError(a.required);
      return;
    }
    // Installed, with this assistant already saved: nothing to download and nothing to write.
    const settled = setup.phase === "complete" && savedProvider ? savedProvider === provider : confirmed.current === provider;
    const needsStart = setup.phase === "idle" || setup.phase === "failed" || !settled;
    if (needsStart) {
      setBusy(true);
      const refused = await startSetup(provider);
      setBusy(false);
      if (refused !== null) {
        setError(t.onboarding.setup.reasons[refused] ?? a.startFailed);
        return;
      }
    }
    complete("assistant", (current) => ({ ...current, provider }));
  };

  return (
    <StepLayout
      title={t.onboarding.steps.assistant}
      lede={a.lede}
      width="wide"
      primary={{ label: t.common.continue, onSelect: () => void onContinue(), loading: busy }}
      secondary={[{ label: a.which, onSelect: () => setExplain((open) => !open) }]}
    >
      <ChoiceCards
        label={a.groupLabel}
        hideLabel
        options={PROVIDERS.map((provider) => ({ value: provider, title: a.providers[provider].name, description: a.providers[provider].account }))}
        value={provider}
        onChange={(next: Provider) => {
          setError(null);
          chooseProvider(next);
        }}
      />
      {error && <Banner tone="danger">{error}</Banner>}
      {explain && (
        <p className={styles.disclosure} role="note">
          {a.whichBody}
        </p>
      )}
      {installed && <p className={styles.note}>{isWindows() && speech && speech.status !== "ready" && !speechUnchecked(speech) ? a.modelLater : a.installed}</p>}
      {setupKnown && (setup.phase === "idle" || setup.phase === "failed") && <p className={styles.note}>{a.startsSetup}</p>}
    </StepLayout>
  );
}

/** 3 · Sign in: spawn the provider's login, poll every 3 s for 5 min, advance once ready. */
export function SignInStep() {
  const t = useT();
  const rpc = useRpc();
  const { provider: chosen, complete, skip, providerName, now, setup } = useOnboarding();
  // The engine does the asking: until it is installed there is nothing to say about the sign-in.
  const installed = commandReady(setup);
  const s = t.onboarding.signIn;
  const provider: Provider = chosen ?? "claude";
  const [status, setStatus] = useState<string | null>(null);
  const [loginAt, setLoginAt] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [unfinished, setUnfinished] = useState(false);
  const [checking, setChecking] = useState(false);
  const arrivedReady = useRef<boolean | null>(null);

  const check = useCallback(async () => {
    setChecking(true);
    try {
      const answer = await rpc.call("provider.status", { provider });
      setStatus(answer.data.status);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setChecking(false);
    }
  }, [rpc, provider]);

  useEffect(() => {
    if (!installed) return undefined;
    void check();
    return rpc.on("provider.authChanged", (event) => {
      if (event.provider === provider) setStatus(event.status.status);
    });
  }, [check, rpc, provider, installed]);

  const phase = !installed ? "installing" : failed ? "error" : unfinished && status === "login_required" ? "timeout" : signInPhase(status, loginAt, now.getTime());
  if (arrivedReady.current === null && status !== null) arrivedReady.current = status === "ready";

  // While the browser sign-in runs, ask again every 3 s (UX-SPEC §2 step 3).
  useEffect(() => {
    if (phase !== "waiting") return undefined;
    const timer = setInterval(() => void check(), LOGIN_POLL_MS);
    return () => clearInterval(timer);
  }, [phase, check]);

  // Ready: a check mark, then on to the next step after 800 ms (only when it just happened).
  useEffect(() => {
    if (phase !== "ready" || arrivedReady.current === true) return undefined;
    const timer = setTimeout(() => complete("sign-in"), AUTO_ADVANCE_MS);
    return () => clearTimeout(timer);
  }, [phase, complete]);

  const login = async () => {
    setUnfinished(false);
    try {
      const start = async () => {
        const job = await rpc.call("provider.login", { provider });
        setLoginAt(Date.now());
        setFailed(false);
        return job;
      };
      // Closed halfway: say it now, not when the wait runs out.
      const ended = await untilJobFinished(rpc, start, LOGIN_TIMEOUT_MS);
      setUnfinished(jobOutcome(ended?.result)?.status === "login_required");
    } catch {
      setFailed(true);
    }
  };

  let primary: { label: string; onSelect: () => void; loading?: boolean } = { label: s.action, onSelect: () => void login() };
  let message: { tone: "info" | "warning" | "danger" | "success"; text: string; action?: { label: string; onSelect: () => void } } | null = null;
  switch (phase) {
    case "installing":
      primary = { label: s.goOn, onSelect: () => skip("sign-in") };
      break;
    case "checking":
      primary = { label: s.action, onSelect: () => undefined, loading: true };
      break;
    case "missing":
      message = { tone: "danger", text: s.missing(providerName), action: { label: s.installGuide, onSelect: () => openGuide(GUIDES[provider]) } };
      primary = { label: s.checkAgain, onSelect: () => void check(), loading: checking };
      break;
    case "incompatible":
      message = { tone: "warning", text: s.incompatible(providerName), action: { label: s.updateGuide, onSelect: () => openGuide(GUIDES[provider]) } };
      primary = { label: s.checkAgain, onSelect: () => void check(), loading: checking };
      break;
    case "unverified":
      if (provider === "agy") {
        // Its sign-in is a full-screen terminal program: no app can open it, and nothing can check it.
        message = { tone: "info", text: s.byHand("agy") };
        primary = { label: s.confirm, onSelect: () => complete("sign-in") };
      } else {
        message = { tone: "info", text: s.unverified(providerName) };
      }
      break;
    case "waiting":
      if (status === "unverified") {
        message = { tone: "info", text: s.unverified(providerName) };
        primary = { label: s.confirm, onSelect: () => complete("sign-in") };
      } else {
        primary = { label: s.checkAgain, onSelect: () => void check(), loading: checking };
      }
      break;
    case "timeout":
      message = { tone: "warning", text: s.timeout };
      primary = { label: s.retry, onSelect: () => void login() };
      break;
    case "error":
      message = { tone: "danger", text: s.failed };
      primary = { label: s.retry, onSelect: () => void check() };
      break;
    case "ready":
      primary = { label: t.common.continue, onSelect: () => complete("sign-in") };
      break;
    case "login_required":
      break;
  }

  return (
    <StepLayout
      title={s.title(providerName)}
      lede={phase === "installing" ? s.ledeInstalling : phase === "ready" ? s.ledeReady : phase === "missing" || phase === "incompatible" ? s.ledeGet : provider === "agy" ? s.ledeByHand : s.lede}
      primary={primary}
      secondary={phase === "ready" || phase === "installing" ? [] : [{ label: s.later, onSelect: () => skip("sign-in") }]}
    >
      <Card padding="lg">
        <div className={styles.stack} aria-live="polite">
          <div className={styles.offRow}>
            <span className="type-heading">{providerName}</span>
            {status !== null && !failed && <StatusChip kind="assistant" status={status} />}
          </div>
          {(phase === "checking" || phase === "installing") && (
            <p className={styles.liveLine}>
              <Icon icon={LoaderCircle} size={20} className={styles.spin} />
              {phase === "installing" ? s.installing : s.checking}
            </p>
          )}
          {phase === "waiting" && status !== "unverified" && (
            <p className={styles.liveLine}>
              <Icon icon={LoaderCircle} size={20} className={styles.spin} />
              {s.waiting}
            </p>
          )}
          {phase === "ready" && (
            <p className={styles.liveLine}>
              <Icon icon={CircleCheck} size={20} className={styles.success} />
              {s.ready(providerName)}
            </p>
          )}
          {message && (
            <Banner tone={message.tone} action={message.action}>
              {message.text}
            </Banner>
          )}
        </div>
      </Card>
    </StepLayout>
  );
}

/** 4 · Privacy: what stays here, what goes to the provider and when. */
export function PrivacyStep() {
  const t = useT();
  const { provider, complete, providerName } = useOnboarding();
  const p = t.onboarding.privacy;
  const company = t.onboarding.assistant.providers[provider ?? "claude"].company;
  const localIcons = [Mic, AudioLines, NotebookPen, Settings];
  const sentIcons = [FileText, Presentation, NotebookPen, UserRound];
  return (
    <StepLayout title={t.onboarding.steps.privacy} lede={p.lede} width="wide" primary={{ label: p.accept, onSelect: () => complete("privacy") }}>
      <div className={styles.columns}>
        <Card variant="emphasis" padding="lg" title={p.local.title}>
          <ul className={styles.factList} role="list">
            {p.local.items.map((item, index) => (
              <li key={item} className={styles.fact}>
                <Icon icon={localIcons[index] ?? Mic} size={20} />
                {item}
              </li>
            ))}
          </ul>
        </Card>
        <Card padding="lg" title={p.sent.title(providerName)}>
          <ul className={styles.factList} role="list">
            {p.sent.items.map((item, index) => (
              <li key={item} className={styles.fact}>
                <Icon icon={sentIcons[index] ?? FileText} size={20} />
                {item}
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <div className={styles.fineprint}>
        <p className={styles.note}>
          <Icon icon={ShieldCheck} size={16} />
          <span>
            {p.terms(company)} {p.noAccount}
          </span>
        </p>
      </div>
    </StepLayout>
  );
}
