import { CalendarPlus, FolderOpen, LifeBuoy, Mic, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { recordShortcut } from "../../app/platform";
import { useRecordShortcut } from "../../app/useRecordShortcut";
import { useNow } from "../../app/useNow";
import { Banner, Button, Card, Dialog, Segmented, Select, StatusChip, Stepper, TextField, Toggle } from "../../components";
import { useI18n } from "../../i18n";
import type { CaptureSource } from "../../rpc";
import { attempts } from "../../rpc/recorder";
import { shallowEqual, useActions, useAppState, type AppState } from "../../state";
import { LeftOut } from "../LeftOut";
import { PlacedError } from "../PlacedError";
import { usePlacedError } from "../usePlacedError";
import { recordingWords, useRecoverAudio } from "../useRecoverAudio";
import { downloadingSpeechModel } from "../useSpeechModel";
import { useWhy } from "../useWhy";
import type { ActionResult } from "../../state/result";
import { systemZone } from "../calendar/format";
import { MIC_TEST_SECONDS, micPhase } from "../onboarding/model";
import { openSystemSettings } from "../onboarding/platform";
import { TestPlayer, usePlayback } from "../onboarding/TestPlayer";
import { speechUnchecked } from "./diagnostics";
import { canReveal, isWindows, revealPath } from "./platform";
import styles from "./Settings.module.css";

const PARALLEL = ["1", "2", "3", "4"] as const;
const REFRESH_HOURS = [1, 3, 6, 12, 24];

/** Saves a setting and says how it went: that it did not, under the settings it is about (`trouble`). */
function useRun() {
  const { t } = useI18n();
  const actions = useActions();
  const why = useWhy();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, place] = usePlacedError();
  const [tried, setTried] = useState<string | null>(null);
  const run = async (key: string, task: () => Promise<ActionResult<unknown>>, success: string, failure = t.settings.saveFailed) => {
    setBusy(key);
    setTried(key);
    place(null);
    const result = await task();
    setBusy(null);
    if (result.ok) actions.ui.toast({ message: success, tone: "success" });
    else place(why(result, failure));
    return result.ok;
  };
  const trouble = (...keys: string[]) => (failed && tried && keys.includes(tried) ? <PlacedError>{failed}</PlacedError> : null);
  return { busy, run, trouble };
}

/**
 * A number the −/+ buttons change faster than it is saved: each click counts from what is on screen,
 * and only the last value goes out when the save before it has ended.
 */
function useSavedNumber(saved: number, save: (value: number) => Promise<unknown>) {
  const [chosen, setChosen] = useState<number | null>(null);
  const wanted = useRef<number | null>(null);
  const saving = useRef(false);
  const set = async (value: number) => {
    setChosen(value);
    wanted.current = value;
    if (saving.current) return;
    saving.current = true;
    while (wanted.current !== null) {
      const next = wanted.current;
      wanted.current = null;
      await save(next);
    }
    saving.current = false;
    setChosen(null);
  };
  return { value: chosen ?? saved, set: (value: number) => void set(value) };
}

// ---------------------------------------------------------------------------------------------
// Transcription
// ---------------------------------------------------------------------------------------------

export function TranscriptionSection() {
  const { t } = useI18n();
  const s = t.settings.transcription;
  const actions = useActions();
  const queue = useAppState((state) => state.queue.status);
  const doctor = useAppState((state) => state.settings.doctor.value);
  const downloading = useAppState(downloadingSpeechModel);
  const { busy, run, trouble } = useRun();

  useEffect(() => {
    void actions.settings.loadDoctor();
  }, [actions]);

  const engine = doctor?.checks.transcription?.status;
  const unchecked = isWindows() && speechUnchecked(doctor?.checks.transcription);
  const parallel = String(Math.min(4, Math.max(1, queue?.parallel ?? 1))) as (typeof PARALLEL)[number];

  return (
    <div className={styles.stack}>
      <Card title={s.engine} headingLevel={3} actions={engine ? <StatusChip kind="assistant" status={engine === "ready" ? "ready" : unchecked ? "unverified" : "missing"} /> : undefined}>
        <div className={styles.cardStack}>
          <p className={styles.muted}>{engine === undefined ? t.common.loading : engine === "ready" ? s.engineReady : unchecked ? s.modelUnchecked : isWindows() ? s.modelMissing : s.engineMissing}</p>
          {/* On Windows setup has nothing to install: what is missing is the model, below. */}
          {engine !== undefined && engine !== "ready" && !isWindows() && (
            <div className={styles.buttonRow}>
              <Button variant="soft" onClick={() => actions.ui.navigate({ name: "welcome", step: "assistant" })}>
                {t.settings.diagnostics.fixes.installation}
              </Button>
            </div>
          )}
        </div>
      </Card>
      <Card>
        <div className={styles.cardStack}>
          <Segmented
            label={s.parallel}
            hint={s.parallelHint}
            value={parallel}
            options={PARALLEL.map((value) => ({ value, label: value }))}
            onChange={(value) => void run("parallel", () => actions.queue.setParallel(Number(value)), t.activity.done.parallel(Number(value)))}
          />
          {trouble("parallel")}
          <div className={styles.divider} />
          <Toggle
            label={s.background}
            description={s.backgroundBody}
            checked={queue ? !queue.paused : true}
            disabled={!queue || busy === "pause"}
            onChange={(on) => void run("pause", () => actions.queue.setPaused(!on), on ? t.activity.done.resumed : t.activity.done.paused)}
          />
          {trouble("pause")}
        </div>
      </Card>
      {isWindows() && (
        <Card>
          <div className={styles.cardStack}>
            {engine !== "ready" && !unchecked && (
              <>
                <div className={styles.actionRow}>
                  <div>
                    <p className={styles.rowTitle}>{s.windowsModel}</p>
                    <p className={styles.muted}>{s.windowsModelBody}</p>
                  </div>
                  <Button variant="outline" loading={busy === "speech" || downloading} onClick={() => void run("speech", () => actions.settings.installSpeechModel(), s.downloaded, s.downloadFailed)}>
                    {s.download}
                  </Button>
                </div>
                {trouble("speech")}
                <div className={styles.divider} />
              </>
            )}
            <div className={styles.actionRow}>
              <div>
                <p className={styles.rowTitle}>{s.verify}</p>
                <p className={styles.muted}>{s.verifyBody}</p>
              </div>
              <Button variant="outline" loading={busy === "verify"} onClick={() => void run("verify", () => actions.settings.verifySpeech(), s.verified, s.verifyFailed)}>
                {s.verify}
              </Button>
            </div>
            {trouble("verify")}
          </div>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------------------------

/** The test recording from start to "I hear myself", in the same place: the last one can still be heard. */
function MicrophoneTest() {
  const { t, lang, format } = useI18n();
  const r = t.settings.recording;
  const m = t.onboarding.microphone;
  const actions = useActions();
  const now = useNow(1000);
  const { busy, run, trouble } = useRun();
  const dashboard = useAppState((state) => state.capture.dashboard);
  const runtime = dashboard?.runtime;
  const doctor = useAppState((state) => state.settings.doctor.value);
  const [askedAt, setAskedAt] = useState<number | null>(null);
  const [unheard, setUnheard] = useState(false);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  useEffect(() => {
    void actions.settings.loadDoctor();
  }, [actions]);
  const { phase, audio, startedAt, failure } = micPhase({
    permission: runtime?.microphonePermission,
    requested: true,
    current: runtime?.currentSession ?? null,
    exporting: askedAt !== null && runtime?.exporting === true,
    sessions: attempts(dashboard),
    requestedAt: askedAt,
    now: now.getTime(),
  });
  const playback = usePlayback(phase === "recorded" ? audio : null);
  const known = doctor?.checks.capture;
  const heard = audio !== null && (audio === confirmed || (known?.status === "ready" && known.path === audio));
  const live = phase === "recording" || phase === "saving" || (phase === "starting" && askedAt !== null);
  const left = Math.max(0, MIC_TEST_SECONDS - (startedAt ? (now.getTime() - Date.parse(startedAt)) / 1000 : 0));

  const test = async () => {
    setUnheard(false);
    const at = Date.now();
    if (await run("test", () => actions.capture.testMicrophone(), r.testStarted)) setAskedAt(at);
  };
  const confirm = async () => {
    setUnheard(!playback.played);
    if (audio && playback.played && (await run("confirm", () => actions.capture.confirmTest(audio), r.testConfirmed, m.confirmFailed))) setConfirmed(audio);
  };

  return (
    <>
      {live && (
        // The seconds left are not read out: the test would record the screen reader.
        <p className={styles.muted} role={phase === "recording" ? "timer" : "status"}>
          {phase === "recording" ? r.testLive(format.clock(left)) : phase === "saving" ? m.saving : m.starting}
        </p>
      )}
      {phase === "late" && <Banner tone="danger">{failure ? recordingWords(lang, failure) : m.failed}</Banner>}
      {phase === "recorded" && (
        <>
          <TestPlayer playback={playback} />
          <p>{heard ? r.testConfirmed : m.question}</p>
          {unheard && <Banner tone="warning">{m.listenFirst}</Banner>}
        </>
      )}
      <div className={styles.buttonRow}>
        {phase === "recorded" && !heard && (
          <Button variant="soft" loading={busy === "confirm"} onClick={() => void confirm()}>
            {m.yes}
          </Button>
        )}
        <Button variant="outline" icon={Mic} loading={busy === "test"} disabled={live} onClick={() => void test()}>
          {r.testMic}
        </Button>
      </div>
      {trouble("test", "confirm")}
    </>
  );
}

export function RecordingSection() {
  const { t } = useI18n();
  const { recovering, failed, recover } = useRecoverAudio();
  const shortcutGiven = useRecordShortcut();
  const r = t.settings.recording;
  const actions = useActions();
  const dashboard = useAppState((state) => state.capture.dashboard);
  const { busy, run, trouble } = useRun();
  const before = useSavedNumber(Math.round((dashboard?.recordBeforeSeconds ?? 0) / 60), (value) => run("margins", () => actions.capture.configure({ recordBeforeSeconds: value * 60 }), t.settings.saved));
  const after = useSavedNumber(Math.round((dashboard?.recordAfterSeconds ?? 0) / 60), (value) => run("margins", () => actions.capture.configure({ recordAfterSeconds: value * 60 }), t.settings.saved));
  if (!dashboard) return <div className={styles.skeleton} aria-busy="true" aria-label={t.common.loading} />;

  const mic = dashboard.runtime.microphonePermission;
  const micDenied = mic === "DENIED" || mic === "RESTRICTED";
  const folder = dashboard.outputDirectory ?? null;
  const reveal = async (path: string) => {
    if (!(await revealPath(path))) actions.ui.toast({ message: t.settings.revealFailed, tone: "danger" });
  };
  const openPrivacy = async () => {
    if (!(await openSystemSettings("microphone"))) actions.ui.toast({ message: t.onboarding.microphone.settingsOutsideApp, tone: "neutral" });
  };

  return (
    <div className={styles.stack}>
      <Card>
        <div className={styles.cardStack}>
          <Toggle label={r.recorder} description={r.recorderBody} checked={dashboard.enabled} disabled={busy === "enabled"} onChange={(on) => void run("enabled", () => actions.capture.setEnabled(on), t.settings.saved)} />
          <div className={styles.divider} />
          <Toggle
            label={r.automatic}
            description={r.automaticBody}
            checked={dashboard.enabled && !dashboard.paused}
            disabled={!dashboard.enabled || busy === "automatic"}
            onChange={(on) => void run("automatic", () => actions.capture.setAutomatic(on), t.settings.saved)}
          />
          {trouble("enabled", "automatic")}
        </div>
      </Card>

      <Card title={r.margins} headingLevel={3}>
        <div className={styles.cardStack}>
          <div className={styles.fieldRow}>
            <Stepper label={r.before} value={before.value} min={0} max={30} valueText={r.minutes} onChange={before.set} />
            <Stepper label={r.after} value={after.value} min={0} max={30} valueText={r.minutes} onChange={after.set} />
            <Select
              label={r.refresh}
              value={String(dashboard.refreshHours)}
              options={[...new Set([...REFRESH_HOURS, dashboard.refreshHours])].sort((a, b) => a - b).map((hours) => ({ value: String(hours), label: r.hours(hours) }))}
              onChange={(event) => void run("refresh", () => actions.capture.configure({ refreshHours: Number(event.target.value) }), t.settings.saved)}
            />
          </div>
          {trouble("margins", "refresh")}
        </div>
      </Card>

      <Card title={r.microphone} headingLevel={3} actions={micDenied ? <StatusChip kind="recording" status="MIC_BLOCKED" /> : undefined}>
        <div className={styles.cardStack}>
          {micDenied ? (
            <Banner tone="warning" action={{ label: t.today.action.fixMic, onSelect: () => void openPrivacy() }}>
              {r.micDenied}
            </Banner>
          ) : (
            <p className={styles.muted}>{mic === "AUTHORIZED" ? r.micAllowed : r.micUnknown}</p>
          )}
          <MicrophoneTest />
          <div className={styles.divider} />
          <div className={styles.actionRow}>
            <div>
              <p className={styles.rowTitle}>{r.recover}</p>
              <p className={styles.muted}>{r.recoverBody}</p>
            </div>
            <Button variant="ghost" icon={LifeBuoy} loading={recovering} onClick={() => void recover()}>
              {r.recover}
            </Button>
          </div>
          <PlacedError>{failed}</PlacedError>
        </div>
      </Card>

      <Card>
        <div className={styles.cardStack}>
          <div className={styles.actionRow}>
            <div>
              <p className={styles.rowTitle}>{r.folder}</p>
              <p className={styles.path}>{folder ?? t.settings.general.noFolder}</p>
            </div>
            {folder && canReveal() && (
              <Button variant="ghost" icon={FolderOpen} onClick={() => void reveal(folder)}>
                {r.reveal}
              </Button>
            )}
          </div>
          {shortcutGiven && (
            <>
              <div className={styles.divider} />
              <div className={styles.actionRow}>
                <div>
                  <p className={styles.rowTitle}>{r.shortcut}</p>
                  <p className={styles.muted}>{r.shortcutBody}</p>
                </div>
                <kbd className={styles.kbd}>{recordShortcut()}</kbd>
              </div>
            </>
          )}
        </div>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Calendars
// ---------------------------------------------------------------------------------------------

const selectCalendars = (state: AppState) => ({ dashboard: state.capture.dashboard });

function CalendarCard({ source, lessons, onFix }: { source: CaptureSource; lessons: number; onFix: () => void }) {
  const { t, format } = useI18n();
  const c = t.settings.calendars;
  const actions = useActions();
  const now = useNow(60_000);
  const { busy, run, trouble } = useRun();
  const [confirm, setConfirm] = useState(false);
  const problem = source.code ?? (source.error ? "generic" : null);
  // The engine records only the matching courses when it knows them all, with the number each one starts from.
  const matches = source.mappings.length > 0 && source.mappings.every((mapping) => typeof mapping.firstLesson === "number");
  const courses = new Set(source.mappings.map((mapping) => mapping.courseCode)).size || (source.summary?.recognizedCourses ?? 0);
  return (
    <Card
      title={source.label}
      headingLevel={3}
      description={`${source.host} · ${source.timezone} · ${source.lastSuccess ? c.lastRefresh(format.relative(new Date(source.lastSuccess), now)) : c.neverRefreshed}`}
      actions={
        <>
          <Button size="sm" variant="ghost" icon={RefreshCw} loading={busy === "sync"} onClick={() => void run("sync", () => actions.capture.syncCalendars(source.sourceID), c.refreshed, t.calendar.refreshFailed)}>
            {c.refresh}
          </Button>
          <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setConfirm(true)}>
            {c.remove}
          </Button>
        </>
      }
    >
      <div className={styles.cardStack}>
        {problem && (
          <Banner tone="warning" action={{ label: c.fixes[problem] ?? c.fixes.generic ?? "", onSelect: onFix }}>
            {c.problems[problem] ?? c.problems.generic}
          </Banner>
        )}
        <p className={styles.muted}>{c.summary(source.summary?.imported ?? lessons, courses)}</p>
        <LeftOut summary={source.summary} />
        {matches && (
          <Segmented
            label={c.mode}
            value={source.importMode === "all_timed" ? "all_timed" : "mapped"}
            options={[
              { value: "mapped", label: c.modeMapped },
              { value: "all_timed", label: c.modeAll },
            ]}
            onChange={(mode) => void run("mode", () => actions.capture.setImportMode(source.sourceID, mode), t.settings.saved)}
          />
        )}
        {trouble("mode", "sync", "remove")}
      </div>
      <Dialog
        open={confirm}
        role="alertdialog"
        dismissible={busy !== "remove"}
        onClose={() => setConfirm(false)}
        title={c.removeTitle(source.label)}
        description={c.removeBody}
        footer={
          <>
            <Button variant="ghost" disabled={busy === "remove"} onClick={() => setConfirm(false)}>
              {t.common.cancel}
            </Button>
            <Button
              variant="destructive"
              loading={busy === "remove"}
              onClick={() => void run("remove", () => actions.capture.removeCalendar(source.sourceID), c.removed).then(() => setConfirm(false))}
            >
              {c.remove}
            </Button>
          </>
        }
      />
    </Card>
  );
}

function today(zone: string, offsetDays = 0): string {
  const date = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

export function CalendarsSection() {
  const { t } = useI18n();
  const c = t.settings.calendars;
  const actions = useActions();
  const { dashboard } = useAppState(selectCalendars, shallowEqual);
  const { busy, run, trouble } = useRun();
  const zone = systemZone();
  const [url, setUrl] = useState("");
  const [from, setFrom] = useState(() => today(zone));
  const [until, setUntil] = useState(() => today(zone, 180));
  const [error, setError] = useState<string | null>(null);
  const [datesError, setDatesError] = useState(false);
  const [focusAdd, setFocusAdd] = useState(0);

  useEffect(() => {
    if (focusAdd > 0) document.getElementById("settings-calendar-url")?.focus();
  }, [focusAdd]);

  if (!dashboard) return <div className={styles.skeleton} aria-busy="true" aria-label={t.common.loading} />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!/^(https|webcal):\/\/\S+$/i.test(url.trim())) {
      setError(c.invalidUrl);
      return;
    }
    setError(null);
    // An emptied date is "", which comes before any other.
    const wrongDates = from === "" || until <= from;
    setDatesError(wrongDates);
    if (wrongDates) return;
    const ok = await run("connect", () => actions.capture.connectCalendar({ url: url.trim(), timezone: zone, periodStart: from, periodEnd: until, importMode: "all_timed" }), c.connected, c.connectFailed);
    if (ok) setUrl("");
  };

  return (
    <div className={styles.stack}>
      {dashboard.sources.length === 0 && <p className={styles.muted}>{c.empty}</p>}
      {dashboard.sources.map((source) => (
        <CalendarCard
          key={source.sourceID}
          source={source}
          lessons={dashboard.events.filter((event) => event.sourceID === source.sourceID).length}
          onFix={() => setFocusAdd((n) => n + 1)}
        />
      ))}
      <Card title={c.add} description={c.addBody} headingLevel={3}>
        <form className={styles.cardStack} onSubmit={(event) => void submit(event)} noValidate>
          <TextField id="settings-calendar-url" label={c.url} type="url" placeholder={c.urlPlaceholder} value={url} error={error ?? undefined} onChange={(event) => setUrl(event.target.value)} />
          <div className={styles.fieldRow}>
            <TextField label={c.from} type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
            <TextField label={c.until} type="date" value={until} error={datesError ? c.invalidDates : undefined} onChange={(event) => setUntil(event.target.value)} />
          </div>
          <p className={styles.muted}>{t.calendar.dialog.zoneHint(zone)}</p>
          <div className={styles.buttonRow}>
            <Button type="submit" variant="primary" icon={CalendarPlus} loading={busy === "connect"} disabled={url.trim() === ""}>
              {c.connect}
            </Button>
          </div>
          {trouble("connect")}
        </form>
      </Card>
    </div>
  );
}
