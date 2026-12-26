import { useId, useRef, useState } from "react";

import { Banner, Button, Disclosure, Segmented } from "../../components";
import { useI18n } from "../../i18n";
import type { CaptureSource } from "../../rpc";
import { shallowEqual, useActions, useAppState } from "../../state";
import type { ActionResult } from "../../state/result";
import { CourseChoice } from "../courses/CourseChoice";
import { courseList } from "../courses/model";
import { askNewCourse, type Waiting } from "../onboarding/newCourse";
import { PlacedError } from "../PlacedError";
import { usePlacedError } from "../usePlacedError";
import { useWhy } from "../useWhy";
import { EverythingQuestion } from "./CalendarQuestions";
import { CalendarSearch } from "./CalendarSearch";
import { TitleGroup } from "./TitleGroup";
import { calendarTitles, unasked, type TitleRow } from "./titles";
import styles from "./CalendarTitles.module.css";

export interface CalendarTitlesProps {
  source: CaptureSource;
  now: Date;
  /** The name or the words that were being given a course, before leaving to add one. */
  waiting?: Extract<Waiting, { kind: "title" | "search" }> | null;
}

/** Saves a choice and says how it went. `done`: what to say, or null for a refusal that is already said. False when it was not made. */
export type Change = <T>(key: string, work: Promise<ActionResult<T>>, done: (value: T) => string | null, failure?: string) => Promise<boolean>;

/** What a calendar records and what it does not, by name, and the way to change it: the same in the first setup and in Settings. */
export function CalendarTitles({ source, now, waiting = null }: CalendarTitlesProps) {
  const { t } = useI18n();
  const words = t.calendar.titles;
  const actions = useActions();
  const why = useWhy();
  const { dashboard, config, route } = useAppState((state) => ({ dashboard: state.capture.dashboard, config: state.config.config, route: state.ui.route }), shallowEqual);
  const [asking, setAsking] = useState(() => (waiting?.kind === "title" && waiting.source === source.sourceID ? { title: waiting.title, course: waiting.course ?? "", missing: false } : null));
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, place] = usePlacedError();
  const section = useRef<HTMLDivElement>(null);
  if (!dashboard) return null;

  const courses = courseList({ config, dashboard });
  const titles = calendarTitles(source, dashboard, courses, now);
  const events = unasked(source);

  const change: Change = async (key, work, done, failure = words.failed) => {
    place(null);
    setBusy(key);
    const result = await work;
    setBusy(null);
    if (!result.ok) {
      place(why(result, failure));
      return false;
    }
    const message = done(result.value);
    if (message === null) return false;
    setAsking(null);
    actions.ui.toast({ message, tone: "success" });
    // The button that was pressed is gone with its row.
    section.current?.focus({ preventScroll: true });
    return true;
  };

  const assign = (row: TitleRow) => {
    const course = courses.find((candidate) => candidate.code === asking?.course);
    if (!course || !row.recordingId) return setAsking((current) => current && { ...current, missing: true });
    // One is enough: the rule gives the course to all those with its name, each with the number in its title.
    void change(row.title, actions.capture.assignCourse([{ recordingId: row.recordingId, takesRules: true }], course.code, { match: row.title, exact: true }), (outcome) => {
      if (outcome === "assigned") return words.done(row.title, course.name);
      place(words.later);
      return null;
    });
  };

  const group = (heading: string, rows: readonly TitleRow[]) =>
    rows.length > 0 && (
      <TitleGroup
        heading={heading}
        rows={rows}
        asked={asking?.title ?? null}
        render={(row) => (
          <Title
            key={row.key}
            row={row}
            busy={busy}
            asking={asking?.title === row.title && row.courseCode === null}
            onAsk={() => {
              place(null);
              // With one course alone there is nothing to look for.
              setAsking(asking?.title === row.title ? null : { title: row.title, course: courses.length === 1 ? (courses[0]?.code ?? "") : "", missing: false });
            }}
            onLeaveOut={() => void change(row.title, actions.capture.excludeTitle(source.sourceID, row.title), () => words.left(row.title))}
          >
            <p>{words.whichCourse(row.title)}</p>
            <CourseChoice
              value={asking?.course ?? ""}
              courses={courses}
              missing={asking?.missing}
              disabled={busy !== null}
              onChange={(course) => setAsking({ title: row.title, course, missing: false })}
              onNew={() => askNewCourse(actions.ui, route, { name: row.title, waiting: { kind: "title", source: source.sourceID, title: row.title, course: asking?.course || null } })}
            />
            {courses.length > 0 && (
              <Button size="sm" variant="soft" loading={busy === row.title} disabled={busy !== null} onClick={() => assign(row)}>
                {words.submit}
              </Button>
            )}
          </Title>
        )}
      />
    );

  return (
    <div ref={section} tabIndex={-1} role="group" aria-label={source.label} className={styles.titles}>
      {events > 0 && <EverythingQuestion source={source} events={events} />}
      <Segmented
        label={words.mode}
        // An older calendar with its own rules takes only the lessons that they name.
        value={source.importMode === "all_timed" ? "all_timed" : "courses"}
        options={[
          { value: "courses", label: words.courses },
          { value: "all_timed", label: words.all },
        ]}
        onChange={(mode) => void change("mode", actions.capture.setImportMode(source.sourceID, mode), () => words.modeSaved, words.modeFailed)}
      />
      {titles && titles.recorded.length === 0 && titles.others.some((row) => row.recordingId && row.courseCode === null) && (
        <Banner tone="warning">
          {words.nothing} {words.nothingHint}
        </Banner>
      )}
      {titles && titles.recorded.length + titles.others.length === 0 && !source.code && !source.error && <p className={styles.line}>{words.empty}</p>}
      <PlacedError>{failed}</PlacedError>
      <CalendarSearch source={source} dashboard={dashboard} courses={courses} now={now} busy={busy} waiting={waiting?.kind === "search" ? waiting : null} change={change} />
      {titles && group(words.recorded, titles.recorded)}
      {titles && group(words.others, titles.others)}
    </div>
  );
}

interface TitleProps {
  row: TitleRow;
  busy: string | null;
  asking: boolean;
  onAsk: () => void;
  onLeaveOut: () => void;
  /** The choice of its course. */
  children: React.ReactNode;
}

function Title({ row, busy, asking, onAsk, onLeaveOut, children }: TitleProps) {
  const { t, format } = useI18n();
  const words = t.calendar.titles;
  const id = useId();
  const next = `${format.dayShort(row.next)}, ${format.time(row.next)}`;
  const flags = { clash: t.calendar.flags.clash, excluded: t.calendar.flags.excluded };
  const lines = [
    ...(row.courseName && row.courseName !== row.title ? [row.title] : []),
    ...(row.records > 0 && !row.courseCode ? [words.noCourse] : []),
    row.courseCode ? words.lessons(row.records || row.count, next) : words.events(row.records || row.count, next),
  ];
  return (
    <li className={styles.row}>
      <div className={styles.head}>
        <div className={styles.text}>
          <p id={id} className={styles.name}>
            {row.courseName ?? row.title}
          </p>
          <p className={styles.line}>{lines.join(" · ")}</p>
          {row.records > 0 && row.count > row.records && <p className={styles.line}>{words.except(row.count - row.records)}</p>}
          {row.records === 0 && row.courseCode && <p className={styles.line}>{words.noneRecorded}</p>}
        </div>
        {row.recordingId && (
          <div className={styles.actions}>
            {row.courseCode === null && (
              <Button size="sm" variant={row.records > 0 ? "ghost" : "soft"} about={id} aria-expanded={asking} disabled={busy !== null} onClick={onAsk}>
                {row.records > 0 ? words.chooseCourse : words.isLesson}
              </Button>
            )}
            {(row.courseCode !== null || row.records > 0) && (
              <Button size="sm" variant="ghost" about={id} loading={busy === row.title && !asking} disabled={busy !== null} onClick={onLeaveOut}>
                {words.notLesson}
              </Button>
            )}
          </div>
        )}
      </div>
      {asking && <div className={styles.ask}>{children}</div>}
      <Disclosure label={words.dates}>
        <ul role="list" className={styles.dates}>
          {row.dates.map((date) => (
            <li key={date.id}>
              {format.dayShort(date.start)}, {format.timeRange(date.start, date.end)}
              {date.flag && ` · ${flags[date.flag]}`}
            </li>
          ))}
        </ul>
      </Disclosure>
    </li>
  );
}
