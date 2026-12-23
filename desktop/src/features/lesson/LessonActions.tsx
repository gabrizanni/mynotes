import { FileAudio, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";

import { Banner, Button, Dialog, Menu, TextField, Toggle, type MenuItem } from "../../components";
import { useI18n } from "../../i18n";
import type { LessonEditPatch } from "../../rpc";
import { useActions, useRpc } from "../../state";
import { fileName } from "../courses/model";
import { draftOf, editPatch, previewEdit, saveEdit, validNumber, type EditPreview } from "./edit";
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
  const [open, setOpen] = useState<Open>(null);
  const [busy, setBusy] = useState(false);
  const { registryId } = lesson;

  const close = () => setOpen(null);

  const remove = async (id: string) => {
    setBusy(true);
    try {
      await rpc.call("library.editLesson", { edit: { action: "hide", id } });
      await actions.library.refresh();
      actions.ui.toast({ message: t.lesson.remove.removed, tone: "neutral" });
      close();
      actions.ui.navigate(lesson.courseCode ? { name: "course", code: lesson.courseCode, tab: "lessons" } : { name: "library", course: null, q: "", unassigned: false });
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
        title={t.lesson.remove.title}
        description={t.lesson.remove.body}
        footer={
          <>
            <Button variant="ghost" onClick={close}>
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

/** Title and day. When the engine reports consequences, a second step shows them before saving. */
function EditDialog({ lesson, registryId, onClose }: { lesson: LessonDetail; registryId: string; onClose: () => void }) {
  const { t } = useI18n();
  const e = t.lesson.edit;
  const actions = useActions();
  const rpc = useRpc();
  const [draft, setDraft] = useState(() => draftOf(lesson));
  const [review, setReview] = useState<Review | null>(null);
  const [renaming, setRenaming] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsNumber = lesson.number === null;
  const complete = draft.title.trim() !== "" && (draft.day !== "" || lesson.startsAt === null) && (!needsNumber || validNumber(draft.number));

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
      const patch = editPatch(lesson, draft);
      if (Object.keys(patch).length === 0) {
        onClose();
        return;
      }
      const preview = await previewEdit(rpc, registryId, patch);
      if (preview.kind === "conflict") setError(e.conflict);
      else if (preview.renames.length > 0) {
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
