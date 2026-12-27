import { CircleCheck, ClipboardCopy, FileCheck, FolderOpen, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { version } from "../../../package.json";
import { UnsavedChanges } from "../../app/UnsavedChanges";
import { Banner, Button, Card, Icon, List, ListRow, Segmented, StatusChip, TextArea } from "../../components";
import type { ThemePreference } from "../../design/theme";
import { useI18n } from "../../i18n";
import type { Lang } from "../../i18n/lang";
import { useActions, useAppState } from "../../state";
import { DownloadProgress } from "../DownloadProgress";
import { PlacedError } from "../PlacedError";
import { useDownload } from "../useDownload";
import { usePlacedError } from "../usePlacedError";
import { useWhy } from "../useWhy";
import type { Route } from "../../state/routes";
import { buildReport, sortedChecks, speechUnchecked } from "./diagnostics";
import { LastAnswer, lastAnswer } from "./LastAnswer";
import { canReveal, isWindows, revealPath } from "./platform";
import styles from "./Settings.module.css";
import { UpdateCard } from "./UpdateCard";

// ---------------------------------------------------------------------------------------------
// General
// ---------------------------------------------------------------------------------------------

export function GeneralSection() {
  const { t } = useI18n();
  const g = t.settings.general;
  const actions = useActions();
  const why = useWhy();
  const lang = useAppState((state) => state.ui.lang);
  const theme = useAppState((state) => state.ui.theme);
  const recordings = useAppState((state) => state.capture.dashboard?.outputDirectory ?? state.library.library?.folder ?? null);
  const libraryFolder = useAppState((state) => state.library.library?.folder ?? null);

  const reveal = async (path: string) => {
    if (!(await revealPath(path))) actions.ui.toast({ message: t.settings.revealFailed, tone: "danger" });
  };

  const [failed, place] = usePlacedError();
  const setLang = (next: Lang) => {
    place(null);
    actions.ui.setLang(next);
    // Saved with the model preferences (`preferences --models-json` carries the language).
    void actions.settings.saveLanguage(next).then((result) => {
      if (!result.ok) place(why(result, t.settings.saveFailed));
    });
  };

  const folders = [
    { id: "recordings", label: g.recordings, path: recordings },
    ...(libraryFolder && libraryFolder !== recordings ? [{ id: "library", label: g.library, path: libraryFolder }] : []),
  ];

  return (
    <div className={styles.stack}>
      <Card>
        <div className={styles.cardStack}>
          <Segmented
            label={t.settings.language}
            hint={g.languageHint}
            value={lang}
            options={[
              { value: "en", label: "English" },
              { value: "it", label: "Italiano" },
            ]}
            onChange={setLang}
          />
          <PlacedError>{failed}</PlacedError>
          <div className={styles.divider} />
          <Segmented<ThemePreference>
            label={t.settings.theme}
            value={theme}
            options={[
              { value: "system", label: t.settings.themeSystem },
              { value: "light", label: t.settings.themeLight },
              { value: "dark", label: t.settings.themeDark },
            ]}
            onChange={(next) => actions.ui.setTheme(next)}
          />
        </div>
      </Card>
      <Card title={g.folders} headingLevel={3} padding="none">
        <List>
          {folders.map((folder) => (
            <li key={folder.id}>
              <ListRow
                title={folder.label}
                description={<span className={styles.path}>{folder.path ?? g.noFolder}</span>}
                leading={<Icon icon={FolderOpen} size={16} />}
                meta={
                  folder.path && canReveal() ? (
                    <Button size="sm" variant="ghost" onClick={() => void reveal(folder.path ?? "")}>
                      {t.settings.recording.reveal}
                    </Button>
                  ) : undefined
                }
              />
            </li>
          ))}
        </List>
      </Card>
      <UpdateCard />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// About you
// ---------------------------------------------------------------------------------------------

export function ProfileSection() {
  const { t } = useI18n();
  const p = t.settings.profile;
  const actions = useActions();
  const why = useWhy();
  const saved = useAppState((state) => state.config.config?.personal?.background ?? "");
  const [text, setText] = useState(saved);
  const [error, setError] = usePlacedError();
  const [busy, setBusy] = useState(false);

  // Changed in another window while the student writes here: what they wrote stays.
  const shown = useRef(saved);
  useEffect(() => {
    const before = shown.current;
    shown.current = saved;
    setText((current) => (current.trim() === before.trim() ? saved : current));
  }, [saved]);

  const save = async () => {
    if (!text.trim()) {
      setError(p.empty);
      return false;
    }
    setError(null);
    setBusy(true);
    const result = await actions.settings.saveProfile(text.trim());
    if (result.ok) await actions.config.refresh();
    setBusy(false);
    if (result.ok) actions.ui.toast({ message: t.settings.saved, tone: "success" });
    else setError(why(result, t.settings.saveFailed));
    return result.ok;
  };

  return (
    <div className={styles.stack}>
      <UnsavedChanges dirty={text.trim() !== saved.trim()} onSave={save} />
      <Card>
        <div className={styles.cardStack}>
          <TextArea label={p.background} hint={p.backgroundHint} placeholder={p.placeholder} value={text} rows={5} maxLength={2000} error={error ?? undefined} onChange={(event) => setText(event.target.value)} />
          <div className={styles.buttonRow}>
            <Button variant="primary" loading={busy} disabled={text.trim() === saved.trim()} onClick={() => void save()}>
              {p.save}
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Check setup
// ---------------------------------------------------------------------------------------------

const FIX_ROUTES: Record<string, Route> = {
  installation: { name: "welcome", step: "language" },
  agent: { name: "settings", section: "assistant" },
  transcription: { name: "settings", section: "transcription" },
  // The step that also plays the test back and asks: only that answer makes the recorder ready.
  capture: { name: "welcome", step: "microphone" },
};

export function DiagnosticsSection() {
  const { t } = useI18n();
  const d = t.settings.diagnostics;
  const actions = useActions();
  const why = useWhy();
  const doctor = useAppState((state) => state.settings.doctor);
  const dashboard = useAppState((state) => state.capture.dashboard);
  const [busy, setBusy] = useState<"word" | "copy" | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const office = useDownload("office");
  const tryingWord = busy === "word" || office.state === "downloading";

  useEffect(() => {
    void actions.settings.loadDoctor();
  }, [actions]);

  // On Windows the test looks for a LibreOffice that works, and downloads it when there is none.
  const verifyWord = async () => {
    setBusy("word");
    const result = await (isWindows() ? actions.settings.installOffice() : actions.settings.verifyWord());
    setBusy(null);
    actions.ui.toast(result.ok ? { message: d.verifyDone, tone: "success" } : { message: why(result, d.verifyFailed), tone: "danger" });
  };

  const copy = async () => {
    const text = buildReport({ doctor: doctor.value, dashboard, appVersion: version, platform: navigator.platform || "unknown", now: new Date() });
    setBusy("copy");
    try {
      await navigator.clipboard.writeText(text);
      setReport(null);
      actions.ui.toast({ message: d.copied, tone: "success" });
    } catch {
      // Clipboard blocked: show the report so it can be selected by hand.
      setReport(text);
      actions.ui.toast({ message: d.copyFailed, tone: "warning" });
    } finally {
      setBusy(null);
    }
  };

  const checks = sortedChecks(doctor.value);
  // An assistant that has answered works, even when nothing can check its sign-in.
  const answeredAt = (check: (typeof checks)[number][1]) => lastAnswer(check.status, check.last_success_at);
  const problems = checks.filter(([, check]) => check.status !== "ready" && check.status !== "optional" && !answeredAt(check)).length;
  const allReady = checks.length > 0 && problems === 0;

  return (
    <div className={styles.stack}>
      {doctor.load.status === "error" && (
        <Banner tone="danger" action={{ label: t.common.retry, onSelect: () => void actions.settings.loadDoctor(true) }}>
          {t.settings.loadError}
        </Banner>
      )}
      <Card padding="none" aria-busy={doctor.load.status === "loading" || undefined}>
        <div className={styles.checksHead}>
          <p className={styles.checksSummary}>
            {doctor.load.status === "loading" && !doctor.value ? (
              d.checking
            ) : allReady ? (
              <>
                <Icon icon={CircleCheck} size={20} className={styles.okIcon} />
                {d.allReady}
              </>
            ) : (
              d.problemCount(problems)
            )}
          </p>
          <Button size="sm" variant="ghost" icon={RotateCw} loading={doctor.load.status === "loading"} onClick={() => void actions.settings.loadDoctor(true)}>
            {d.checkAgain}
          </Button>
        </div>
        <List>
          {checks.map(([name, check]) => {
            const answered = answeredAt(check);
            const ready = check.status === "ready" || answered !== null;
            const fix = d.fixes[name];
            const target = FIX_ROUTES[name];
            return (
              <li key={name}>
                <ListRow
                  title={d.names[name] ?? d.unknownCheck}
                  description={answered ? <LastAnswer at={answered} /> : ready ? undefined : name === "agent" && check.status === "unverified" ? d.agentUnverified : name === "transcription" && speechUnchecked(check) ? d.speechUnchecked : name === "word" && office.state ? (office.state === "failed" ? office.why : d.officeMissing) : (d.problems[name] ?? d.statuses[check.status])}
                  meta={
                    <>
                      <StatusChip kind="check" status={ready ? "ready" : check.status} />
                      {!ready && fix && name === "word" && (
                        <Button size="sm" variant="outline" loading={tryingWord} onClick={() => void verifyWord()}>
                          {office.state ? d.officeDownload : fix}
                        </Button>
                      )}
                      {!ready && fix && target && (
                        <Button size="sm" variant="outline" onClick={() => actions.ui.navigate(target)}>
                          {fix}
                        </Button>
                      )}
                    </>
                  }
                />
                {name === "word" && office.state === "downloading" && (
                  <div className={styles.rowProgress}>
                    <DownloadProgress download={office} />
                  </div>
                )}
              </li>
            );
          })}
        </List>
      </Card>
      <div className={styles.footer}>
        <p className={styles.muted}>{d.copyBody}</p>
        <div className={styles.buttonRow}>
          {doctor.value?.checks.word?.status === "ready" && (
            <Button variant="outline" icon={FileCheck} loading={tryingWord} onClick={() => void verifyWord()}>
              {d.verifyWord}
            </Button>
          )}
          <Button variant="primary" icon={ClipboardCopy} loading={busy === "copy"} onClick={() => void copy()}>
            {d.copyReport}
          </Button>
        </div>
      </div>
      {report && (
        <TextArea label={d.copyReport} value={report} readOnly rows={10} className={styles.report} />
      )}
    </div>
  );
}
