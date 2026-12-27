import { useCallback, useMemo, useState } from "react";

import { useNow } from "../../app/useNow";
import { Banner, PageHeader } from "../../components";
import { cx } from "../../design/cx";
import { useI18n } from "../../i18n";
import type { Job } from "../../rpc";
import { roleProvider } from "../../rpc/courses";
import { shallowEqual, useActions, useAppState, type AppState } from "../../state";
import { usePlacedError } from "../usePlacedError";
import { useRecoverAudio } from "../useRecoverAudio";
import { useDownload } from "../useDownload";
import { useStartRecording } from "../useStartRecording";
import { useStopRecording } from "../useStopRecording";
import { useWhy } from "../useWhy";
import { GenerateSheet } from "../lesson";
import { CalendarQuestions } from "../calendar/CalendarQuestions";
import { lessonsOf } from "../lesson/generate/model";
import { assistantName } from "../lesson/platform";
import { requestImport } from "../library/importRequest";
import { openSystemSettings } from "../onboarding/platform";
import { FinishSetup } from "./FinishSetup";
import { deriveToday, type HeroAction } from "./model";
import { NeedsYou } from "./NeedsYou";
import { nothingSaved, TodayHero } from "./TodayHero";
import { TodayNotesList } from "./TodayNotesList";
import { TodayTimeline } from "./TodayTimeline";
import { WorkingNow } from "./WorkingNow";
import styles from "./Today.module.css";

const selectInput = (state: AppState) => ({
  dashboard: state.capture.dashboard,
  queue: state.queue.status,
  library: state.library.library,
  config: state.config.config,
  jobsById: state.jobs.byId,
  jobOrder: state.jobs.order,
  load: state.capture.load,
  pending: state.capture.pendingAction,
  startFailure: state.capture.startFailure,
});

/** Today (UX-SPEC §3): hero with one primary action, Needs you, today's lessons, Finish setup. */
export function TodayPage() {
  const { t, format } = useI18n();
  const actions = useActions();
  const why = useWhy();
  const startRecording = useStartRecording();
  const stopRecording = useStopRecording();
  const now = useNow(1000);
  const input = useAppState(selectInput, shallowEqual);
  const speech = useDownload("speech");
  const office = useDownload("office");
  const noSpeech = speech.state !== null;
  const noOffice = office.state !== null;

  const jobs = useMemo(
    () => input.jobOrder.map((id) => input.jobsById[id]).filter((job): job is Job => job !== undefined),
    [input.jobOrder, input.jobsById],
  );
  const model = useMemo(
    () => deriveToday({ dashboard: input.dashboard, queue: input.queue, library: input.library, config: input.config, jobs, missing: [...(noSpeech ? ["speech" as const] : []), ...(noOffice ? ["office" as const] : [])], now }),
    [input.dashboard, input.queue, input.library, input.config, jobs, noSpeech, noOffice, now],
  );

  const { recovering, failed: recoverFailed, recover } = useRecoverAudio();
  const [restartFailed, place] = usePlacedError();
  const [restarting, setRestarting] = useState(false);
  const [sheet, setSheet] = useState<{ open: boolean; courseCode: string; lectureIds: readonly string[]; jobId: string | null } | null>(null);
  /** Does what the button says, here: nobody is sent to look for it in the settings. */
  const fix = useCallback(
    async (action: Extract<HeroAction, { kind: "fix" }>) => {
      if (action.problem === "microphone") {
        if (!(await openSystemSettings("microphone"))) actions.ui.toast({ message: t.onboarding.microphone.settingsOutsideApp, tone: "neutral" });
        return;
      }
      if (nothingSaved(action)) return actions.ui.navigate({ name: "settings", section: "recording" });
      if (action.problem === "recordingFailed") return recover();
      setRestarting(true);
      place(null);
      const result = await actions.capture.setEnabled(true);
      await actions.capture.refresh();
      setRestarting(false);
      if (result.ok) actions.ui.toast({ message: t.today.action.restarted, tone: "neutral" });
      else place(why(result, t.today.action.restartFailed));
    },
    [actions, t, why, place, recover],
  );

  const onAction = useCallback(
    (action: HeroAction) => {
      switch (action.kind) {
        case "stop":
          void stopRecording();
          return;
        case "fix":
          void fix(action);
          return;
        case "review":
        case "generate":
        case "process": {
          // The sheet opens here: a page with the same button on it would only be one more step.
          const { courseCode, lectureId } = action.lesson;
          const jobId = action.kind === "review" ? action.jobId : null;
          const asked = jobId ? lessonsOf(input.jobsById[jobId] ?? {}) : [];
          if (courseCode && lectureId) setSheet({ open: true, courseCode, lectureIds: asked.length > 0 ? asked : [lectureId], jobId });
          return;
        }
        case "record":
          void startRecording();
          return;
      }
    },
    [fix, startRecording, stopRecording, input.jobsById],
  );

  const header = <PageHeader title={t.today.title} subtitle={format.dayLong(now)} />;

  if (!model.ready) {
    return (
      <>
        {header}
        {input.load.status === "error" ? (
          <Banner tone="danger" action={{ label: t.common.retry, onSelect: () => void actions.capture.refresh() }}>
            {t.today.loadError}
          </Banner>
        ) : (
          <div className={styles.skeleton} aria-busy="true" aria-label={t.common.loading}>
            <div className={styles.skeletonBlock} style={{ height: 232 }} />
            <div className={styles.skeletonBlock} style={{ height: 160 }} />
          </div>
        )}
      </>
    );
  }

  const assistant = assistantName(roleProvider(input.config, "notes"));
  const failed = recoverFailed ?? restartFailed ?? (input.startFailure && model.hero.mode !== "live" ? why(input.startFailure.cause, t.nav.startFailed) : null);
  const hasAside = model.setup.some((item) => !item.done);
  return (
    <>
      {header}
      <div className={styles.page}>
        <CalendarQuestions now={now} />
        <TodayHero hero={model.hero} now={now} busy={restarting || recovering || input.pending !== null} failed={failed} onAction={onAction} />
        <div className={cx(styles.grid, !hasAside && styles.single)}>
          <div className={styles.column}>
            <WorkingNow work={model.working} assistant={assistant} />
            <NeedsYou items={model.needsYou} total={model.needsYouTotal} assistant={assistant} pending={!["record", "stop"].includes(model.hero.action.kind)} />
            <TodayNotesList items={model.notes} now={now} />
            <TodayTimeline
              lessons={model.lessons}
              now={now}
              onImport={() => {
                requestImport();
                actions.ui.navigate({ name: "library", course: null, q: "", unassigned: false });
              }}
            />
          </div>
          {hasAside && (
            <aside aria-label={t.today.finishSetup.title}>
              <FinishSetup items={model.setup} downloads={{ speech, office }} />
            </aside>
          )}
        </div>
      </div>
      {sheet && (
        <GenerateSheet open={sheet.open} onClose={() => setSheet((value) => value && { ...value, open: false })} courseCode={sheet.courseCode} lectureIds={sheet.lectureIds} initialJobId={sheet.jobId} />
      )}
    </>
  );
}
