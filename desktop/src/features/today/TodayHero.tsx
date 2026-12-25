import { AudioLines, CalendarPlus, CircleAlert, CircleCheck, FilePen, FileSearch, HardDrive, LifeBuoy, Mic, MicOff, Settings, Square, type LucideIcon } from "lucide-react";
import { useId } from "react";

import { Banner, Button, Icon, StatusChip } from "../../components";
import { cx } from "../../design/cx";
import { useI18n, type Lang, type Messages } from "../../i18n";
import { recordingWords } from "../useRecoverAudio";
import type { Hero, HeroAction, LessonRef } from "./model";
import styles from "./Today.module.css";

interface ActionCopy {
  label: string;
  body: string;
  /** Icon of the button. */
  icon: LucideIcon;
  /** Icon in front of the sentence; problems always use the alert glyph. */
  note: LucideIcon;
  problem: boolean;
}

export function lessonLabel(t: Messages, lesson: LessonRef): string {
  return lesson.lessonNumber ? t.common.courseLesson(lesson.courseName, lesson.lessonNumber) : lesson.courseName;
}

/** Nothing of the last recording is left: the ways out are in the settings. */
export const nothingSaved = (action: Extract<HeroAction, { kind: "fix" }>) => action.problem === "recordingFailed" && action.failure?.audioSaved === false;

function actionCopy(t: Messages, lang: Lang, { action, automatic }: Pick<Hero, "action" | "automatic">): ActionCopy {
  const a = t.today.action;
  switch (action.kind) {
    case "stop":
      if (action.waiting) return { label: a.stop, body: a.stopWaitingBody, icon: Square, note: MicOff, problem: true };
      return { label: a.stop, body: a.stopBody, icon: Square, note: HardDrive, problem: false };
    case "fix":
      if (action.problem === "microphone") return { label: a.fixMic, body: a.fixMicBody, icon: Settings, note: CircleAlert, problem: true };
      if (action.problem === "recorderStopped") return { label: a.fixRecorder, body: a.fixRecorderBody, icon: Mic, note: CircleAlert, problem: true };
      return {
        label: nothingSaved(action) ? a.fixLost : t.settings.recording.recover,
        body: action.failure ? recordingWords(lang, action.failure) : a.fixFailedBody,
        icon: nothingSaved(action) ? Settings : LifeBuoy,
        note: CircleAlert,
        problem: true,
      };
    case "review":
      return { label: a.review, body: a.reviewBody(lessonLabel(t, action.lesson)), icon: FileSearch, note: FilePen, problem: false };
    case "generate":
      return { label: a.generate, body: a.generateBody(lessonLabel(t, action.lesson)), icon: FilePen, note: CircleCheck, problem: false };
    case "process":
      return { label: t.lesson.transcribeAndNotes, body: a.processBody(lessonLabel(t, action.lesson)), icon: FilePen, note: AudioLines, problem: false };
    case "record":
      return { label: a.record, body: automatic ? a.recordsItself : a.recordBody, icon: Mic, note: automatic ? CircleCheck : CalendarPlus, problem: false };
  }
}

export interface TodayHeroProps {
  hero: Hero;
  now: Date;
  busy: boolean;
  /** Why the last thing the button did went wrong. */
  failed: string | null;
  onAction: (action: HeroAction) => void;
}

/** Light paper panel with the coral bookmark: the next (or live) lesson and the screen's one primary action. */
export function TodayHero({ hero, now, busy, failed, onAction }: TodayHeroProps) {
  const { t, lang, format } = useI18n();
  const titleId = useId();
  const copy = actionCopy(t, lang, hero);
  const lesson = hero.lesson;

  let label: string;
  if (hero.mode === "live") label = t.today.hero.recordingNow;
  else if (lesson && !hero.isToday) label = t.today.hero.nextOn(format.dayLong(lesson.start));
  else label = t.today.hero.nextLesson;

  const meta: string[] = [];
  if (lesson?.lessonNumber) meta.push(t.common.lesson(lesson.lessonNumber));
  if (lesson && hero.mode === "live" && hero.startedAt) meta.push(t.today.hero.startedAt(format.time(hero.startedAt)));
  else if (lesson) meta.push(format.timeRange(lesson.start, lesson.end));
  if (lesson && hero.mode === "next" && hero.isToday) meta.push(lesson.start > now ? t.today.hero.startsIn(format.relative(lesson.start, now)) : t.today.hero.startedAt(format.time(lesson.start)));

  const elapsed = hero.mode === "live" && hero.startedAt ? format.clock((now.getTime() - hero.startedAt.getTime()) / 1000) : null;

  return (
    <section className={cx(styles.hero, "surface-inverse")} aria-labelledby={titleId}>
      <span className={styles.bookmark} aria-hidden="true" />
      {/* Nothing scheduled: the title says it, there is no lesson to introduce. */}
      {hero.mode !== "none" && (
        <div className={styles.heroTop}>
          {/* Live: the pulsing chip says it all; a text label would repeat it. */}
          {hero.mode !== "live" && <p className={styles.heroLabel}>{label}</p>}
          {hero.mode === "live" && hero.recorderChip.status === "RECORDING" && <span className="visually-hidden">{label}</span>}
          <StatusChip kind={hero.recorderChip.kind} status={hero.recorderChip.status} />
        </div>
      )}
      <div className={styles.heroMain}>
        <div>
          <h2 id={titleId} className={styles.heroTitle}>
            {lesson ? lesson.courseName : t.today.hero.noneScheduled}
          </h2>
          <p className={styles.heroMeta}>
            {lesson
              ? meta.map((part, index) => (
                  <span key={part}>
                    {index > 0 && (
                      <span className={styles.sep} aria-hidden="true">
                        ·
                      </span>
                    )}
                    {part}
                  </span>
                ))
              : t.today.hero.noneScheduledBody}
          </p>
        </div>
        {elapsed && (
          <div className={styles.timer}>
            <span className={styles.timerValue} role="timer" aria-label={`${t.today.hero.elapsed} ${elapsed}`}>
              {elapsed}
            </span>
            <span className={styles.timerLabel} aria-hidden="true">
              {t.today.hero.elapsed}
            </span>
          </div>
        )}
      </div>
      <div className={styles.heroFooter}>
        <p className={styles.heroNext}>
          <Icon icon={copy.note} size={20} className={cx(styles.heroNextIcon, copy.problem && styles.heroNextProblem)} />
          <span>{copy.body}</span>
        </p>
        <div className={styles.heroButtons}>
          {/* Notes can wait, a lecture that is starting cannot. */}
          {hero.mode !== "live" && ["review", "generate", "process"].includes(hero.action.kind) && (
            <Button variant="outline" icon={Mic} disabled={busy} onClick={() => onAction({ kind: "record" })}>
              {t.today.action.record}
            </Button>
          )}
          <Button variant="primary" icon={copy.icon} loading={busy} onClick={() => onAction(hero.action)}>
            {copy.label}
          </Button>
        </div>
      </div>
      {failed && <Banner tone="danger">{failed}</Banner>}
    </section>
  );
}
