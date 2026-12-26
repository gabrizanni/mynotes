import { ArrowLeft, FileAudio, FilePen, FolderOpen } from "lucide-react";
import { useMemo, useState } from "react";

import { Banner, Button, EmptyState, Icon, PageHeader, StatusChip, TabNav, Table, type TableColumn } from "../../components";
import { useI18n } from "../../i18n";
import { courseRevision } from "../../rpc/courses";
import { COURSE_PAGE_TABS, COURSE_SETTINGS_TABS, routeToHash, useActions, type Route } from "../../state";
import { GenerateSheet } from "../lesson";
import type { Chip } from "../lesson/model";
import { requestImport } from "../library/importRequest";
import { courseLessons, courseList, courseRecord, nextLessonOf, type LessonRow } from "./model";
import { CourseMenu } from "./CourseMenu";
import { FilesTab } from "./FilesTab";
import { GeneralTab } from "./GeneralTab";
import { NotesTab } from "./NotesTab";
import { ProfileTab } from "./ProfileTab";
import { StyleTab } from "./StyleTab";
import { useCoursesInput } from "./useCourses";
import styles from "./Courses.module.css";

/** Course workspace (UX-SPEC §3 Courses): Lessons · Notes. Its settings are apart: General · Style · Profile · Files. */
export function CoursePage({ route }: { route: Extract<Route, { name: "course" }> }) {
  const { t, format } = useI18n();
  const actions = useActions();
  const courses = useCoursesInput();
  const { input } = courses;
  const known = courseList(input).find((course) => course.code === route.code);
  const record = useMemo(() => courseRecord(input.config, route.code), [input.config, route.code]);
  const rows = useMemo(() => courseLessons(route.code, input), [route.code, input]);

  if (!known) {
    return (
      <>
        <PageHeader title={route.code} />
        {courses.failed ? (
          <Banner tone="danger" action={{ label: t.common.retry, onSelect: () => void actions.config.refresh() }}>
            {t.courses.list.loadError}
          </Banner>
        ) : input.config === null ? (
          <div className={styles.skeletonPanel} aria-busy="true" aria-label={t.common.loading} />
        ) : (
          <EmptyState
            icon={FolderOpen}
            title={t.courses.workspace.notFound}
            action={
              <Button variant="soft" onClick={() => actions.ui.navigate({ name: "courses" })}>
                {t.courses.workspace.backToCourses}
              </Button>
            }
          />
        )}
      </>
    );
  }

  const next = nextLessonOf(route.code, input.dashboard, input.now);
  const subtitle = [t.courses.list.lessons(rows.length), next ? t.courses.nextLesson(`${format.dayShort(next.start)} · ${format.time(next.start)}`) : null].filter(Boolean).join(" · ");
  const settings = COURSE_SETTINGS_TABS.some((tab) => tab === route.tab);

  return (
    <>
      {settings ? (
        <>
          <a className={styles.back} href={routeToHash({ name: "course", code: route.code, tab: "lessons" })}>
            <Icon icon={ArrowLeft} size={16} />
            {t.courses.workspace.backToCourse}
          </a>
          <PageHeader title={t.courses.workspace.settings} subtitle={known.name} />
        </>
      ) : (
        <PageHeader title={known.name} titleAction={<CourseMenu code={route.code} name={known.name} />} subtitle={subtitle} />
      )}
      <TabNav
        label={settings ? t.courses.workspace.settingsSections(known.name) : t.courses.workspace.sections(known.name)}
        current={route.tab}
        items={(settings ? COURSE_SETTINGS_TABS : COURSE_PAGE_TABS).map((tab) => ({ id: tab, label: t.courses.tabs[tab], href: routeToHash({ name: "course", code: route.code, tab }) }))}
      />
      <div className={styles.tabBody}>
        {route.tab === "lessons" && <LessonsTab code={route.code} name={known.name} rows={rows} />}
        {route.tab === "notes" && <NotesTab code={route.code} name={known.name} record={record} courses={courses} />}
        {route.tab === "general" && <GeneralTab key={route.code} code={route.code} record={record} revision={courseRevision(input.config, route.code)} />}
        {route.tab === "style" && <StyleTab key={route.code} code={route.code} record={record} revision={courseRevision(input.config, route.code)} />}
        {route.tab === "profile" && <ProfileTab code={route.code} record={record} revision={courseRevision(input.config, route.code)} />}
        {route.tab === "files" && <FilesTab key={route.code} code={route.code} name={known.name} record={record} input={input} />}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------------------------

const chipCell = (chip: Chip | null) => (chip ? <StatusChip kind={chip.kind} status={chip.status} /> : <span className={styles.mutedText}>—</span>);

function LessonsTab({ code, name, rows }: { code: string; name: string; rows: readonly LessonRow[] }) {
  const { t, format } = useI18n();
  const l = t.courses.lessons;
  const actions = useActions();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  // The lessons are those of the moment it opened: once they are being written, none is missing any more.
  const [sheet, setSheet] = useState<{ open: boolean; lectureIds: readonly string[] }>({ open: false, lectureIds: [] });
  const chosen = rows.filter((row) => selected.has(row.id)).sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  const needing = (need: LessonRow["notesNeed"]) => chosen.filter((row) => row.notesNeed === need).length;
  // The sheet can still transcribe what has no transcript; the engine refuses the others.
  const lectureIds = chosen.flatMap((row) => (row.lectureId && row.notesNeed !== "confirm" && row.notesNeed !== "none" ? [row.lectureId] : []));
  const missing = [...new Set(rows.flatMap((row) => (row.notesMissing && row.lectureId ? [row.lectureId] : [])))].reverse();
  const left = [
    needing("none") > 0 && l.onlyNotes(needing("none")),
    needing("transcript") > 0 && l.noTranscript(needing("transcript")),
    needing("number") > 0 && l.noNumber(needing("number")),
    needing("confirm") > 0 && l.toConfirm(needing("confirm")),
  ].filter((line) => line !== false);

  if (rows.length === 0) {
    const importOne = () => {
      requestImport();
      actions.ui.navigate({ name: "library", course: null, q: "", unassigned: false });
    };
    return (
      <EmptyState
        icon={FileAudio}
        title={l.empty}
        align="start"
        action={
          <Button variant="soft" onClick={importOne}>
            {t.today.empty.action}
          </Button>
        }
      />
    );
  }

  const columns: TableColumn<LessonRow>[] = [
    {
      key: "lesson",
      header: l.lesson,
      rowHeader: true,
      cell: (row) => (
        <a className={styles.rowLink} href={routeToHash({ name: "lesson", id: row.id })}>
          {row.number !== null ? t.common.lesson(row.number) : row.title}
        </a>
      ),
    },
    { key: "date", header: l.date, cell: (row) => <span className={styles.date}>{row.date ? format.dayShort(row.date) : "—"}</span> },
    { key: "recording", header: l.recording, cell: (row) => chipCell(row.chips.recording) },
    { key: "transcript", header: l.transcript, cell: (row) => chipCell(row.chips.transcript) },
    { key: "notes", header: l.notes, cell: (row) => chipCell(row.chips.notes) },
  ];

  return (
    <div className={styles.stack}>
      <div className={styles.selectionBar} aria-live="polite">
        {chosen.length === 0 ? (
          <>
            <p className={styles.mutedText}>{l.hint}</p>
            {missing.length > 0 && (
              <Button variant="primary" icon={FilePen} onClick={() => setSheet({ open: true, lectureIds: missing })}>
                {l.missing(missing.length)}
              </Button>
            )}
          </>
        ) : (
          <>
            <div className={styles.selectionText}>
              <p className={styles.selectionCount}>{l.selected(chosen.length)}</p>
              {left.map((line) => (
                <p key={line} className={styles.mutedText}>
                  {line}
                </p>
              ))}
            </div>
            <div className={styles.selectionActions}>
              <Button variant="ghost" onClick={() => setSelected(new Set())}>
                {l.clear}
              </Button>
              <Button variant="primary" icon={FilePen} disabled={lectureIds.length === 0} onClick={() => setSheet({ open: true, lectureIds })}>
                {l.generateFor(lectureIds.length || chosen.length)}
              </Button>
            </div>
          </>
        )}
      </div>
      <div className={styles.lessonsTable}>
        <Table
          caption={l.caption(name)}
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          selection={{
            selected,
            onChange: setSelected,
            rowLabel: (row) => (row.number === null ? l.selectNamed(row.title) : l.selectRow(row.number)),
            allLabel: l.selectAll,
          }}
        />
      </div>
      <GenerateSheet open={sheet.open} onClose={() => setSheet((current) => ({ ...current, open: false }))} courseCode={code} lectureIds={sheet.lectureIds} initialJobId={null} />
    </div>
  );
}
