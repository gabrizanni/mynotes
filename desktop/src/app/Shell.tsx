import { Activity, CalendarDays, FolderOpen, LibraryBig, Megaphone, MessagesSquare, NotebookPen, Settings } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import logo from "../assets/brand/mynotes-logo-256.png";
import { Sidebar, ToastRegion, type SidebarItem } from "../components";
import { AssistantPanel } from "../features/assistant";
import { CourseMenu } from "../features/courses/CourseMenu";
import { useCourseList } from "../features/courses/useCourseList";
import { FeedbackDialog } from "../features/feedback";
import { UpdateDialog } from "../features/update/UpdateDialog";
import { CommandPalette } from "../features/palette"; // ⌘/Ctrl K
import { useT } from "../i18n";
import { cx } from "../design/cx";
import { routeForSection, routeToHash, sectionOf, shallowEqual, useActions, useAppState } from "../state";
import { OldApps } from "./OldApps";
import { RecorderStatus } from "./RecorderStatus";
import { AppRoutes } from "./Routes";
import styles from "./Shell.module.css";
import { UpdateNotice } from "./UpdateNotice";
import { shortcutLabel } from "./platform";
import { useHashRoute } from "./useHashRoute";
import { usePagePlace } from "./usePagePlace";
import { useRecordRequest } from "./useRecordRequest";
import { useShortcuts } from "./useShortcuts";
import { useUpdateSearch } from "./useUpdateSearch";

/** Under this width the assistant takes the place of the page (Shell.module.css). */
const SIDE_BY_SIDE = "(min-width: 824px)";

/** Window layout: sidebar (232 px, icons only when the assistant needs the room) · page · assistant dock (right, ⌘J). */
export function Shell() {
  useHashRoute();
  useShortcuts();
  useRecordRequest();
  useUpdateSearch();
  const t = useT();
  const mainId = useId();
  const { ui } = useActions();
  const { route, assistantOpen, toasts, updating } = useAppState(
    (state) => ({ route: state.ui.route, assistantOpen: state.ui.assistantOpen, toasts: state.ui.toasts, updating: state.update.dialog }),
    shallowEqual,
  );
  const place = usePagePlace(route);
  const [reporting, setReporting] = useState(false);
  // The student goes to another page: they must see it, not the assistant over it.
  const page = useRef(route);
  useEffect(() => {
    if (page.current === route) return;
    page.current = route;
    if (window.matchMedia?.(SIDE_BY_SIDE).matches === false) ui.setAssistantOpen(false);
  }, [route, ui]);
  const courses = useCourseList();
  const attention = useAppState((state) => (state.queue.status?.jobs ?? []).filter((job) => ["FAILED", "NEEDS_REVIEW", "INTERRUPTED"].includes(job.status)).length);

  const active = sectionOf(route);
  const items: SidebarItem[] = [
    { id: "today", label: t.nav.today, icon: NotebookPen, href: routeToHash(routeForSection("today")), shortcut: shortcutLabel("1") },
    { id: "calendar", label: t.nav.calendar, icon: CalendarDays, href: routeToHash(routeForSection("calendar")), shortcut: shortcutLabel("2") },
    {
      id: "courses",
      label: t.nav.courses,
      icon: FolderOpen,
      href: routeToHash(routeForSection("courses")),
      shortcut: shortcutLabel("3"),
      children: courses.map((course) => ({
        id: course.code,
        label: course.name,
        href: routeToHash({ name: "course", code: course.code, tab: "lessons" }),
        current: route.name === "course" && route.code === course.code,
        menu: <CourseMenu code={course.code} name={course.name} size="sm" />,
      })),
    },
    { id: "library", label: t.nav.library, icon: LibraryBig, href: routeToHash(routeForSection("library")), shortcut: shortcutLabel("4") },
    {
      id: "activity",
      label: t.nav.activity,
      icon: Activity,
      href: routeToHash(routeForSection("activity")),
      shortcut: shortcutLabel("5"),
      badge: { value: attention, label: t.nav.activityCount(attention) },
    },
  ];

  return (
    <div className={cx(styles.shell, assistantOpen && styles.withDock)}>
      <a className={styles.skip} href={`#${mainId}`} onClick={(event) => {
        event.preventDefault();
        document.getElementById(mainId)?.focus();
      }}>
        {t.nav.skipToContent}
      </a>
      <div className={styles.sidebar}>
        <Sidebar
          logoSrc={logo}
          items={items}
          activeId={active}
          status={<RecorderStatus />}
          actions={[
            { label: t.nav.assistant, icon: MessagesSquare, shortcut: shortcutLabel("J"), pressed: assistantOpen, onSelect: () => ui.toggleAssistant() },
            { label: t.nav.settings, icon: Settings, shortcut: shortcutLabel(","), pressed: route.name === "settings", onSelect: () => ui.navigate({ name: "settings", section: "assistant" }) },
            { label: t.feedback.action, icon: Megaphone, onSelect: () => setReporting(true) },
          ]}
        />
      </div>
      <main id={mainId} className={styles.main} tabIndex={-1} {...place}>
        <div className={styles.content}>
          <UpdateNotice />
          <OldApps />
          <AppRoutes route={route} />
        </div>
      </main>
      <div className={styles.toasts}>
        <ToastRegion toasts={toasts} onDismiss={ui.dismissToast} />
      </div>
      {assistantOpen && (
        <div className={styles.dock}>
          <AssistantPanel />
        </div>
      )}
      {/* command palette, mounted once for the whole window */}
      <CommandPalette />
      {reporting && <FeedbackDialog onClose={() => setReporting(false)} />}
      {/* outside the page: under the assistant, in a narrow window, the page is hidden */}
      {updating && <UpdateDialog />}
    </div>
  );
}
