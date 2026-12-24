import { FileAudio, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";

import { Banner, Button, Dialog, Menu, Select, TextField, Toggle, type MenuItem } from "../../components";
import { useI18n } from "../../i18n";
import type { LibraryLesson } from "../../rpc";
import { lectureIdOf, publishedNotes } from "../../rpc/lessons";
import { useActions, useAppState, useRpc } from "../../state";
import { courseList, fileName } from "../courses/model";
import { draftOf, editPatch, movesLesson, namesLesson, previewEdit, saveEdit, validNumber, type EditPreview, type LessonEditRequest } from "./edit";
import { LinkRecording } from "./LinkRecording";
import type { LessonDetail } from "./model";
import styles from "./Lesson.module.css";

type Open = "edit" | "recording" | "remove" | null;

/** The ⋯ menu of the lesson header and its dialogs (Edit, Add audio or transcript, Remove). */
export function LessonActions({ lesson }: { lesson: LessonDetail }) {
  const { t } = useI18n();
  const m = t.lesson.menu;
  const actions = useActions();
  const rpc = useRpc();
  const route = useAppState((state) => state.ui.route);
  const [open, setOpen] = useState<Open>(null);
  const [busy, setBusy] = useState(false);
  const { registryId } = lesson;

  const close = () => setOpen(null);

  /** From the notice, when this page is already gone: its answer is another notice. */
  const undo = async (id: string) => {
    const result = await actions.library.restoreLesson(id);
    if (result.ok && result.value.kind === "restored") actions.ui.toast({ message: t.lesson.removed.restored, tone: "success" });
    else actions.ui.toast({ message: result.ok && result.value.kind === "taken" ? t.lesson.removed.taken(result.value.lesson.number ?? 0) : t.lesson.removed.error, tone: "danger" });
  };

  const remove = async (id: string) => {
    setBusy(true);
    try {
      await rpc.call("library.editLesson", { edit: { action: "hide", id } });
      await actions.library.refresh();
      actions.ui.toast({ message: t.lesson.remove.removed, tone: "neutral", action: { label: t.common.undo, run: () => void undo(id) } });
      close();
      actions.ui.navigateFrom(route, lesson.courseCode ? { name: "course", code: lesson.courseCode, tab: "lessons" } : { name: "library", course: null, q: "", unassigned: false });
    } catch {
      actions.ui.toast({ message: t.lesson.remove.error, tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  // Edit and Remove act on the library's own row; a lesson only the calendar knows has none yet.
  const items: MenuItem[] = [{ id: "recording", label: m.linkRecording, icon: FileAudio, onSelect: () => setOpen("recording") }];
  if (registryId) {
    items.unshift({ id: "edit", label: m.edit, icon: Pencil, onSelect: () => setOpen("edit") });
    items.push({ id: "remove", label: m.remove, icon: Trash2, tone: "danger", onSelect: () => setOpen("remove") });
  }

  return (
    <>
      <Menu trigger="icon" label={m.label} items={items} />
      {open === "edit" && registryId && <EditDialog lesson={lesson} registryId={registryId} onClose={close} />}
      <Dialog open={open === "recording"} onClose={close} title={t.lesson.link.recordingTitle} description={t.lesson.link.recordingBody}>
        <LinkRecording lesson={lesson} title={t.common.dropHere} body={t.lesson.link.formats} onLinked={close} />
      </Dialog>
      <Dialog
        open={open === "remove"}
        onClose={close}
        role="alertdialog"
        dismissible={!busy}
        title={t.lesson.remove.title}
        description={t.lesson.remove.body}
        footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={close}>
              {t.common.cancel}
            </Button>
            <Button variant="destructive" loading={busy} onClick={() => registryId && void remove(registryId)}>
              {t.lesson.remove.confirm}
            </Button>
          </>
        }
      />
    </>
  );
}

type Review = { request: LessonEditRequest; preview: Extract<EditPreview, { kind: "ready" }> };

/** Title, course, number and day. A new name can reach the lesson's files: a second step asks which, before saving. */
export function EditDialog({ lesson, registryId, onClose }: { lesson: LessonDetail; registryId: string; onClose: () => void }) {
  const { t } = useI18n();
  const e = t.lesson.edit;
  const actions = useActions();
  const rpc = useRpc();
  // The lesson can change under the form (a sync, another window): what the student edits is this.
  const [opened] = useState(lesson);
  const [draft, setDraft] = useState(() => draftOf(opened));
  const [review, setReview] = useState<Review | null>(null);
  const [renaming, setRenaming] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The lesson that has the number asked for. */
  const [taken, setTaken] = useState<LibraryLesson | null>(null);
  const route = useAppState((state) => state.ui.route);
  const config = useAppState((state) => state.config.config);
  const dashboard = useAppState((state) => state.capture.dashboard);
  const courses = courseList({ config, dashboard });
  const complete = draft.title.trim() !== "" && (draft.day !== "" || opened.startsAt === null) && draft.course !== "" && validNumber(draft.number);
  const moves = complete && movesLesson(editPatch(opened, draft, lesson));
  // The Word has no numbers to swap: each lesson's notes would pass for the other's.
  const canSwap = taken !== null && opened.number !== null && draft.course === opened.courseCode && !lesson.notes.inWord && !publishedNotes(taken)?.inWord;
  const change = (next: Partial<typeof draft>) => {
    setTaken(null);
    setDraft({ ...draft, ...next });
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setTaken(null);
    try {
      await work();
    } catch {
      // The token may be stale: go back to the fields, where Save asks for a new preview.
      setReview(null);
      void actions.library.refresh();
      setError(e.error);
    } finally {
      setBusy(false);
    }
  };

  const save = async ({ request, preview }: Review) => {
    await saveEdit(rpc, request, preview.token, [...renaming]);
    await actions.library.refresh();
    // The page was the old number's, which another lesson may have now.
    const id = movesLesson(request.patch) ? lectureIdOf(draft.course, Number(draft.number)) : null;
    if (id) actions.ui.navigateFrom(route, { name: "lesson", id });
    actions.ui.toast({ message: e.saved, tone: "success" });
    onClose();
  };

  const check = (swap = false) =>
    run(async () => {
      const patch = editPatch(opened, draft, lesson);
      if (Object.keys(patch).length === 0) {
        onClose();
        return;
      }
      const request = { id: registryId, patch, swap };
      const preview = await previewEdit(rpc, request);
      if (preview.kind === "conflict") {
        setTaken(preview.other);
        setError(e.taken(Number(draft.number), preview.other && !/^(lezione|lesson)\s+\d+$/i.test(preview.other.title) ? preview.other.title : null));
      }
      else if (namesLesson(patch) && preview.renames.length > 0) {
        setRenaming(new Set());
        setReview({ request, preview });
      } else await save({ request, preview });
    });

  const toggle = (path: string, on: boolean) => {
    const next = new Set(renaming);
    if (on) next.add(path);
    else next.delete(path);
    setRenaming(next);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!busy}
      title={e.title}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={review ? () => setReview(null) : onClose}>
            {review ? t.common.back : t.common.cancel}
          </Button>
          <Button variant="primary" loading={busy} disabled={!complete} onClick={() => void (review ? run(() => save(review)) : check())}>
            {e.save}
          </Button>
        </>
      }
    >
      <div className={styles.dialogFields}>
        {review ? (
          <>
            <p>{e.renames}</p>
            {review.preview.renames.map(({ path, target }) => (
              <Toggle key={path} label={fileName(target) ?? target} description={e.renameFrom(fileName(path) ?? path)} checked={renaming.has(path)} onChange={(on) => toggle(path, on)} disabled={busy} />
            ))}
          </>
        ) : (
          <>
            <TextField label={e.name} value={draft.title} maxLength={300} onChange={(event) => change({ title: event.target.value })} />
            <Select
              label={e.course}
              value={draft.course}
              options={[...(opened.courseCode ? [] : [{ value: "", label: e.chooseCourse, disabled: true }]), ...courses.map(({ code, name }) => ({ value: code, label: name }))]}
              onChange={(event) => change({ course: event.target.value })}
            />
            <TextField label={e.number} hint={opened.number === null ? e.numberHint : undefined} inputMode="numeric" value={draft.number} onChange={(event) => change({ number: event.target.value })} />
            <TextField label={e.date} type="date" value={draft.day} onChange={(event) => change({ day: event.target.value })} />
            {moves && lesson.notes.inWord && !error && <Banner tone="warning">{e.notesStay(opened.number)}</Banner>}
          </>
        )}
        {error && (
          <Banner tone="danger" action={canSwap ? { label: e.swap, onSelect: () => void check(true) } : undefined}>
            {error}
          </Banner>
        )}
      </div>
    </Dialog>
  );
}
