/**
 * Onboarding controller: the draft record, setup progress, the save queue and navigation.
 * Pure decisions live in model.ts; this file only wires them to React, the store and RPC.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useNow } from "../../app/useNow";
import { useT } from "../../i18n";
import { setupDetailSchema, type Config, type RpcClient } from "../../rpc";
import { refusalReason } from "../../rpc/setup";
import { courseNamed, courseRevision, saveCourse } from "../../rpc/courses";
import { shallowEqual, useActions, useAppState, useRpc, type AppActions } from "../../state";
import { chosenModel, proposedModel } from "../../state/slices/settings";
import {
  applySaved,
  markStep,
  nextStepId,
  pendingOps,
  PROVIDERS,
  prevStepId,
  setupView,
  startingFrom,
  type BackendProgress,
  type OnboardingRecord,
  type OpId,
  type Provider,
  type QueueLabels,
  type SaveOp,
  type SetupDetail,
  type SetupView,
  type Starting,
  type StepId,
} from "./model";
import { browserStorage, loadRecord, saveRecord } from "./storage";
import { prepareAssistant } from "./assistantSetup";

export interface QueueState {
  running: OpId | null;
  error: string | null;
  /** The save was refused because the course changed elsewhere; trying again reads it first. */
  changed?: boolean;
}

class CourseChanged extends Error {}

export interface OnboardingController {
  step: StepId;
  record: OnboardingRecord;
  /** The assistant chosen in this window, else the saved one: Settings may have changed it since. */
  provider: Provider | null;
  savedProvider: Provider | null;
  update: (change: (record: OnboardingRecord) => OnboardingRecord) => void;
  chooseProvider: (provider: Provider) => void;
  setup: SetupView;
  /** The installer answered at least once: until then nothing is known about what is missing. */
  setupKnown: boolean;
  backend: BackendProgress;
  /** A course exists in the backend (saved by this flow or an earlier install). */
  courseCode: string | null;
  courseName: string;
  /** Every course there is, except the one this window added. */
  otherCourses: ReadonlyArray<{ code: string; name: string }>;
  /** What the pages of a new course begin with. */
  starting: Starting;
  providerName: string;
  pending: readonly SaveOp[];
  queue: QueueState;
  retryQueue: () => void;
  /** Null once it started, else the code of the refusal (`onboarding.setup.reasons`). */
  startSetup: (provider: Provider) => Promise<string | null>;
  goTo: (step: StepId) => void;
  back: () => void;
  complete: (step: StepId, change?: (record: OnboardingRecord) => OnboardingRecord) => void;
  skip: (step: StepId) => void;
  finish: () => void;
  now: Date;
}

const Context = createContext<OnboardingController | null>(null);

export function useOnboarding(): OnboardingController {
  const value = useContext(Context);
  if (!value) throw new Error("useOnboarding must be used inside <OnboardingProvider>");
  return value;
}

export function backendProgress(config: Config | null): BackendProgress {
  return {
    complete: config?.onboarding.status === "complete",
    completedGroups: config?.onboarding.completed_groups ?? [],
    agentReady: false,
  };
}

function toDetail(raw: unknown): SetupDetail | null {
  const parsed = setupDetailSchema.safeParse(raw);
  if (!parsed.success) return null;
  const value = parsed.data;
  return {
    state: value.state,
    stage: value.stage ?? null,
    title: value.title ?? null,
    bytesDone: value.bytesDone ?? null,
    bytesTotal: value.bytesTotal ?? null,
    lastDataAt: value.lastDataAt ?? null,
    reason: value.reason ?? null,
    overallDone: value.overallDone ?? null,
    overallTotal: value.overallTotal ?? null,
    components: (value.components ?? []).map((component) => ({
      id: component.id,
      title: component.title,
      state: component.state,
      bytesDone: component.bytesDone ?? null,
      bytesTotal: component.bytesTotal ?? null,
    })),
  };
}

interface Saved {
  code: string | null;
  /** The course was there already: it was left as it is. */
  existed?: boolean;
}

/** Runs one queued save. Throws a human-safe message on failure. */
async function runOp(rpc: RpcClient, op: SaveOp, provider: Provider | null): Promise<Saved> {
  switch (op.id) {
    case "language": {
      const { data } = await rpc.call("preferences.get");
      const shared = chosenModel(data.default) ?? (provider ? proposedModel((await rpc.call("models.catalog", { provider })).data) : null);
      await rpc.call("preferences.saveModels", {
        models: {
          default: shared,
          overrides: { chat: data.overrides.chat ?? null, notes: data.overrides.notes ?? null },
          language: op.language,
        },
        expectedRevision: data.revision,
      });
      return { code: null };
    }
    case "profile": {
      await rpc.call("profile.save", op.background === null ? { skip: true } : { background: op.background });
      return { code: null };
    }
    case "course": {
      if (op.mode === "add" || !op.code) {
        const same = courseNamed((await rpc.call("config.get")).data, op.payload.name);
        if (same) return { code: same.code, existed: true };
        const { data } = await rpc.call("course.add", {
          name: op.payload.name,
          notesLanguage: op.payload.notesLanguage,
          settings: { ...op.payload.settingsJson },
          ...(op.payload.contextAnswer ? { contextAnswer: op.payload.contextAnswer } : {}),
        });
        const code = data.code ?? data.course?.code ?? null;
        if (!code) throw new Error("course");
        return data.status === "EXISTS" ? { code, existed: true } : { code };
      }
      // Start from the saved course, change our fields only.
      const { data } = await rpc.call("config.get");
      const current = (data.courses ?? []).find((course) => course.code === op.code) ?? { code: op.code };
      const settings = op.payload.settingsJson;
      const course = {
        ...current,
        name: op.payload.name,
        kind: settings.kind,
        languages: settings.languages,
        assessment: settings.assessment,
        difficult_topics: settings.difficult_topics,
        style: settings.style,
        // The engine merges them into the ones the course has.
        ...(settings.preferences ? { preferences: settings.preferences } : {}),
        ...(op.payload.contextAnswer !== undefined ? { context: op.payload.contextAnswer } : {}),
      };
      if ((await saveCourse(rpc, op.code, course, courseRevision(data, op.code))) === "changed") throw new CourseChanged();
      return { code: op.code };
    }
  }
}

function navigateTo(actions: AppActions, step: StepId) {
  actions.ui.navigate({ name: "welcome", step });
}

export function OnboardingProvider({ step, children }: { step: StepId; children: ReactNode }) {
  const t = useT();
  const rpc = useRpc();
  const actions = useActions();
  const now = useNow(1000);
  const { config, lang } = useAppState((state) => ({ config: state.config.config, lang: state.ui.lang }), shallowEqual);
  const [record, setRecord] = useState<OnboardingRecord>(() => loadRecord(browserStorage()));
  const [detail, setDetail] = useState<SetupDetail | null>(null);
  const [setupKnown, setSetupKnown] = useState(false);
  const [queue, setQueue] = useState<QueueState>({ running: null, error: null });
  const [pollKey, setPollKey] = useState(0);
  const recordRef = useRef(record);
  recordRef.current = record;

  const update = useCallback((change: (current: OnboardingRecord) => OnboardingRecord) => {
    const next = change(recordRef.current);
    if (next === recordRef.current) return;
    // Written at once: a save that ends after the window closed is still on record.
    recordRef.current = next;
    saveRecord(browserStorage(), next);
    setRecord(next);
  }, []);

  // The chosen language drives the window right away; the backend gets it through the queue.
  useEffect(() => {
    if (record.language && record.language !== lang) actions.ui.setLang(record.language);
  }, [record.language, lang, actions]);

  // Setup progress: poll the installer every second while it runs (it answers from its progress file).
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      let next: SetupDetail | null = null;
      try {
        next = toDetail(await rpc.call("setup.status"));
      } catch {
        next = null;
      }
      if (cancelled) return;
      if (next) setDetail(next);
      setSetupKnown(true);
      const state = next?.state ?? "idle";
      if (state === "complete") return;
      timer = setTimeout(() => void tick(), state === "running" ? 1000 : 4000);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [rpc, pollKey]);

  const setup = useMemo(() => setupView(detail, now), [detail, now]);
  const labels: QueueLabels = useMemo(() => ({ goalLabel: (goal) => t.onboarding.studies.goals[goal], goalsPrefix: t.onboarding.studies.goalsPrefix }), [t]);
  const pending = useMemo(() => pendingOps(record, labels), [record, labels]);

  const savedProvider = PROVIDERS.find((candidate) => candidate === config?.providers?.default) ?? null;
  const [chosenProvider, setChosenProvider] = useState<Provider | null>(null);
  const provider = chosenProvider ?? savedProvider ?? record.provider;

  // Draft queue: once the command exists, save answers in order, one at a time. A save in
  // flight always finishes and lands in the record, even if the student moves on meanwhile.
  const inFlight = useRef<string | null>(null);
  const commandReady = setup.phase === "complete";
  useEffect(() => {
    const op = pending[0];
    if (!commandReady || queue.error !== null || !op || inFlight.current !== null) return;
    inFlight.current = op.fingerprint;
    setQueue({ running: op.id, error: null });
    runOp(rpc, op, recordRef.current.provider).then(
      ({ code, existed }) => {
        inFlight.current = null;
        update((current) => applySaved(current, op, code, existed));
        setQueue({ running: null, error: null });
        if (existed && op.id === "course") actions.ui.toast({ message: t.onboarding.course.kept(op.payload.name), tone: "neutral" });
        if (op.id === "course") void actions.config.refresh();
      },
      (error: unknown) => {
        inFlight.current = null;
        setQueue({ running: null, error: op.id, changed: error instanceof CourseChanged });
      },
    );
  }, [commandReady, pending, queue.error, rpc, update, actions, provider, t]);

  const backend = useMemo(() => backendProgress(config), [config]);
  const configCourses = config?.courses ?? [];
  // By its code alone while the configuration is not read yet, or was read before this window added it.
  const known = record.courseCode !== null && (record.course !== null || config === null || configCourses.some((course) => course.code === record.courseCode));
  const courseCode = known ? record.courseCode : record.course ? null : (configCourses[0]?.code ?? null);
  const courseName = record.course?.name.trim() || configCourses.find((course) => course.code === courseCode)?.name || "";
  const otherCourses = record.course ? configCourses.filter((course) => course.code !== record.courseCode) : configCourses;
  const starting = useMemo(() => startingFrom(config, record.language ?? lang, record.course ? record.courseCode : null), [config, lang, record.language, record.course, record.courseCode]);
  const providerName = t.onboarding.assistant.providers[provider ?? "claude"].name;

  const chooseProvider = useCallback(
    (next: Provider) => {
      setChosenProvider(next);
      update((current) => ({ ...current, provider: next }));
    },
    [update],
  );

  const goTo = useCallback((target: StepId) => navigateTo(actions, target), [actions]);
  const back = useCallback(() => {
    const previous = prevStepId(step, recordRef.current);
    if (previous) navigateTo(actions, previous);
  }, [actions, step]);
  const complete = useCallback(
    (target: StepId, change?: (current: OnboardingRecord) => OnboardingRecord) => {
      update((current) => markStep(change ? change(current) : current, target, "done"));
      const next = nextStepId(target, recordRef.current);
      if (next) navigateTo(actions, next);
    },
    [actions, update],
  );
  const skip = useCallback(
    (target: StepId) => {
      update((current) => markStep(current, target, "skipped"));
      const next = nextStepId(target, recordRef.current);
      if (next) navigateTo(actions, next);
    },
    [actions, update],
  );
  const finish = useCallback(() => {
    update((current) => ({ ...markStep(current, "ready", "done"), finished: true }));
    actions.ui.navigate({ name: "today" });
  }, [actions, update]);

  const startSetup = useCallback(
    async (provider: Provider) => {
      try {
        await prepareAssistant(rpc, provider);
        setPollKey((key) => key + 1);
        return null;
      } catch (error) {
        return refusalReason(error);
      }
    },
    [rpc],
  );

  const retryQueue = useCallback(() => setQueue({ running: null, error: null }), []);

  const value: OnboardingController = {
    step,
    record,
    provider,
    savedProvider,
    update,
    chooseProvider,
    setup,
    setupKnown,
    backend,
    courseCode,
    courseName,
    otherCourses,
    starting,
    providerName,
    pending,
    queue,
    retryQueue,
    startSetup,
    goTo,
    back,
    complete,
    skip,
    finish,
    now,
  };
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
