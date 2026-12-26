import { FileAudio, FileText, FolderCheck, LibraryBig, Plus, Search, SearchX } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useNow } from "../../app/useNow";
import { Banner, Button, Card, EmptyState, FilterChip, Icon, List, ListRow, Menu, PageHeader, Select, Sheet, StatusChip, TextField } from "../../components";
import { cx } from "../../design/cx";
import { useI18n } from "../../i18n";
import { isTauriRuntime } from "../../rpc/transports/tauri";
import { shallowEqual, useActions, useAppState, type AppState } from "../../state";
import { useWhy } from "../useWhy";
import type { Route } from "../../state/routes";
import { courseList, fileName } from "../courses/model";
import { pickFiles } from "../lesson/platform";
import { askNewCourse, consumeWaiting } from "../onboarding/newCourse";
import { ImportDialog, type ImportRequest } from "./ImportDialog";
import { consumeImportRequest } from "./importRequest";
import { itemLabel, LibraryDetail } from "./LibraryDetail";
import { looseFiles } from "./assignment";
import { AssignDialog, type AssignDialogProps } from "./AssignDialog";
import { buildItems, deriveLibrary, followItem, type LibraryItem } from "./model";
import { TRANSCRIPT_EXTENSIONS } from "./transcripts";
import { useAudioExtensions } from "./useAudioExtensions";
import { usePathDrop } from "./usePathDrop";
import styles from "./Library.module.css";

const select = (state: AppState) => ({
  library: state.library.library,
  load: state.library.load,
  dashboard: state.capture.dashboard,
  config: state.config.config,
  jobsById: state.jobs.byId,
  jobOrder: state.jobs.order,
});

/** The split view needs room for both columns (UX-SPEC §1): of the page, which the assistant narrows, not of the window. */
const WIDE = 788;

function useWide(): [boolean, (element: HTMLElement | null) => void] {
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    if (!frame || typeof ResizeObserver === "undefined") return undefined;
    const measure = () => setWide(frame.clientWidth >= WIDE);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [frame]);
  return [wide, setFrame];
}

/** How far the lesson has come: its course, its recording, its transcript, then its notes. */
function rowChip(item: LibraryItem) {
  if (item.unassigned) return <StatusChip kind="recording" status="NEEDS_COURSE" />;
  if (item.upcoming) return <StatusChip kind="recording" status={item.upcoming} />;
  if (item.notes) return <StatusChip kind={item.notes.chip.kind} status={item.notes.chip.status} />;
  return <StatusChip kind="transcription" status={item.transcription} />;
}

/** Library (UX-SPEC §3): search, filters, list and details, drag files anywhere to import. */
export function LibraryPage({ route }: { route: Extract<Route, { name: "library" }> }) {
  const { t, lang, format } = useI18n();
  const actions = useActions();
  const why = useWhy();
  const { library, load, dashboard, config, jobsById, jobOrder } = useAppState(select, shallowEqual);
  const jobs = useMemo(() => jobOrder.flatMap((id) => jobsById[id] ?? []), [jobOrder, jobsById]);
  const courses = useMemo(() => courseList({ config, dashboard }), [config, dashboard]);
  const [wide, frame] = useWide();
  const now = useNow();

  const [q, setQ] = useState(route.q);
  const [course, setCourse] = useState<string | null>(route.course);
  const [unassigned, setUnassigned] = useState(route.unassigned);
  const [hidden, setHidden] = useState(false);
  // Back from adding a course: what was waiting for it is open again, as it was left.
  const [waiting] = useState(() => consumeWaiting("recording", "sort"));
  const recording = waiting?.kind === "recording" ? waiting : null;
  const [selectedId, setSelectedId] = useState<string | null>(recording?.item ?? null);
  const [importing, setImporting] = useState<ImportRequest | null>(() => (consumeImportRequest() ? { kind: "choose" } : null));
  const [verifying, setVerifying] = useState(false);
  const [sorting, setSorting] = useState<{ waiting: AssignDialogProps["waiting"] } | null>(waiting?.kind === "sort" ? { waiting } : null);
  const fileInput = useRef<HTMLInputElement>(null);

  // A link from another screen (Today's "Needs a course") changes the route while mounted.
  useEffect(() => {
    setQ(route.q);
    setCourse(route.course);
    setUnassigned(route.unassigned);
  }, [route.q, route.course, route.unassigned]);
  // The address keeps the search: coming back from a lesson finds the same list.
  useEffect(() => actions.ui.navigate({ name: "library", course, q, unassigned }), [actions, course, q, unassigned]);

  const extensions = useAudioExtensions();
  const startImport = (paths: string[]) => {
    if (paths.length > 0) setImporting({ kind: "paths", paths });
  };
  const dragging = usePathDrop(startImport, importing === null);

  const model = useMemo(() => deriveLibrary(library, courses, { q, course, unassigned, hidden }, { dashboard, now, config, jobs }), [library, courses, q, course, unassigned, hidden, dashboard, now, config, jobs]);
  // Whatever the search and the filters: all the ones to sort.
  const loose = useMemo(() => looseFiles(buildItems(library, courses, { dashboard, now, config, jobs })), [library, courses, dashboard, now, config, jobs]);
  // On a wide window the first item opens by itself, and then stays: a recording that arrives later
  // must not slip under a form the student is filling in.
  const shown = useRef<LibraryItem | null>(null);
  const kept = selectedId !== null || wide ? followItem(model.items, shown.current) : null;
  const selected: LibraryItem | null = model.items.find((item) => item.id === selectedId) ?? kept ?? (wide ? (model.items[0] ?? null) : null);
  shown.current = selected;
  // With nothing in it at all, no filter is to blame.
  const filtered = model.total + model.counts.hidden > 0 && (q.trim() !== "" || course !== null || unassigned || hidden);

  // The backend needs real paths: the app asks its native dialog, the browser mock takes names.
  const choose = async () => {
    if (!isTauriRuntime()) {
      fileInput.current?.click();
      return;
    }
    try {
      startImport(await pickFiles({ title: t.library.importAudio, multiple: true, extensions: [...extensions, ...TRANSCRIPT_EXTENSIONS] }));
    } catch {
      actions.ui.toast({ message: t.common.chooseError, tone: "danger" });
    }
  };

  const verify = async () => {
    setVerifying(true);
    const result = await actions.library.verifyFiles();
    setVerifying(false);
    const unread = result.ok ? (result.value.not_read ?? []) : [];
    if (unread.length > 0) actions.ui.toast({ message: t.library.verifiedUnread(unread[0] ?? "", unread.length), tone: "warning", action: { label: t.library.importAudio, run: () => void choose() } });
    else actions.ui.toast(result.ok ? { message: t.library.verified, tone: "success" } : { message: why(result, t.library.verifyFailed), tone: "danger", action: { label: t.common.retry, run: () => void verify() } });
  };

  const clearFilters = () => {
    setQ("");
    setCourse(null);
    setUnassigned(false);
    setHidden(false);
  };

  const header = (
    <PageHeader
      title={t.library.title}
      subtitle={verifying ? t.library.verifying : model.ready ? `${t.library.count(model.items.length, model.total)} · ${t.library.dropHint}` : undefined}
      actions={
        <>
          {/* The lesson shown has the page's one primary button: what to do next with it. */}
          <Button variant={model.ready && wide && selected ? "outline" : "primary"} icon={FileAudio} onClick={() => void choose()}>
            {t.library.importAudio}
          </Button>
          <Menu trigger="icon" label={t.library.more} items={[{ id: "verify", label: t.library.verifyFiles, description: t.library.verifyHint, icon: FolderCheck, disabled: verifying, onSelect: () => void verify() }]} />
          <input
            ref={fileInput}
            type="file"
            accept={["audio/*", ...TRANSCRIPT_EXTENSIONS.map((extension) => `.${extension}`)].join(",")}
            multiple
            hidden
            data-testid="library-file-input"
            onChange={(event) => {
              const names = Array.from(event.target.files ?? []).map((file) => file.name);
              event.target.value = "";
              startImport(names);
            }}
          />
        </>
      }
    />
  );

  const dialog = (
    <>
      <ImportDialog request={importing} library={library} courses={courses} onClose={() => setImporting(null)} />
      {sorting && <AssignDialog files={loose} library={library} courses={courses} waiting={sorting.waiting} onClose={() => setSorting(null)} />}
    </>
  );

  if (!model.ready) {
    return (
      <>
        {header}
        {load.status === "error" ? (
          <Banner tone="danger" action={{ label: t.common.retry, onSelect: () => void actions.library.refresh() }}>
            {t.library.loadError}
          </Banner>
        ) : (
          <div className={styles.skeleton} aria-busy="true" aria-label={t.common.loading} />
        )}
        {dialog}
      </>
    );
  }

  const list =
    model.items.length === 0 ? (
      <div className={styles.emptyCard}>
        {filtered ? (
          <EmptyState icon={SearchX} title={t.library.noResults} body={t.library.noResultsBody} align="start" action={<Button variant="soft" onClick={clearFilters}>{t.library.clearFilters}</Button>} />
        ) : (
          <EmptyState
            icon={LibraryBig}
            title={t.library.empty}
            body={courses.length === 0 ? t.library.noCoursesBody : t.library.emptyBody}
            align="start"
            action={courses.length === 0 ? <Button variant="soft" icon={Plus} onClick={() => askNewCourse(actions.ui, route)}>{t.courses.addCourse}</Button> : undefined}
          />
        )}
      </div>
    ) : (
      <Card padding="none" className={styles.listCard}>
        <h2 className="visually-hidden">{t.library.results(model.items.length)}</h2>
        <List>
          {model.items.map((item) => {
            const date = item.date ? format.dayShort(item.date) : t.library.row.dateUnknown;
            const kind = item.onlyNotes ? t.library.row.onlyNotes : item.recordings.length === 0 ? (item.transcripts.length > 0 ? t.library.row.transcriptOnly : t.library.row.noAudio) : item.imported ? t.library.row.imported : t.library.row.recorded;
            const description = [date, item.duration ? format.minutes(item.duration) : null, kind].filter(Boolean).join(" · ");
            return (
              <li key={item.id}>
                <ListRow
                  title={itemLabel(t, item)}
                  description={description}
                  leading={<Icon icon={item.recordings.length === 0 ? FileText : FileAudio} size={16} />}
                  meta={rowChip(item)}
                  selected={wide && selected?.id === item.id}
                  chevron={!wide}
                  onSelect={() => setSelectedId(item.id)}
                />
              </li>
            );
          })}
        </List>
      </Card>
    );

  return (
    <>
      {header}
      {library?.unavailable?.map(({ folder, message, links }) => (
        <div key={folder} className={styles.away}>
          <Banner tone="warning">{lang === "it" ? message : links ? t.library.links(fileName(folder) ?? folder, links.names, links.more) : t.library.away(folder)}</Banner>
        </div>
      ))}
      <div className={styles.filters} role="search">
        <div className={styles.search}>
          <TextField label={t.library.search} hideLabel leadingIcon={Search} type="search" placeholder={t.library.searchPlaceholder} value={q} onChange={(event) => setQ(event.target.value)} />
        </div>
        <div className={styles.courseFilter}>
          <Select
            label={t.library.filterCourse}
            hideLabel
            value={course ?? ""}
            onChange={(event) => setCourse(event.target.value || null)}
            options={[{ value: "", label: t.library.allCourses }, ...courses.map((option) => ({ value: option.code, label: option.name }))]}
          />
        </div>
        <FilterChip label={t.library.filterUnassigned} pressed={unassigned} count={model.counts.unassigned} onChange={setUnassigned} />
        <FilterChip label={t.library.filterHidden} pressed={hidden} count={model.counts.hidden} onChange={setHidden} />
      </div>

      {/* One by one is enough for one: its details have the form. */}
      {loose.length > 1 && (
        <div className={styles.sort}>
          <Banner tone="info" action={{ label: t.library.assign.open, onSelect: () => setSorting({ waiting: null }) }}>
            {t.library.assign.banner(loose.length)}
          </Banner>
        </div>
      )}

      <div ref={frame} className={cx(styles.split, wide && styles.splitWide)}>
        {list}
        {wide && (
          <aside className={styles.detailPane} aria-label={selected ? itemLabel(t, selected) : t.library.detail.empty}>
            {selected ? <LibraryDetail key={selected.id} item={selected} courses={courses} waiting={recording} /> : <p className={styles.detailEmpty}>{t.library.detail.empty}</p>}
          </aside>
        )}
      </div>

      {!wide && (
        <Sheet open={selected !== null} onClose={() => setSelectedId(null)} title={selected ? itemLabel(t, selected) : ""}>
          {selected && <LibraryDetail key={selected.id} item={selected} courses={courses} waiting={recording} headingLevel={3} />}
        </Sheet>
      )}

      {dragging &&
        createPortal(
          <div className={styles.dropOverlay} aria-hidden="true">
            <div className={styles.dropCard}>
              <Icon icon={FileAudio} size={24} />
              <p className={styles.dropTitle}>{t.library.dropOverlay}</p>
              <p className={styles.dropBody}>{t.library.dropOverlayBody}</p>
            </div>
          </div>,
          document.body,
        )}
      {dialog}
    </>
  );
}
