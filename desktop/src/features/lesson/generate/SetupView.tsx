import { Check, CircleAlert } from "lucide-react";
import { useId, useState } from "react";

import { Banner, Button, ChoiceList, Disclosure, Icon, Stepper, TextArea, TextField, Toggle, type BannerProps } from "../../../components";
import { cx } from "../../../design/cx";
import { useI18n } from "../../../i18n";
import { useActions } from "../../../state";
import { fileName, linkedFolders } from "../../courses/model";
import { revealPath } from "../platform";
import type { GenerateOptions, SourceBlock, SourceRow } from "./model";
import { lessonNumberOf } from "./model";
import styles from "./Generate.module.css";

/** Something to know before starting, with what can be done about it. */
export interface SetupNote {
  text: string;
  tone?: BannerProps["tone"];
  action?: BannerProps["action"];
}

/** Where a refusal is settled; `ours`: what happened, when the engine's words are not for this language. */
export interface WayOut {
  ours: string;
  label: string;
  run: () => void;
}

export interface SetupViewProps {
  rows: readonly SourceRow[];
  planStatus: "loading" | "ready" | "error";
  /** Why the plan could not be read; `way` leads to what the engine waits for. */
  planError: { words: string; way: WayOut | null } | null;
  onReloadPlan: () => void;
  options: GenerateOptions;
  setOptions: (options: GenerateOptions) => void;
  contextError: boolean;
  review: boolean;
  onReviewChange: (review: boolean) => void;
  reviewDisabled: boolean;
  courseCode: string;
  course: Record<string, unknown> | null;
  notes: readonly SetupNote[];
  /** Lessons asked for that cannot be written yet, while the others can. */
  notReady: readonly SourceBlock[];
  /** The transcript comes from the audio, in the same job: it is not missing. */
  fromAudio?: boolean;
  onFix: (block: SourceBlock) => void;
  fixOf: (block: SourceBlock) => "transcribe" | "transcribing" | "add" | "choose";
}

export function SetupView({ rows, planStatus, planError, onReloadPlan, options, setOptions, contextError, review, onReviewChange, reviewDisabled, courseCode, course, notes, notReady, fromAudio = false, onFix, fixOf }: SetupViewProps) {
  const { t } = useI18n();
  const g = t.lesson.generate;
  const o = t.lesson.outcome;
  const actions = useActions();
  const sourcesId = useId();
  const notReadyId = useId();
  /** Where the files go, once the folder is on screen. */
  const [hint, setHint] = useState<{ folder: string; lesson: string } | null>(null);
  const many = rows.length > 1;

  // The engine finds a lesson's files by the number in their name, inside the course's folder.
  const addFiles = async (lessonNumber: number | null) => {
    const folder = linkedFolders(course).find(({ role }) => role === "materials")?.path;
    try {
      if (!folder) throw new Error("no folder");
      await revealPath(folder);
      setHint({ folder: fileName(folder) ?? folder, lesson: t.common.lesson(lessonNumber ?? 1) });
    } catch {
      actions.ui.toast({ message: g.noFilesFolder, tone: "warning" });
      actions.ui.navigate({ name: "course", code: courseCode, tab: "files" });
    }
  };

  return (
    <div className={styles.stack}>
      {notes.map(({ text, tone = "info", action }) => (
        <Banner key={text} tone={tone} action={action}>
          {text}
        </Banner>
      ))}
      {notReady.length > 0 && (
        <section className={styles.group} aria-labelledby={notReadyId}>
          <h3 id={notReadyId} className={styles.groupTitle}>
            {g.notReady}
          </h3>
          <ul role="list" className={styles.sources}>
            {notReady.map((block) => {
              const fix = fixOf(block);
              const lesson = t.common.lesson(lessonNumberOf(block.lectureId) ?? 0);
              const label = fix === "choose" ? o.chooseText : fix === "transcribe" ? g.transcribe : o.addSource;
              return (
                <SourceItem
                  key={block.lectureId}
                  ok={false}
                  label={lesson}
                  value={fix === "transcribing" ? g.transcribing : fix === "choose" ? g.twoTexts : g.missingTranscript}
                  action={fix === "transcribing" ? undefined : { label, name: `${label} · ${lesson}`, onSelect: () => onFix(block) }}
                />
              );
            })}
          </ul>
        </section>
      )}
      <section className={styles.group} aria-labelledby={sourcesId} aria-busy={planStatus === "loading" || undefined}>
        <h3 id={sourcesId} className={styles.groupTitle}>
          {g.sources}
        </h3>
        {hint && (
          <Banner tone="info" action={{ label: g.checkFiles, onSelect: onReloadPlan }}>
            {g.filesHint(hint.folder, hint.lesson)}
          </Banner>
        )}
        {planError ? (
          <Banner tone="danger" action={planError.way ? { label: planError.way.label, onSelect: planError.way.run } : { label: t.common.retry, onSelect: onReloadPlan }}>
            {planError.words}
          </Banner>
        ) : planStatus === "loading" ? (
          <p className={styles.muted}>{g.checkingSources}</p>
        ) : (
          rows.map((row) => {
            const lesson = row.lessonNumber === null ? null : t.common.lesson(row.lessonNumber);
            return (
              <div key={row.lectureId} className={styles.sourceBlock}>
                {many && lesson && <p className={styles.sourceLesson}>{lesson}</p>}
                <ul role="list" className={styles.sources}>
                  <SourceItem ok={row.transcript} label={g.transcript} value={row.transcript ? null : fromAudio ? g.transcriptFromAudio : g.missingTranscript} optional={fromAudio} />
                  <SourceItem
                    ok={row.files !== null && row.files.length > 0}
                    label={g.files}
                    value={row.files === null ? g.filesLater : row.files.length > 0 ? row.files.join(", ") : g.noneFound}
                    action={row.files === null ? undefined : { label: g.addFiles, name: many && lesson ? `${g.addFiles} · ${lesson}` : g.addFiles, onSelect: () => void addFiles(row.lessonNumber) }}
                    optional={row.files === null}
                  />
                </ul>
              </div>
            );
          })
        )}
      </section>

      <ChoiceList
        label={g.quality}
        value={options.quality}
        onChange={(quality) => setOptions({ ...options, quality })}
        choices={[
          { value: "standard", label: g.standard, description: g.standardHint },
          { value: "approfondito", label: g.thorough, description: g.thoroughHint },
          { value: "revisione", label: g.fullReview, description: g.fullReviewHint },
        ]}
      />

      <Toggle label={g.reviewFirst} description={g.reviewFirstHint} checked={review} disabled={reviewDisabled} onChange={onReviewChange} />

      <Disclosure label={g.more} summary={g.moreSummary}>
        <TextArea label={g.instructions} hint={g.instructionsHint} optional rows={3} value={options.instructions} onChange={(event) => setOptions({ ...options, instructions: event.target.value })} />
        <Stepper
          label={g.imageLimit}
          value={options.imageLimit ?? 4}
          min={0}
          max={12}
          onChange={(imageLimit) => setOptions({ ...options, imageLimit })}
          valueText={g.imageLimitText}
        />
        <Toggle label={g.focusLecturer} description={g.focusLecturerHint} checked={options.focusLecturer} onChange={(focusLecturer) => setOptions({ ...options, focusLecturer })} />
        <TextField
          label={g.contextLessons}
          hint={g.contextLessonsHint}
          optional
          inputMode="numeric"
          value={options.contextLessons}
          error={contextError ? g.contextLessonsError : undefined}
          onChange={(event) => setOptions({ ...options, contextLessons: event.target.value })}
        />
      </Disclosure>
    </div>
  );
}

function SourceItem({ ok, label, value, action, optional = false }: { ok: boolean; label: string; value: string | null; action?: { label: string; name: string; onSelect: () => void }; optional?: boolean }) {
  return (
    <li className={styles.source}>
      <span className={cx(styles.sourceMark, ok ? styles.sourceOk : optional ? styles.sourceNone : styles.sourceMissing)} aria-hidden="true">
        {ok ? <Icon icon={Check} size={14} /> : optional ? null : <Icon icon={CircleAlert} size={14} />}
      </span>
      <span className={styles.sourceText}>
        <span className={styles.sourceLabel}>{label}</span>
        {value && <span className={styles.sourceValue}>{value}</span>}
      </span>
      {action && (
        <Button variant="ghost" size="sm" aria-label={action.name} onClick={action.onSelect}>
          {action.label}
        </Button>
      )}
    </li>
  );
}
