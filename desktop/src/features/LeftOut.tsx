import { Disclosure } from "../components";
import { useI18n } from "../i18n";
import type { CaptureSource } from "../rpc";
import styles from "./LeftOut.module.css";

/** Of the events with one reason: a calendar can have hundreds that last all day. */
const SHOWN = 6;

/** The events of a calendar that are not lessons to record, and why; nothing when it took them all. */
export function LeftOut({ summary }: { summary: CaptureSource["summary"] }) {
  const { t, format } = useI18n();
  const words = t.settings.calendars.leftOut;
  if (!summary || summary.excluded === 0) return null;
  const byReason = new Map<string, string[]>();
  for (const { code, title, startsAt, repeats } of summary.issues ?? []) {
    const reason = words.reasons[code ?? ""] ?? words.reasons.INVALID_EVENT ?? "";
    // An event that lasts all day has a day alone, which is the same everywhere.
    const day = startsAt && format.dayShort(new Date(startsAt.includes("T") ? startsAt : `${startsAt}T00:00`));
    byReason.set(reason, [...(byReason.get(reason) ?? []), `${title.trim() || words.untitled}${day ? ` (${repeats ? words.from(day) : day})` : ""}`]);
  }
  if (byReason.size === 0) return <p className={styles.line}>{words.count(summary.excluded)}</p>;
  return (
    <Disclosure label={words.count(summary.excluded)}>
      <ul className={styles.reasons} role="list">
        {[...byReason].map(([reason, events]) => (
          <li key={reason}>
            {reason}: {events.slice(0, SHOWN).join(", ")}
            {events.length > SHOWN && ` ${words.more(events.length - SHOWN)}`}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}
