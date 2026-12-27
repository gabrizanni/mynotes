import { CalendarPlus, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useNow } from "../../app/useNow";
import { AnchoredPopover, Banner, Button, EmptyState, IconButton, PageHeader, Segmented } from "../../components";
import { useI18n } from "../../i18n";
import { shallowEqual, useActions, useAppState, type AppState } from "../../state";
import { PlacedError } from "../PlacedError";
import { usePlacedError } from "../usePlacedError";
import { useWhy } from "../useWhy";
import type { CalendarView, Route } from "../../state/routes";
import type { LibraryLesson } from "../../rpc";
import { lessonOfEvent } from "../../rpc/lessons";
import { courseList } from "../courses/model";
import { canDelete, RemoveLesson } from "../lesson/RemoveLesson";
import { calendarFormat, systemZone } from "./format";
import { consumeWaiting } from "../onboarding/newCourse";
import { LessonDialog, type LessonDraft } from "./LessonDialog";
import { LessonPopover } from "./LessonPopover";
import {
  calendarLessons,
  calendarTrouble,
  dayKey,
  displayZoneLabel,
  firstVisibleHour,
  monthCells,
  originalTimeLabel,
  parseDayKey,
  recorderTrouble,
  rivals,
  ruleOf,
  sameNumber,
  sameName,
  shiftAnchor,
  weekColumns,
  weekDays,
  type CalendarLesson,
} from "./model";
import { CalendarQuestions } from "./CalendarQuestions";
import { MonthView } from "./MonthView";
import { calendarQuestions } from "./titles";
import { WeekView } from "./WeekView";
import styles from "./Calendar.module.css";

const select = (state: AppState) => ({
  dashboard: state.capture.dashboard,
  library: state.library.library,
  load: state.capture.load,
  config: state.config.config,
});

export interface CalendarPageProps {
  route: Extract<Route, { name: "calendar" }>;
  /** Display zone; the computer's own by default (tests pin it). */
  zone?: string;
}

/** Calendar (UX-SPEC §3): week with a now-line or month, lesson details, Schedule lesson. */
export function CalendarPage({ route, zone: zoneProp }: CalendarPageProps) {
  const { t, locale } = useI18n();
  const actions = useActions();
  const why = useWhy();
  const now = useNow(30_000);
  const zone = useMemo(() => zoneProp ?? systemZone(), [zoneProp]);
  const fmt = useMemo(() => calendarFormat(locale, zone), [locale, zone]);
  const { dashboard, library, load, config } = useAppState(select, shallowEqual);

  const anchor = useMemo(() => parseDayKey(route.date, zone) ?? now, [route.date, zone, now]);
  const lessons = useMemo(() => calendarLessons({ dashboard, library, now }), [dashboard, library, now]);
  const columns = useMemo(() => weekColumns(anchor, zone, lessons, now), [anchor, zone, lessons, now]);
  const cells = useMemo(() => (route.view === "month" ? monthCells(anchor, zone, lessons, now) : []), [route.view, anchor, zone, lessons, now]);
  const firstHour = useMemo(() => firstVisibleHour(columns), [columns]);

  // The recorder knows a course only after its next look at the configuration.
  const courses = useMemo(() => courseList({ config, dashboard }), [config, dashboard]);

  // Back from adding the course of a lesson: what was chosen in its details before.
  const [waiting] = useState(() => consumeWaiting("lesson"));
  const [opened, setOpen] = useState<{ lesson: CalendarLesson; anchor: HTMLElement; waiting?: typeof waiting } | null>(null);
  // As it is now: the recorder and the calendar go on while the panel is open.
  const current = opened && lessons.find((lesson) => lesson.id === opened.lesson.id);
  const open = opened && current ? { ...opened, lesson: current } : null;
  const [dialog, setDialog] = useState<{ editing: CalendarLesson | null } | null>(null);
  const [removing, setRemoving] = useState<LibraryLesson | null>(null);
  // The calendar of a university decides its own lessons: only those added here can be taken out.
  const openRow = open?.lesson.special ? lessonOfEvent(open.lesson.eventId, library) : null;
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"lesson" | "dialog" | "refresh" | "recorder" | null>(null);

  const go = useCallback(
    (view: CalendarView, date: Date | null) => {
      setOpen(null);
      actions.ui.navigate({ name: "calendar", view, date: date ? dayKey(date, zone) : null });
    },
    [actions, zone],
  );
  const closePopover = useCallback(() => setOpen(null), []);
  /** Not the panel of another lesson, opened while this one was being changed. */
  const closeOf = (lesson: CalendarLesson) => setOpen((now) => (now?.lesson.id === lesson.id ? null : now));

  // Today, and the pages of a new course, send here for one lesson: its panel opens as if the student had chosen it.
  const asked = lessons.find((lesson) => lesson.eventId === route.event);
  const askedId = asked?.eventId;
  const latest = useRef(asked);
  latest.current = asked;
  useEffect(() => {
    const element = [...document.querySelectorAll<HTMLElement>("[data-event]")].find((block) => block.dataset.event === askedId);
    if (!askedId || !element) return undefined;
    element.scrollIntoView?.({ block: "nearest" });
    // Scrolling closes the panel: it opens once this one is over.
    const frame = requestAnimationFrame(() => latest.current && setOpen({ lesson: latest.current, anchor: element, waiting }));
    return () => cancelAnimationFrame(frame);
  }, [askedId, waiting]);

  const refresh = async () => {
    setBusy("refresh");
    const result = await actions.capture.syncCalendars();
    setBusy(null);
    actions.ui.toast(
      result.ok
        ? { message: t.calendar.refreshed, tone: "success" }
        : { message: why(result, t.calendar.refreshFailed), tone: "danger", action: { label: t.common.retry, run: () => void refresh() } },
    );
  };

  const restore = async (lesson: CalendarLesson) => {
    setBusy("lesson");
    const result = await actions.capture.resetLesson(lesson.eventId);
    setBusy(null);
    if (!result.ok) return why(result, t.calendar.popover.restoreFailed);
    closeOf(lesson);
    actions.ui.toast({ message: t.calendar.popover.restored, tone: "success" });
    return null;
  };

  const toggleRecording = async (lesson: CalendarLesson, record: boolean) => {
    setBusy("lesson");
    const result = await actions.capture.editLesson(lesson.eventId, { recordingEnabled: record });
    setBusy(null);
    if (!result.ok) return why(result, t.calendar.popover.changeFailed);
    closeOf(lesson);
    actions.ui.toast({ message: record ? t.calendar.popover.recordOn : t.calendar.popover.skipped, tone: "neutral" });
    return null;
  };

  /** One recording at a time: the others at that hour are left out, that once. */
  const prefer = async (lesson: CalendarLesson) => {
    setBusy("lesson");
    let result: Awaited<ReturnType<typeof actions.capture.editLesson>> | null = null;
    for (const other of rivals(lesson, lessons)) {
      result = await actions.capture.editLesson(other.eventId, { recordingEnabled: false });
      if (!result.ok) break;
    }
    setBusy(null);
    if (result && !result.ok) return why(result, t.calendar.popover.changeFailed);
    closeOf(lesson);
    if (result) actions.ui.toast({ message: t.calendar.popover.recordOn, tone: "neutral" });
    return null;
  };

  /** Does what the notice says, here: as Today, which starts the recorder again. */
  const [asleep, place] = usePlacedError();
  const wakeRecorder = async (reason: "off" | "stopped" | "paused") => {
    place(null);
    setBusy("recorder");
    const result = reason === "paused" ? await actions.capture.setAutomatic(true) : await actions.capture.setEnabled(true);
    await actions.capture.refresh();
    setBusy(null);
    if (result.ok) actions.ui.toast({ message: t.calendar.recorder.on, tone: "success" });
    else place(why(result, t.calendar.recorder.failed));
  };

  const submit = async (draft: LessonDraft) => {
    const editing = dialog?.editing ?? null;
    const { changed } = draft;
    if (editing && !changed.title && !changed.time) return setDialog(null);
    setBusy("dialog");
    setDialogError(null);
    const result = editing
      ? // What is saved here no longer follows the calendar: a new name must not keep the old time.
        await actions.capture.editLesson(editing.eventId, {
          ...(changed.time ? { startsAt: draft.startsAt, endsAt: draft.endsAt, timezone: draft.timezone } : {}),
          ...(changed.title ? { title: draft.title } : {}),
        })
      : await actions.capture.addLesson({
          title: draft.title,
          startsAt: draft.startsAt,
          endsAt: draft.endsAt,
          timezone: draft.timezone,
          ...(draft.courseCode ? { courseCode: draft.courseCode, lessonNumber: draft.lessonNumber } : { unassigned: true }),
        });
    setBusy(null);
    if (!result.ok) {
      const number = draft.lessonNumber;
      const rows = editing || !number ? [] : (library?.lessons ?? []).filter((lesson) => lesson.course === draft.courseCode && lesson.number === number);
      const words = t.calendar.dialog;
      setDialogError(!number || rows.length === 0 ? words.failed : rows.every((lesson) => lesson.hidden) ? words.numberRemoved(number) : words.numberTaken(number));
      return;
    }
    setDialog(null);
    actions.ui.toast({ message: editing ? t.calendar.dialog.saved : t.calendar.dialog.added, tone: "success" });
  };

  const days = weekDays(anchor, zone);
  const first = days[0] ?? anchor;
  const last = days[6] ?? anchor;
  const month = route.view === "month";
  const period = month ? fmt.month(anchor) : fmt.week(first, last);
  const visibleCount = month ? cells.filter((cell) => cell.inMonth).reduce((sum, cell) => sum + cell.lessons.length, 0) : columns.reduce((sum, column) => sum + column.placements.length, 0);

  const recorder = recorderTrouble(lessons);
  const trouble = dashboard && calendarTrouble(dashboard);
  const questions = calendarQuestions(dashboard, now).length > 0;
  const ahead = lessons.filter((lesson) => lesson.plan !== null);
  // The flags of the lessons that are the exception, as they are written on them.
  const except = [...(ahead.some((lesson) => lesson.clash) ? [t.calendar.flags.clash] : []), ...(ahead.some((lesson) => lesson.excluded) ? [t.calendar.flags.excluded] : [])];
  // The zone of the grid is worth a word only where a lesson was written in another.
  const elsewhere = columns.some((column) => column.placements.some(({ item }) => originalTimeLabel(item.start, item.timezone, zone, locale) !== null));
  const said = [
    ...(ahead.length > 0 && !recorder ? [t.calendar.recordsAll(except)] : []),
    ...(elsewhere ? [t.calendar.zone(displayZoneLabel(anchor, zone, locale))] : []),
  ];
  const header = <PageHeader title={t.calendar.title} subtitle={said.join(" ")} />;

  if (!dashboard) {
    return (
      <>
        {header}
        {load.status === "error" ? (
          <Banner tone="danger" action={{ label: t.common.retry, onSelect: () => void actions.capture.refresh() }}>
            {t.calendar.loadError}
          </Banner>
        ) : (
          <div className={styles.skeleton} aria-busy="true" aria-label={t.common.loading} />
        )}
      </>
    );
  }

  const schedule = () => {
    setDialogError(null);
    setDialog({ editing: null });
  };
  const noCalendar = dashboard.sources.length === 0 && lessons.length === 0;

  return (
    <>
      {header}
      {!noCalendar && (
        <div className={styles.toolbar}>
          <div className={styles.toolbarNav}>
            <Button variant="outline" size="sm" onClick={() => go(route.view, null)}>
              {t.calendar.goToToday}
            </Button>
            <div className={styles.arrows}>
              <IconButton
                label={month ? t.calendar.previousMonth : t.calendar.previousWeek}
                icon={ChevronLeft}
                size="sm"
                onClick={() => go(route.view, shiftAnchor(anchor, route.view, -1, zone))}
              />
              <IconButton
                label={month ? t.calendar.nextMonth : t.calendar.nextWeek}
                icon={ChevronRight}
                size="sm"
                onClick={() => go(route.view, shiftAnchor(anchor, route.view, 1, zone))}
              />
            </div>
            <h2 className={styles.period} aria-live="polite">
              {period}
            </h2>
          </div>
          <div className={styles.toolbarActions}>
            <Segmented
              label={t.calendar.view}
              hideLabel
              value={route.view}
              onChange={(view) => go(view, anchor)}
              options={[
                { value: "week", label: t.calendar.week },
                { value: "month", label: t.calendar.month },
              ]}
            />
            <Button size="sm" variant="outline" icon={CalendarPlus} onClick={schedule}>
              {t.calendar.scheduleLesson}
            </Button>
            {dashboard.sources.length > 0 && <IconButton label={t.calendar.refresh} icon={RefreshCw} size="sm" variant="outline" disabled={busy === "refresh"} onClick={() => void refresh()} />}
          </div>
        </div>
      )}

      {(recorder ?? trouble ?? (questions || null)) && (
        <div className={styles.banners}>
          {recorder && (
            <Banner
              tone="warning"
              action={
                recorder === "microphone"
                  ? { label: t.calendar.recorder.action.microphone, onSelect: () => actions.ui.navigate({ name: "settings", section: "recording" }) }
                  : { label: t.calendar.recorder.action[recorder], onSelect: () => busy !== "recorder" && void wakeRecorder(recorder) }
              }
            >
              {t.calendar.recorder[recorder]}
            </Banner>
          )}
          {recorder && <PlacedError>{asleep}</PlacedError>}
          {trouble && (
            <Banner tone="warning" action={{ label: t.calendar.stale.action, onSelect: () => actions.ui.navigate({ name: "settings", section: "calendars" }) }}>
              {t.calendar.stale.message(trouble.labels, trouble.since && fmt.dayLong(trouble.since))}
            </Banner>
          )}
          {questions && <CalendarQuestions now={now} />}
        </div>
      )}

      {!noCalendar && visibleCount === 0 && <p className={styles.quietNote}>{month ? t.calendar.emptyMonth : t.calendar.empty}</p>}
      {noCalendar ? (
        <div className={styles.emptyCard}>
          <EmptyState
            icon={CalendarPlus}
            title={t.calendar.notConnected}
            body={t.calendar.emptyBody}
            align="start"
            action={
              <div className={styles.toolbarActions}>
                <Button variant="primary" onClick={() => actions.ui.navigate({ name: "settings", section: "calendars" })}>
                  {t.calendar.connectCalendar}
                </Button>
                <Button variant="ghost" icon={CalendarPlus} onClick={schedule}>
                  {t.calendar.scheduleLesson}
                </Button>
              </div>
            }
          />
        </div>
      ) : month ? (
        <MonthView cells={cells} fmt={fmt} openId={open?.lesson.id ?? null} onOpen={(lesson, element) => setOpen({ lesson, anchor: element })} onShowDay={(date) => go("week", date)} />
      ) : (
        <WeekView columns={columns} fmt={fmt} openId={open?.lesson.id ?? null} firstHour={firstHour} now={now} onOpen={(lesson, element) => setOpen({ lesson, anchor: element })} />
      )}

      <AnchoredPopover open={open !== null} anchor={open?.anchor ?? null} onClose={closePopover} title={open ? t.calendar.popover.label(open.lesson.courseName) : ""}>
        {open && (
          <LessonPopover
            key={open.lesson.id}
            lesson={open.lesson}
            rivals={rivals(open.lesson, lessons)}
            numbered={sameNumber(open.lesson, lessons)}
            same={sameName(open.lesson, lessons)}
            rule={ruleOf(open.lesson, lessons)}
            courses={courses}
            waiting={open.waiting}
            fmt={fmt}
            zone={zone}
            locale={locale}
            now={now}
            busy={busy === "lesson"}
            onClose={() => {
              const element = open.anchor;
              setOpen(null);
              element.focus();
            }}
            onRestore={() => restore(open.lesson)}
            onEdit={() => {
              setDialogError(null);
              setDialog({ editing: open.lesson });
              setOpen(null);
            }}
            onToggleRecording={(record) => toggleRecording(open.lesson, record)}
            onPrefer={() => prefer(open.lesson)}
            removal={
              openRow
                ? {
                    label: canDelete(openRow, dashboard) ? t.lesson.menu.delete : t.lesson.menu.remove,
                    onSelect: () => {
                      setRemoving(openRow);
                      setOpen(null);
                    },
                  }
                : undefined
            }
          />
        )}
      </AnchoredPopover>

      {removing && <RemoveLesson lesson={removing} onClose={() => setRemoving(null)} />}
      <LessonDialog
        open={dialog !== null}
        editing={dialog?.editing ?? null}
        courses={courses}
        zone={zone}
        now={now}
        busy={busy === "dialog"}
        error={dialogError}
        onClose={() => setDialog(null)}
        onSubmit={(draft) => void submit(draft)}
      />
    </>
  );
}
