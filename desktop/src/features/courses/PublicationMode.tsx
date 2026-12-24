import { useEffect, useMemo, useState } from "react";

import { ChoiceList } from "../../components";
import { useT } from "../../i18n";
import { courseRevision, saveCourse } from "../../rpc/courses";
import { useActions, useAppState, useRpc } from "../../state";
import { PlacedError } from "../PlacedError";
import { usePlacedError } from "../usePlacedError";
import { useWhy } from "../useWhy";
import { courseRecord, reviewFirst, withPublicationMode } from "./model";
import styles from "./Courses.module.css";

type Mode = "now" | "first";

/** The two choices by themselves, for a page that saves them with the rest (onboarding/steps/WordStep.tsx). */
export function PublicationChoice({ value, onChange, waits }: { value: Mode; onChange: (mode: Mode) => void; waits?: (mode: Mode) => boolean }) {
  const w = useT().courses.publication;
  return (
    <ChoiceList<Mode>
      label={w.label}
      value={value}
      onChange={onChange}
      choices={[
        { value: "now", label: w.now, description: w.nowHint, disabled: waits?.("now") },
        { value: "first", label: w.first, description: w.firstHint, disabled: waits?.("first") },
      ]}
    />
  );
}

/**
 * When new notes go in the course Word: at once, or after the student has read them. One choice for the whole course,
 * saved as soon as it is made; a lesson that waits already keeps waiting for its yes.
 */
export function PublicationMode({ code, everyLesson = false }: { code: string; /** Says that it is not about these notes alone. */ everyLesson?: boolean }) {
  const t = useT();
  const w = t.courses.publication;
  const actions = useActions();
  const rpc = useRpc();
  const why = useWhy();
  const config = useAppState((state) => state.config.config);
  const course = useMemo(() => courseRecord(config, code), [config, code]);
  const saved: Mode = reviewFirst(course) ? "first" : "now";
  const [mode, setMode] = useState<Mode>(saved);
  const [saving, setSaving] = useState(false);
  const [failed, place] = usePlacedError();
  useEffect(() => setMode(saved), [saved]);

  const choose = async (next: Mode) => {
    if (!course || saving || next === mode) return;
    setMode(next);
    place(null);
    setSaving(true); // A second choice waits for the revision this one makes.
    try {
      const result = await saveCourse(rpc, code, withPublicationMode(course, next === "first"), courseRevision(config, code));
      if (result === "changed") {
        setMode(saved);
        actions.ui.toast({ message: w.changed, tone: "warning" });
      }
      await actions.config.refresh(); // The choice follows the course as it is now.
    } catch (error) {
      setMode(saved);
      place(why(error, w.saveError));
    } finally {
      setSaving(false);
    }
  };

  // Only the other choice waits: the one just made keeps the keyboard focus.
  const waits = (value: Mode) => course === null || (saving && value !== mode);
  return (
    <div className={styles.publication}>
      <PublicationChoice value={mode} onChange={(next) => void choose(next)} waits={waits} />
      <PlacedError>{failed}</PlacedError>
      {everyLesson && <p className={styles.mutedText}>{w.everyLesson}</p>}
    </div>
  );
}
