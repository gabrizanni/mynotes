import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";

import { useHashRoute } from "../../app/useHashRoute";
import { useRecordRequest } from "../../app/useRecordRequest";
import logo from "../../assets/brand/mynotes-logo-256.png";
import { Banner, Button, Dialog, Icon, ToastRegion } from "../../components";
import { useT } from "../../i18n";
import { useActions, useAppState } from "../../state";
import { NEW_COURSE_STEPS, type Route } from "../../state/routes";
import { FeedbackButton } from "../feedback";
import { useWhy } from "../useWhy";
import { OnboardingProvider, useOnboarding } from "./controller";
import { hasDraft, newCourseRedirect } from "./model";
import styles from "./Onboarding.module.css";
import { Segments, StepView } from "./OnboardingWindow";
import { StepLayout } from "./StepLayout";

/** The moment the course is written, between its style and its files. */
function Adding() {
  const t = useT();
  const why = useWhy();
  const { step, courseCode, courseName, queue, retryQueue } = useOnboarding();
  const n = t.onboarding.newCourse;
  const failed = queue.changed ? t.onboarding.wait.courseChanged : why(queue.cause, courseCode ? t.onboarding.wait.saveFailed : n.failed);
  return (
    <StepLayout title={t.onboarding.steps[step]} primary={null}>
      {queue.error !== null ? (
        <Banner tone="danger" action={{ label: t.common.retry, onSelect: retryQueue }}>
          {failed}
        </Banner>
      ) : (
        <p className={styles.note} role="status">
          <Icon icon={LoaderCircle} size={16} className={styles.spin} />
          {courseCode ? n.saving : n.adding(courseName)}
        </p>
      )}
    </StepLayout>
  );
}

function Body() {
  const { step, record, pending, courseCode, goTo } = useOnboarding();
  const redirect = newCourseRedirect(step, record);
  useEffect(() => {
    if (redirect) goTo(redirect);
  }, [redirect, goTo]);
  if (redirect) return null;
  if ((step === "files" || step === "word") && (!courseCode || pending.length > 0)) return <Adding />;
  return <StepView step={step} />;
}

/** Until the course is added, leaving it adds nothing; from then on it only puts off its files. */
function Leave() {
  const t = useT();
  const { ui } = useActions();
  const { record, courseCode, courseName, queue, close } = useOnboarding();
  const [asking, setAsking] = useState(false);
  const n = t.onboarding.newCourse;
  const leave = () => {
    if (courseCode) ui.toast({ message: n.laterDone(courseName), tone: "success" });
    close(courseCode);
  };
  return (
    <>
      {/* While it is being added it is too late to call it off. */}
      <Button variant="ghost" size="sm" disabled={queue.running === "course"} onClick={() => (hasDraft(record) ? setAsking(true) : leave())}>
        {courseCode ? n.later : t.common.cancel}
      </Button>
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        role="alertdialog"
        title={courseCode ? n.leaveFiles.title : n.leave.title}
        description={courseCode ? n.leaveFiles.body(courseName) : n.leave.body}
        footer={
          <>
            <Button variant="ghost" onClick={() => setAsking(false)}>
              {n.leave.stay}
            </Button>
            <Button variant="primary" onClick={leave}>
              {courseCode ? n.later : n.leave.confirm}
            </Button>
          </>
        }
      />
    </>
  );
}

/** Another course: the same pages as in the first setup, by themselves (`#/courses/new/<page>`). */
export function NewCourseWindow({ route }: { route: Extract<Route, { name: "new-course" }> }) {
  useHashRoute();
  useRecordRequest({ stay: true });
  const t = useT();
  const { ui } = useActions();
  const toasts = useAppState((state) => state.ui.toasts);
  const n = t.onboarding.newCourse;
  const current = NEW_COURSE_STEPS.indexOf(route.step);
  return (
    <OnboardingProvider step={route.step} flow="course">
      <div className={styles.window}>
        <header className={styles.bar}>
          <span className={styles.brand}>
            <img src={logo} alt="" />
            {t.common.appName}
          </span>
          <Segments label={n.progress} segments={NEW_COURSE_STEPS.map((id, index) => ({ id, label: n.steps[id], state: index < current ? "done" : index === current ? "current" : "upcoming" }))} />
          <div className={styles.status}>
            <FeedbackButton />
            <Leave />
          </div>
        </header>
        <main aria-label={n.label} className={styles.main}>
          <Body />
        </main>
        <ToastRegion toasts={toasts} onDismiss={ui.dismissToast} />
      </div>
    </OnboardingProvider>
  );
}
