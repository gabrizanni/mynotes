import { FileAudio, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";

import { Banner, Button, Dialog, Menu, TextField, Toggle, type MenuItem } from "../../components";
import { useI18n } from "../../i18n";
import type { LessonEditPatch } from "../../rpc";
import { useActions, useAppState, useRpc } from "../../state";
import { fileName } from "../courses/model";
import { draftOf, editPatch, namesLesson, previewEdit, saveEdit, validNumber, type EditPreview } from "./edit";
import { LinkRecording } from "./LinkRecording";
import type { LessonDetail } from "./model";
import styles from "./Lesson.module.css";

type Open = "edit" | "recording" | "remove" | null;

/** The ⋯ menu of the lesson header and its dialogs (Edit, Link recording, Remove). */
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
  // The engine edits lessons of a course only: the others get theirs in Library.
  const items: MenuItem[] = [{ id: "recording", label: m.linkRecording, icon: FileAudio, onSelect: () => setOpen("recording") }];
  if (registryId) {
    if (lesson.courseCode) items.unshift({ id: "edit", label: m.edit, icon: Pencil, onSelect: () => setOpen("edit") });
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

type Review = { patch: LessonEditPatch; preview: Extract<EditPreview, { kind: "ready" }> };

/** Title and day. A new name can reach the lesson's files: a second step asks which, before saving. */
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
  const needsNumber = opened.number === null;
  const complete = draft.title.trim() !== "" && (draft.day !== "" || opened.startsAt === null) && (!needsNumber || validNumber(draft.number));

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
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

  const save = async ({ patch, preview }: Review) => {
    await saveEdit(rpc, registryId, patch, preview.token, [...renaming]);
    await actions.library.refresh();
    actions.ui.toast({ message: e.saved, tone: "success" });
    onClose();
  };

  const check = () =>
    run(async () => {
      const patch = editPatch(opened, draft, lesson);
      if (Object.keys(patch).length === 0) {
        onClose();
        return;
      }
      const preview = await previewEdit(rpc, registryId, patch);
      if (preview.kind === "conflict") setError(e.conflict);
      else if (namesLesson(patch) && preview.renames.length > 0) {
        setRenaming(new Set());
        setReview({ patch, preview });
      } else await save({ patch, preview });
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
            <TextField label={e.name} value={draft.title} maxLength={300} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
            {needsNumber && <TextField label={e.number} hint={e.numberHint} inputMode="numeric" value={draft.number} onChange={(event) => setDraft({ ...draft, number: event.target.value })} />}
            <TextField label={e.date} type="date" value={draft.day} onChange={(event) => setDraft({ ...draft, day: event.target.value })} />
          </>
        )}
        {error && <Banner tone="danger">{error}</Banner>}
      </div>
    </Dialog>
  );
}
