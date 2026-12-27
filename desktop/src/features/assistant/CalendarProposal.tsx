import { CircleCheck } from "lucide-react";
import { useRef, useState } from "react";

import { useNow } from "../../app/useNow";
import { Button, Icon } from "../../components";
import { useI18n } from "../../i18n";
import { shallowEqual, useActions, useAppState } from "../../state";
import { courseList } from "../courses/model";
import { useWhy } from "../useWhy";
import styles from "./CalendarProposal.module.css";
import type { Proposal } from "./links";
import { offerOf } from "./proposals";

/** The names under the button: enough to recognise what it is about, and no more than two lines. */
const SHOWN = 3;

/**
 * A change to what a calendar records, that a reply proposes. The app writes the words of the button, from
 * the calendar as it is now, and nothing is changed before the student presses it. Only spans: it is in the
 * middle of a paragraph.
 */
export function CalendarProposal({ proposal, text, raw }: { proposal: Proposal; text: string; raw: string }) {
  const { t } = useI18n();
  const words = t.assistant.proposal;
  const actions = useActions();
  const why = useWhy();
  const now = useNow();
  const { dashboard, config } = useAppState((state) => ({ dashboard: state.capture.dashboard, config: state.config.config }), shallowEqual);
  const [busy, setBusy] = useState(false);
  /** The button as it was pressed, and what came of it: the calendar has changed by then. */
  const [done, setDone] = useState<{ label: string; message: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const box = useRef<HTMLSpanElement>(null);

  const offer = dashboard && offerOf(proposal, dashboard, courseList({ config, dashboard }), now);
  if (!offer && !done) return <span title={raw}>{text}</span>;

  const label = done?.label ?? (offer?.kind === "record" ? words.record(offer.events, offer.text, offer.course.name) : offer ? words.skip(offer.events, offer.title) : "");

  const press = async () => {
    if (!offer || busy) return;
    setFailed(null);
    setBusy(true);
    let message: string | null = null;
    if (offer.kind === "record") {
      const result = await actions.capture.addSearch(offer.source.sourceID, offer.course.code, offer.text);
      if (result.ok) message = `${t.calendar.titles.search.done(result.value ?? offer.events, offer.text, offer.course.name)} ${words.changeMind}`;
      else setFailed(why(result, t.calendar.titles.failed));
    } else {
      const result = await actions.capture.excludeTitle(offer.source.sourceID, offer.title);
      if (result.ok) message = `${t.calendar.titles.left(offer.title)} ${words.changeMind}`;
      else setFailed(why(result, t.calendar.titles.failed));
    }
    setBusy(false);
    if (message === null) return;
    setDone({ label, message });
    // The button that was pressed takes no more focus.
    box.current?.focus({ preventScroll: true });
  };

  /** What it is about, or why there is nothing to press. */
  const about = (): string => {
    if (!offer) return "";
    if (offer.events === 0) return offer.kind === "skip" ? words.noneCalled(offer.title) : offer.kept ? words.kept : words.noneWith(offer.text);
    if (offer.settled) return words.settled;
    const calendar = (dashboard?.sources.length ?? 0) > 1 ? ` ${words.calendar(offer.source.label)}` : "";
    if (offer.kind === "skip") return `${words.skipMeans}${calendar}`;
    const names = offer.names.slice(0, SHOWN).map((row) => words.name(row.title, row.count, row.courseName));
    return `${words.names(names, offer.names.length - names.length)}${calendar}`;
  };

  return (
    <span ref={box} tabIndex={-1} className={styles.proposal}>
      <Button size="sm" variant="soft" className={styles.button} loading={busy} disabled={done !== null || !offer || offer.settled || offer.events === 0} onClick={() => void press()}>
        {label}
      </Button>
      {done ? (
        <span className={styles.done}>
          <Icon icon={CircleCheck} size={16} />
          <span>{done.message}</span>
        </span>
      ) : (
        <span className={styles.about}>{about()}</span>
      )}
      {failed && (
        <span role="alert" className={styles.failed}>
          {failed}
        </span>
      )}
    </span>
  );
}
