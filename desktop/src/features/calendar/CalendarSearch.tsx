import { Search } from "lucide-react";
import { useId, useState } from "react";

import { Button, TextField } from "../../components";
import { useI18n } from "../../i18n";
import type { CaptureDashboard, CaptureSource } from "../../rpc";
import { useActions, useAppState } from "../../state";
import { CourseChoice } from "../courses/CourseChoice";
import { askNewCourse, type Waiting } from "../onboarding/newCourse";
import type { Change } from "./CalendarTitles";
import styles from "./CalendarTitles.module.css";
import { countOf, findTitles, isSearchable, LONGEST, recordedFor, savedSearches, takesRules, type Courses, type FoundTitle } from "./search";
import { TitleGroup } from "./TitleGroup";

export interface CalendarSearchProps {
  source: CaptureSource;
  dashboard: CaptureDashboard;
  courses: Courses;
  now: Date;
  /** What is being saved of this calendar, by the key given to `change`. */
  busy: string | null;
  /** The words that were being given a course, before leaving to add one. */
  waiting: Extract<Waiting, { kind: "search" }> | null;
  change: Change;
}

const ADD = "search";

/** Lessons whose titles have a word in common: the student types it, sees which events have it, and gives them all a course. */
export function CalendarSearch({ source, dashboard, courses, now, busy, waiting, change }: CalendarSearchProps) {
  const { t } = useI18n();
  const words = t.calendar.titles.search;
  const actions = useActions();
  const route = useAppState((state) => state.ui.route);
  const here = waiting?.source === source.sourceID ? waiting : null;
  const [typed, setTyped] = useState(here?.text ?? "");
  const [chosen, setChosen] = useState(here?.course ?? "");
  const [missing, setMissing] = useState(false);
  const savedId = useId();

  const saved = savedSearches(source, courses);
  if (!takesRules(source) || (!source.titles?.length && saved.length === 0)) return null;

  const text = typed.trim();
  const ready = isSearchable(text);
  const found = ready ? findTitles(source, dashboard, courses, text, now) : [];
  const heading = words.found(countOf(found), text);
  // With one course alone there is nothing to look for.
  const course = courses.find(({ code }) => code === chosen) ?? (courses.length === 1 ? courses[0] : undefined);
  const events = countOf(recordedFor(found, course?.code ?? null));

  const add = async () => {
    if (!course) return setMissing(true);
    if (!(await change(ADD, actions.capture.addSearch(source.sourceID, course.code, text), (records) => words.done(records ?? events, text, course.name)))) return;
    // The next words are of another course.
    setTyped("");
    setChosen("");
  };

  return (
    <div className={styles.search}>
      {source.titles?.length ? (
        <div>
          <TextField
            label={words.label}
            hint={words.hint}
            type="search"
            autoComplete="off"
            spellCheck={false}
            leadingIcon={Search}
            maxLength={LONGEST}
            value={typed}
            disabled={busy === ADD}
            onChange={(event) => setTyped(event.target.value)}
          />
          {/* The names below say how many they are to those who see them. */}
          <p role="status" className={found.length > 0 ? "visually-hidden" : styles.answer}>
            {text === "" ? "" : !ready ? words.short : found.length === 0 ? words.none(text) : heading}
          </p>
        </div>
      ) : null}
      {found.length > 0 && (
        <>
          <TitleGroup heading={heading} rows={found} render={(row) => <Found key={row.key} row={row} />} />
          {events > 0 && (
            <div className={styles.ask}>
              <CourseChoice
                value={course?.code ?? ""}
                courses={courses}
                missing={missing}
                disabled={busy !== null}
                onChange={(code) => {
                  setChosen(code);
                  setMissing(false);
                }}
                onNew={() => askNewCourse(actions.ui, route, { name: found.length === 1 ? found[0]?.title : text, waiting: { kind: "search", source: source.sourceID, text, course: course?.code ?? null } })}
              />
              {courses.length > 0 && (
                <Button size="sm" variant="soft" loading={busy === ADD} disabled={busy !== null} onClick={() => void add()}>
                  {words.submit(events, course?.name ?? null)}
                </Button>
              )}
            </div>
          )}
        </>
      )}
      {saved.length > 0 && (
        <div>
          <p id={savedId} className={styles.heading}>
            {words.saved}
          </p>
          <ul role="list" aria-labelledby={savedId} className={styles.list}>
            {saved.map((search, index) => {
              const key = `${ADD}/${search.text}`;
              return (
                <li key={key} className={styles.saved}>
                  <span id={`${savedId}-${index}`} className={styles.name}>
                    {words.savedIn(search.text, search.courseName)}
                  </span>
                  <Button size="sm" variant="ghost" about={`${savedId}-${index}`} loading={busy === key} disabled={busy !== null} onClick={() => void change(key, actions.capture.removeSearch(source.sourceID, search.text), () => words.removed(search.text))}>
                    {words.remove}
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

function Found({ row }: { row: FoundTitle }) {
  const { t, format } = useI18n();
  const words = t.calendar.titles;
  const next = `${format.dayShort(row.next)}, ${format.time(row.next)}`;
  const where = row.courseName === null ? (row.keeps ? words.search.leftOut : words.noCourse) : row.keeps ? words.search.staysIn(row.courseName) : words.search.inCourse(row.courseName);
  return (
    <li className={styles.found}>
      <p className={styles.name}>{row.title}</p>
      <p className={styles.line}>
        {words.events(row.count, next)} · {where}
      </p>
    </li>
  );
}
