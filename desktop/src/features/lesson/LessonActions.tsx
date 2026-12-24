import { AudioLines, CalendarX, CircleDashed, FileAudio, FileText, Pencil, RotateCw, Trash2 } from "lucide-react";
import { useState } from "react";

import { Banner, Button, Dialog, Menu, Select, TextField, Toggle, type MenuItem } from "../../components";
import { useI18n } from "../../i18n";
import type { LibraryLesson } from "../../rpc";
import { lectureIdOf, publishedNotes } from "../../rpc/lessons";
import { useActions, useAppState, useRpc } from "../../state";
import { useWhy } from "../useWhy";
import { courseList, fileName } from "../courses/model";
import { draftOf, editPatch, movesLesson, namesLesson, previewEdit, saveEdit, validNumber, type EditPreview, type LessonEditRequest } from "./edit";
import { LinkRecording } from "./LinkRecording";
import { LessonAudio } from "./LessonAudio";
import { LessonTexts } from "./LessonTexts";
import { canTranscribeAgain, isAhead, type LessonDetail } from "./model";
import { canDelete, RemoveLesson } from "./RemoveLesson";
import { TranscribeAgain } from "./TranscribeAgain";
import styles from "./Lesson.module.css";

type Open = "edit" | "recording" | "audio" | "texts" | "again" | "remove" | null;

/** The ⋯ menu of the lesson header and its dialogs (Edit, Add audio or transcript, Lesson audio, Lesson transcripts, Transcribe again, Remove). */
export function LessonActions({ lesson }: { lesson: LessonDetail }) {
  const { t } = useI18n();
  const m = t.lesson.menu;
  const actions = useActions();
  const why = useWhy();
  const route = useAppState((state) => state.ui.route);
  const [open, setOpen] = useState<Open>(null);
  const { registryId } = lesson;
  const row = useAppState((state) => state.library.library?.lessons?.find((item) => item.id === registryId) ?? null);
  const dashboard = useAppState((state) => state.capture.dashboard);

  const close = () => setOpen(null);

  /** From the menu, or from the notice that takes it back. */
  const mark = async (which: "cancelled" | "notRecorded", on: boolean) => {
    if (!registryId) return;
    const s = t.lesson.setAside;
    const result = await actions.library.markLesson(registryId, which, on);
    if (result.ok) await actions.capture.refresh(); // The calendar shows the mark, and the recorder follows it.
    if (!result.ok) actions.ui.toast({ message: why(result, s.error), tone: "danger" });
    else actions.ui.toast(on ? { message: s.marked[which], tone: "neutral", action: { label: t.common.undo, run: () => void mark(which, false) } } : { message: s.done, tone: "success" });
  };

  // Edit and Remove act on the library's own row; a lesson only the calendar knows has none yet.
  const items: MenuItem[] = [{ id: "recording", label: m.linkRecording, icon: FileAudio, onSelect: () => setOpen("recording") }];
  if (registryId) {
    items.push({ id: "audio", label: m.audio, icon: AudioLines, onSelect: () => setOpen("audio") });
    if (row && row.transcript_ids.length > 0) items.push({ id: "texts", label: m.texts, icon: FileText, onSelect: () => setOpen("texts") });
    if (canTranscribeAgain(lesson)) items.push({ id: "again", label: m.again, icon: RotateCw, onSelect: () => setOpen("again") });
    items.unshift({ id: "edit", label: m.edit, icon: Pencil, onSelect: () => setOpen("edit") });
    // A lesson with audio, text or notes took place. The card on the page takes a mark back.
    if (row && lesson.state === "noAudio" && !lesson.setAside) {
      items.push({ id: "cancelled", label: t.lesson.setAside.set.cancelled, icon: CalendarX, onSelect: () => void mark("cancelled", true) });
      if (row.date && !isAhead(row, { dashboard, now: new Date() })) items.push({ id: "not-recorded", label: t.lesson.setAside.set.notRecorded, icon: CircleDashed, onSelect: () => void mark("notRecorded", true) });
    }
    items.push({ id: "remove", label: row && canDelete(row, dashboard) ? m.delete : m.remove, icon: Trash2, tone: "danger", onSelect: () => setOpen("remove") });
  }

  return (
    <>
      <Menu trigger="icon" label={m.label} items={items} />
      {open === "edit" && registryId && <EditDialog lesson={lesson} registryId={registryId} onClose={close} />}
      {open === "audio" && registryId && <LessonAudio lesson={lesson} registryId={registryId} onClose={close} />}
      {open === "texts" && registryId && <LessonTexts lesson={lesson} registryId={registryId} onClose={close} />}
      {open === "again" && <TranscribeAgain lesson={lesson} onClose={close} />}
      <Dialog open={open === "recording"} onClose={close} title={t.lesson.link.recordingTitle} description={t.lesson.link.recordingBody}>
        <LinkRecording lesson={lesson} title={t.common.dropHere} body={t.lesson.link.formats} onLinked={close} />
      </Dialog>
      {open === "remove" && row && (
        <RemoveLesson
          lesson={row}
          onClose={close}
          onRemoved={() => actions.ui.navigateFrom(route, lesson.courseCode ? { name: "course", code: lesson.courseCode, tab: "lessons" } : { name: "library", course: null, q: "", unassigned: false })}
        />
      )}
    </>
  );
}

type Review = { request: LessonEditRequest; preview: Extract<EditPreview, { kind: "ready" }> };

/** Title, course, number, day and time. A new name can reach the lesson's files: a second step asks which, before saving. */
export function EditDialog({ lesson, registryId, onClose }: { lesson: LessonDetail; registryId: string; onClose: () => void }) {
  const { t } = useI18n();
  const e = t.lesson.edit;
  const actions = useActions();
  const why = useWhy();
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
  const wrongNumber = draft.number.trim() !== "" && !validNumber(draft.number);
  // Save waits for these, and says which: a lesson may have opened without them.
  const missing = [
    draft.title.trim() === "" && e.needs.title,
    draft.course === "" && e.needs.course,
    draft.number.trim() === "" && e.needs.number,
    draft.day === "" && (opened.startsAt !== null || draft.time !== "") && e.needs.date,
    draft.time === "" && opened.startsAt !== null && e.needs.time,
  ].filter((part) => part !== false);
  const complete = missing.length === 0 && !wrongNumber;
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
    } catch (error) {
      // The token may be stale: go back to the fields, where Save asks for a new preview.
      setReview(null);
      void actions.library.refresh();
      setError(why(error, e.error));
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
            <TextField label={e.name} data-autofocus value={draft.title} maxLength={300} onChange={(event) => change({ title: event.target.value })} />
            <Select
              label={e.course}
              value={draft.course}
              options={[...(opened.courseCode ? [] : [{ value: "", label: e.chooseCourse, disabled: true }]), ...courses.map(({ code, name }) => ({ value: code, label: name }))]}
              onChange={(event) => change({ course: event.target.value })}
            />
            <TextField label={e.number} hint={opened.number === null ? e.numberHint : undefined} error={wrongNumber ? t.calendar.dialog.invalidNumber : undefined} inputMode="numeric" value={draft.number} onChange={(event) => change({ number: event.target.value })} />
            <TextField label={e.date} type="date" value={draft.day} onChange={(event) => change({ day: event.target.value })} />
            <TextField label={e.time} type="time" value={draft.time} onChange={(event) => change({ time: event.target.value })} />
            {missing.length > 0 && <p className={styles.muted} role="status">{e.toSave(missing)}</p>}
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
