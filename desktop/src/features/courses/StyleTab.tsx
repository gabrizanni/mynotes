import { FileText, Image as ImageIcon, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { UnsavedChanges } from "../../app/UnsavedChanges";
import { Banner, Button, Card, Dialog, Icon, Segmented, Select, Stepper, TextArea, Toggle } from "../../components";
import { cx } from "../../design/cx";
import { useI18n } from "../../i18n";
import { saveCourse } from "../../rpc/courses";
import { useActions, useRpc } from "../../state";
import { PlacedError } from "../PlacedError";
import { usePlacedError } from "../usePlacedError";
import { useWhy } from "../useWhy";
import { openPath } from "../lesson/platform";
import { useRpcData } from "../lesson/useRpcData";
import { fileName, OWN_STYLE_MAX, rebaseStyle, styleAnswers, styleEdit, styleFields, takeStyle, type StyleAnswers, type StyleDraft, type StyleField, type StyleForm } from "./model";
import styles from "./Courses.module.css";

interface StyleTabProps {
  code: string;
  record: Record<string, unknown> | null;
  /** Of `record`: the engine refuses the save if the course changed after it. */
  revision: string | undefined;
}

/** Under this many characters left, the student is told. */
const FEW_LEFT = 200;

/** Style tab: the choices, the student's own words, a live approximation, sample in Word, reset. */
export function StyleTab({ code, record, revision }: StyleTabProps) {
  const { t } = useI18n();
  const s = t.courses.style;
  const p = t.courses.profile;
  const actions = useActions();
  const why = useWhy();
  const rpc = useRpc();
  // The course can change while it is edited here: another window, the CLI, the assistant.
  const shown = useRpcData("style.show", { course: code }, code, revision);
  const read = shown.status === "ready" ? shown.data.data.effective : null;
  const [form, setForm] = useState<(StyleForm & { readonly revision: string | undefined }) | null>(null);
  const [refused, setRefused] = useState(false);
  const [busy, setBusy] = useState<"save" | "sample" | "reset" | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [failed, place] = usePlacedError();
  const course = useRef({ record, revision });
  course.current = { record, revision };
  const known = record !== null;
  useEffect(() => {
    if (!read || !known) return;
    const now = course.current;
    const saved = styleAnswers(read, now.record);
    setForm((current) => ({ ...rebaseStyle(current ?? { base: saved, draft: saved, clashes: [] }, saved), revision: now.revision }));
  }, [read, known]);

  if (shown.status === "error") {
    return (
      <Banner tone="danger" action={{ label: t.common.retry, onSelect: shown.reload }}>
        {s.loadError}
      </Banner>
    );
  }
  if (!form) return <div className={styles.skeletonPanel} aria-busy="true" aria-label={t.common.loading} />;

  const { base, draft, clashes } = form;
  const dirty = styleFields(base, draft).length > 0;
  const set = <K extends keyof StyleAnswers>(key: K, value: StyleAnswers[K]) => setForm((current) => current && { ...current, draft: { ...current.draft, [key]: value } });
  const labels: Record<StyleField, string> = {
    writing_style: s.detail,
    list_density: s.layout,
    own: s.own,
    image_policy: s.images,
    image_limit: s.maxImages,
    question_count: s.questions,
    recap: s.recap,
    recap_language: s.recapLanguage,
  };
  const left = OWN_STYLE_MAX - draft.own.length;

  /** Choices and words in one save, against the course as it was read: false when it changed meanwhile, and nothing was saved. */
  const write = async (): Promise<boolean> => {
    const result = await saveCourse(rpc, code, styleEdit(base, draft), form.revision);
    setRefused(result === "changed");
    // Anything typed while it was saving is still to save.
    if (result === "saved") setForm((current) => current && { ...current, base: draft, clashes: [] });
    await actions.config.refresh();
    return result === "saved";
  };

  const save = async () => {
    setBusy("save");
    place(null);
    try {
      const saved = await write();
      if (saved) actions.ui.toast({ message: s.saved, tone: "success" });
      return saved;
    } catch (error) {
      place(why(error, s.saveError));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const sample = async () => {
    setBusy("sample");
    place(null);
    try {
      if (dirty && !(await write())) return;
      const { data } = await rpc.call("style.preview", { course: code });
      const result = await openPath(data.preview);
      if (result === "preview") actions.ui.toast({ message: t.lesson.outcome.opening(fileName(data.preview) ?? data.preview), tone: "neutral" });
    } catch (error) {
      place(why(error, s.sampleError));
    } finally {
      setBusy(null);
    }
  };

  const reset = async () => {
    setBusy("reset");
    place(null);
    try {
      await rpc.call("style.edit", { course: code, reset: true });
      // The choices not saved yet go too; the words stay, saved or not.
      setForm((current) => current && { ...current, draft: { ...current.base, own: current.draft.own }, clashes: [] });
      await actions.config.refresh();
      setResetOpen(false);
      actions.ui.toast({ message: s.resetDone, tone: "neutral" });
    } catch (error) {
      place(why(error, s.saveError));
    } finally {
      setBusy(null);
    }
  };

  const useOther = () => {
    setForm((current) => current && { ...current, draft: takeStyle(current.draft, current.base, current.clashes), clashes: [] });
    setRefused(false);
  };

  return (
    <div className={styles.styleGrid}>
      <UnsavedChanges dirty={dirty} onSave={save} />
      <div className={styles.form}>
        <p className={styles.bodyText}>{s.intro}</p>
        <Segmented
          label={s.detail}
          value={draft.writing_style}
          onChange={(value) => set("writing_style", value)}
          options={[
            { value: "concise", label: s.concise },
            { value: "clear_study", label: s.clear },
            { value: "detailed", label: s.detailed },
          ]}
        />
        <Segmented
          label={s.layout}
          value={draft.list_density}
          onChange={(value) => set("list_density", value)}
          options={[
            { value: "prose_first", label: s.prose },
            { value: "balanced", label: s.balanced },
            { value: "list_first", label: s.lists },
          ]}
        />
        <TextArea
          label={s.own}
          hint={left <= FEW_LEFT ? s.ownLeft(Math.max(0, left)) : s.ownHint}
          placeholder={s.ownPlaceholder}
          optional
          rows={5}
          maxLength={OWN_STYLE_MAX}
          value={draft.own}
          onChange={(event) => set("own", event.target.value)}
        />
        <Segmented
          label={s.images}
          value={draft.image_policy}
          onChange={(value) => set("image_policy", value)}
          options={[
            { value: "none", label: s.imagesNone },
            { value: "essential", label: s.imagesEssential },
            { value: "explanatory", label: s.imagesExplained },
          ]}
        />
        {draft.image_policy !== "none" && (
          <div className={styles.limitRow}>
            <Toggle label={s.setLimit} checked={draft.image_limit !== null} onChange={(on) => set("image_limit", on ? 4 : null)} />
            {draft.image_limit !== null ? (
              <Stepper label={s.maxImages} value={draft.image_limit} min={0} max={12} onChange={(value) => set("image_limit", value)} valueText={s.maxImagesText} />
            ) : (
              <p className={styles.mutedText}>{s.noLimit}</p>
            )}
          </div>
        )}
        <Toggle label={s.recap} description={s.recapHint} checked={draft.recap} onChange={(value) => set("recap", value)} />
        {draft.recap && (
          <Select
            label={s.recapLanguage}
            value={draft.recap_language}
            onChange={(event) => set("recap_language", event.target.value as StyleDraft["recap_language"])}
            options={[
              { value: "same_as_notes", label: s.sameAsNotes },
              { value: "it", label: s.italian },
              { value: "en", label: s.english },
            ]}
          />
        )}
        <Stepper label={s.questions} value={draft.question_count} min={1} max={5} onChange={(value) => set("question_count", value)} valueText={s.questionsText} />
        {(refused || clashes.length > 0) && (
          <Banner tone="warning" action={clashes.length > 0 ? { label: p.useOther, onSelect: useOther } : undefined}>
            {[p.changedElsewhere, clashes.length > 0 ? p.clashes(clashes.map((field) => labels[field]).join(", ")) : null].filter(Boolean).join(" ")}
          </Banner>
        )}
        {!resetOpen && <PlacedError>{failed}</PlacedError>}
        <div className={styles.formActions}>
          <Button variant="primary" loading={busy === "save"} disabled={!dirty} onClick={() => void save()}>
            {s.save}
          </Button>
          <Button variant="soft" icon={FileText} loading={busy === "sample"} onClick={() => void sample()}>
            {dirty ? s.saveAndSample : s.sample}
          </Button>
          <Button
            variant="ghost"
            icon={RotateCcw}
            onClick={() => {
              place(null);
              setResetOpen(true);
            }}
          >
            {s.reset}
          </Button>
        </div>
      </div>
      <StylePreview draft={draft} own={draft.own.trim() !== ""} />
      <Dialog
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        role="alertdialog"
        dismissible={busy !== "reset"}
        title={s.resetTitle}
        description={base.own.trim() || draft.own.trim() ? `${s.resetBody} ${s.resetKeeps}` : s.resetBody}
        footer={
          <>
            <Button variant="ghost" disabled={busy === "reset"} onClick={() => setResetOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button variant="primary" loading={busy === "reset"} onClick={() => void reset()}>
              {s.resetConfirm}
            </Button>
          </>
        }
      >
        <PlacedError>{failed}</PlacedError>
      </Dialog>
    </div>
  );
}

/** A client-side approximation of one handout page (UX-SPEC §7 gap 13: only `style preview` is real). */
function StylePreview({ draft, own }: { draft: StyleDraft; own: boolean }) {
  const { t } = useI18n();
  const s = t.courses.style;
  const prose = draft.list_density !== "list_first";
  const points = draft.list_density !== "prose_first";
  const figures = draft.image_policy === "none" ? 0 : Math.min(draft.image_limit ?? 1, 1);
  return (
    <Card as="section" title={s.previewTitle} description={own ? `${s.previewNote} ${s.previewOwn}` : s.previewNote} headingLevel={2} className={styles.previewCard}>
      <div className={styles.page} aria-hidden="true">
        <p className={styles.pageHeading}>{s.previewHeading}</p>
        <p className={styles.pageSection}>{s.previewSection}</p>
        {prose && <p className={styles.pageProse}>{s.previewProse}</p>}
        {prose && draft.writing_style === "detailed" && <p className={styles.pageProse}>{s.previewProseMore}</p>}
        {points && (
          <ul className={styles.pagePoints}>
            {s.previewPoints.slice(0, draft.writing_style === "concise" ? 2 : 3).map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        )}
        {figures > 0 && (
          <figure className={styles.pageFigure}>
            <Icon icon={ImageIcon} size={20} />
            {draft.image_policy === "explanatory" && <figcaption>{s.previewFigure}</figcaption>}
          </figure>
        )}
        {draft.recap && (
          <div className={styles.pageRecap}>
            <p className={styles.pageSection}>{s.previewRecap}</p>
            <p className={styles.pageProse}>{s.previewRecapText}</p>
          </div>
        )}
        <p className={styles.pageSection}>{s.previewQuestions}</p>
        <ol className={cx(styles.pagePoints, styles.pageQuestions)}>
          {Array.from({ length: draft.question_count }, (_, index) => (
            <li key={index}>{s.previewQuestion(index + 1)}</li>
          ))}
        </ol>
      </div>
    </Card>
  );
}
