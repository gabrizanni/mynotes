import { useEffect, useState } from "react";

import { Banner, ChoiceCards, ChoiceChips, Disclosure, Segmented, Select, Stepper, TagInput, TextArea, TextField, Toggle } from "../../../components";
import { catalogs, useT, type Lang } from "../../../i18n";
import { courseNamed } from "../../../rpc/courses";
import { useActions, useAppState, useRpc } from "../../../state";
import { useOnboarding } from "../controller";
import {
  COURSE_KINDS,
  DETAILS,
  GOALS,
  IMAGE_LIMIT,
  IMAGE_POLICIES,
  LAYOUTS,
  LECTURE_LANGUAGES,
  OWN_WORDS_MAX,
  QUESTIONS,
  RECAP_LANGUAGES,
  continueWith,
  markStep,
  reopenStep,
  startCourse,
  validateCourse,
  type CourseDraft,
  type Goal,
  type StyleDraft,
} from "../model";
import styles from "../Onboarding.module.css";
import { openPath } from "../platform";
import { StepLayout } from "../StepLayout";

/** 5 · What do you study? Free text plus optional goal chips (profile --background or --skip). */
export function StudiesStep() {
  const t = useT();
  const { record, update, complete, skip } = useOnboarding();
  const s = t.onboarding.studies;
  const saved = useAppState((state) => state.config.config?.personal?.background ?? "");
  const studies = record.studies ?? { background: saved, goals: [] };
  const set = (patch: Partial<typeof studies>) => update((current) => ({ ...reopenStep(current, "studies"), studies: { ...studies, ...patch } }));
  const empty = studies.background.trim() === "" && studies.goals.length === 0;
  return (
    <StepLayout
      title={t.onboarding.steps.studies}
      lede={s.lede}
      primary={{ label: t.common.continue, onSelect: () => (empty ? skip("studies") : complete("studies")) }}
      secondary={[{ label: s.skip, onSelect: () => skip("studies") }]}
    >
      <TextArea
        label={s.label}
        hint={s.hint}
        placeholder={s.placeholder}
        rows={3}
        maxLength={2000}
        value={studies.background}
        onChange={(event) => set({ background: event.target.value })}
      />
      <ChoiceChips<Goal>
        label={s.goalsLabel}
        chips={GOALS.map((goal) => ({ value: goal, label: s.goals[goal] }))}
        selected={studies.goals}
        onChange={(goals) => set({ goals })}
      />
    </StepLayout>
  );
}

/** 6 · The course the next steps are about: one that is there already, or a new one. */
export function CourseStep() {
  const { flow, record, otherCourses } = useOnboarding();
  return flow === "setup" && !record.course && otherCourses.length > 0 ? <ExistingCourse /> : <NewCourse />;
}

/** Courses added before are never asked for again, nor changed from here: they have their own page. */
function ExistingCourse() {
  const t = useT();
  const { update, complete, courseCode, otherCourses, starting } = useOnboarding();
  const c = t.onboarding.course;
  const [picked, setPicked] = useState<string | null>(null);
  const code = picked ?? courseCode ?? otherCourses[0]?.code ?? "";
  return (
    <StepLayout
      title={c.existingTitle}
      lede={c.existingLede}
      primary={{ label: t.common.continue, onSelect: () => complete("course", (current) => continueWith(current, code)) }}
      secondary={[{ label: c.another, onSelect: () => update((current) => startCourse(current, starting.course)) }]}
    >
      <ChoiceCards label={c.existingTitle} hideLabel columns={2} options={otherCourses.map((course) => ({ value: course.code, title: course.name }))} value={code} onChange={setPicked} />
    </StepLayout>
  );
}

/** What the course is like, in the student's words; hard topics and the exam only for who wants to add them. */
function NewCourse() {
  const t = useT();
  const { flow, record, update, complete, close, otherCourses, starting } = useOnboarding();
  const c = t.onboarding.course;
  const course: CourseDraft = record.course ?? starting.course;
  const [touched, setTouched] = useState(false);
  const same = courseNamed({ courses: [...otherCourses] }, course.name);
  const errors = validateCourse(course, same !== null);
  const set = (patch: Partial<CourseDraft>) => update((current) => ({ ...reopenStep(current, "course"), course: { ...course, ...patch } }));
  const nameError = touched && errors.name ? { required: c.nameRequired, tooLong: c.nameTooLong, taken: c.nameTaken }[errors.name] : undefined;

  const onContinue = () => {
    setTouched(true);
    if (errors.name) {
      document.getElementById("course-name")?.focus();
      return;
    }
    complete("course", (current) => ({ ...current, course: { ...course, name: course.name.trim() } }));
  };

  return (
    <StepLayout
      title={otherCourses.length > 0 ? c.newTitle : t.onboarding.steps.course}
      lede={c.lede}
      width="narrow"
      primary={{ label: t.common.continue, onSelect: onContinue }}
      secondary={flow === "setup" && otherCourses.length > 0 ? [{ label: c.useExisting, onSelect: () => update((current) => ({ ...current, course: null, style: null })) }] : []}
    >
      <TextField
        id="course-name"
        label={c.name}
        hint={c.nameHint}
        placeholder={c.namePlaceholder}
        autoComplete="off"
        required
        maxLength={120}
        value={course.name}
        error={nameError}
        onChange={(event) => set({ name: event.target.value })}
        onBlur={() => course.name && setTouched(true)}
      />
      {flow === "course" && touched && same && (
        <Banner tone="info" action={{ label: t.onboarding.newCourse.useExisting, onSelect: () => close(same.code) }}>
          {same.name}
        </Banner>
      )}
      <div className={styles.partHead}>
        <div className={styles.row2}>
          <Select
            label={c.lectureLanguage}
            options={LECTURE_LANGUAGES.map((lang) => ({ value: lang, label: c.languages[lang] }))}
            value={course.lectureLanguage}
            onChange={(event) => {
              const value = LECTURE_LANGUAGES.find((lang) => lang === event.target.value);
              if (value) set({ lectureLanguage: value });
            }}
          />
          <Segmented<Lang>
            label={c.notesLanguage}
            options={[
              { value: "en", label: c.languages.en },
              { value: "it", label: c.languages.it },
            ]}
            value={course.notesLanguage}
            onChange={(notesLanguage) => set({ notesLanguage })}
          />
        </div>
        {starting.from && <p className={styles.note}>{c.startsFrom(starting.from)}</p>}
      </div>
      <Segmented
        label={c.kind}
        options={COURSE_KINDS.map((kind) => ({ value: kind, label: c.kinds[kind] }))}
        value={course.kind}
        onChange={(kind) => set({ kind })}
      />
      <TextArea
        label={c.about}
        hint={c.aboutHint}
        placeholder={c.aboutPlaceholder}
        rows={5}
        maxLength={2000}
        value={course.anythingElse}
        onChange={(event) => set({ anythingElse: event.target.value })}
      />
      <Disclosure label={c.details} defaultOpen={course.hardTopics.length > 0 || course.examFormat !== "" || course.examUnknown}>
        <TagInput
          label={c.hardTopics}
          hint={c.hardTopicsHint}
          placeholder={c.hardTopicsPlaceholder}
          value={course.hardTopics}
          onChange={(hardTopics) => set({ hardTopics })}
        />
        <TextField
          label={c.exam}
          placeholder={c.examPlaceholder}
          disabled={course.examUnknown}
          value={course.examUnknown ? "" : course.examFormat}
          onChange={(event) => set({ examFormat: event.target.value })}
        />
        <ChoiceChips<"unknown">
          label={c.exam}
          hideLabel
          chips={[{ value: "unknown", label: c.examUnknown }]}
          selected={course.examUnknown ? ["unknown"] : []}
          onChange={(selected) => set({ examUnknown: selected.includes("unknown") })}
        />
      </Disclosure>
    </StepLayout>
  );
}

const CHART = [14, 30, 58, 84, 96, 80, 54, 28, 12];

/** Client-side approximation of the Word page (UX-SPEC §7 gap 13); `style preview` is exact. */
export function StylePreview({ style, course, notesLanguage }: { style: StyleDraft; course: string; notesLanguage: Lang }) {
  const t = useT();
  const recapLang: Lang = style.recapLanguage === "same" ? notesLanguage : style.recapLanguage;
  const doc = catalogs[notesLanguage].onboarding.style.preview;
  const recap = catalogs[recapLang].onboarding.style.preview;
  const ui = t.onboarding.style.preview;
  const bullets = doc.bullets[style.detail];
  return (
    <figure className={styles.previewWrap} aria-labelledby="style-preview-label">
      <div className={styles.previewLabel}>
        <span id="style-preview-label">{ui.label}</span>
      </div>
      <div className={styles.paper} lang={notesLanguage}>
        <p className={styles.paperKicker}>{doc.lesson(course || t.onboarding.course.sampleCourse)}</p>
        <p className={styles.paperHeading}>{doc.heading}</p>
        {style.layout !== "lists" && <p className={styles.paperText}>{style.layout === "balanced" ? doc.prose[style.detail === "detailed" ? "clear" : "concise"] : doc.prose[style.detail]}</p>}
        {style.layout !== "prose" && (
          <ul className={styles.paperList}>
            {(style.layout === "balanced" ? bullets.slice(0, Math.max(2, bullets.length - 1)) : bullets).map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
        {style.images !== "none" && (
          <div className={styles.figure}>
            <div className={styles.chart} aria-hidden="true">
              {CHART.map((height, index) => (
                <span key={index} className={styles.chartBar} style={{ height: `${height}%` }} />
              ))}
            </div>
            <p className={styles.figureCaption}>{doc.figure}</p>
            {style.images === "explained" && <p className={styles.paperText}>{doc.figureNote}</p>}
          </div>
        )}
        {style.recap && (
          <div className={styles.recapBox} lang={recapLang}>
            <p className={styles.paperSub}>{recap.recap}</p>
            <p>{recap.recapText}</p>
          </div>
        )}
        <div className={styles.stack}>
          <p className={styles.paperSub}>{doc.questions}</p>
          <ol className={styles.paperList}>
            {doc.questionList.slice(0, style.questions).map((question) => (
              <li key={question}>{question}</li>
            ))}
          </ol>
        </div>
      </div>
      <figcaption className={styles.previewCaption}>{style.ownWords.trim() ? ui.ownWords : ui.caption}</figcaption>
    </figure>
  );
}

/** 7 · Note style with a live preview; "Open sample in Word" saves the course, then previews. */
export function StyleStep() {
  const t = useT();
  const rpc = useRpc();
  const { ui } = useActions();
  const { record, update, complete, setup, courseCode, courseName, pending, queue, starting } = useOnboarding();
  const s = t.onboarding.style;
  const style: StyleDraft = record.style ?? starting.style;
  const notesLanguage = record.course?.notesLanguage ?? record.language ?? "en";
  const set = (patch: Partial<StyleDraft>) => update((current) => ({ ...reopenStep(current, "style"), style: { ...style, ...patch } }));
  const [wantSample, setWantSample] = useState(false);
  const [sampleError, setSampleError] = useState(false);
  const courseSaved = courseCode !== null && !pending.some((op) => op.id === "course");

  useEffect(() => {
    if (!wantSample || !courseSaved || !courseCode) return;
    setWantSample(false);
    const open = async () => {
      try {
        const { data } = await rpc.call("style.preview", { course: courseCode });
        const path = data.preview || null;
        const opened = path ? await openPath(path) : false;
        if (!opened) ui.toast({ message: s.sampleOutsideApp, tone: "neutral" });
      } catch {
        setSampleError(true);
      }
    };
    void open();
  }, [wantSample, courseSaved, courseCode, rpc, ui, s.sampleOutsideApp]);

  const openSample = () => {
    setSampleError(false);
    update((current) => markStep({ ...current, style }, "style", "done"));
    setWantSample(true);
  };
  const ready = setup.phase === "complete";

  return (
    <StepLayout
      title={t.onboarding.steps.style}
      lede={starting.from ? `${s.lede} ${s.startsFrom(starting.from)}` : s.lede}
      width="wide"
      primary={{ label: s.use, onSelect: () => complete("style", (current) => ({ ...current, style })) }}
      secondary={[{ label: s.openSample, onSelect: openSample, disabled: !ready, loading: wantSample && queue.error === null }]}
    >
      <div className={styles.styleGrid}>
        <div className={styles.controls}>
          <Segmented label={s.detail} options={DETAILS.map((value) => ({ value, label: s.details[value] }))} value={style.detail} onChange={(detail) => set({ detail })} />
          <Segmented label={s.layout} options={LAYOUTS.map((value) => ({ value, label: s.layouts[value] }))} value={style.layout} onChange={(layout) => set({ layout })} />
          <TextArea
            label={s.ownWords}
            hint={s.ownWordsHint}
            placeholder={s.ownWordsPlaceholder}
            rows={4}
            maxLength={OWN_WORDS_MAX}
            value={style.ownWords}
            onChange={(event) => set({ ownWords: event.target.value })}
          />
          <Segmented label={s.images} options={IMAGE_POLICIES.map((value) => ({ value, label: s.imagePolicies[value] }))} value={style.images} onChange={(images) => set({ images })} />
          {style.images !== "none" && (
            <Stepper
              label={s.imageLimit}
              value={style.imageLimit}
              min={IMAGE_LIMIT.min}
              max={IMAGE_LIMIT.max}
              valueText={s.imageLimitValue}
              onChange={(imageLimit) => set({ imageLimit })}
            />
          )}
          <Toggle label={s.recap} description={s.recapDescription} checked={style.recap} onChange={(recap) => set({ recap })} />
          {style.recap && (
            <Segmented
              label={s.recapLanguage}
              options={RECAP_LANGUAGES.map((value) => ({ value, label: s.recapLanguages[value] }))}
              value={style.recapLanguage}
              onChange={(recapLanguage) => set({ recapLanguage })}
            />
          )}
          <Stepper
            label={s.questions}
            value={style.questions}
            min={QUESTIONS.min}
            max={QUESTIONS.max}
            valueText={s.questionsValue}
            onChange={(questions) => set({ questions })}
          />
          {!ready && <p className={styles.note}>{s.sampleLater}</p>}
          {sampleError && <Banner tone="danger">{s.sampleFailed}</Banner>}
        </div>
        <StylePreview style={style} course={courseName} notesLanguage={notesLanguage} />
      </div>
    </StepLayout>
  );
}
