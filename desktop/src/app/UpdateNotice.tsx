import { Banner } from "../components";
import { useT } from "../i18n";
import { shallowEqual, useActions, useAppState } from "../state";
import { isQuiet, reminderFor } from "../state/updateReminder";
import styles from "./Shell.module.css";
import { useNow } from "./useNow";

/** "MyNotes X is out", on every page until the student updates, puts it off or skips that version. */
export function UpdateNotice() {
  const t = useT();
  const { update } = useActions();
  const { auto, found, reminder } = useAppState((state) => ({ auto: state.update.auto, found: state.update.found, reminder: state.update.reminder }), shallowEqual);
  const now = useNow(60_000); // It comes back with MyNotes left open.
  if (!auto || !found || isQuiet(reminderFor(reminder, found.version), now.getTime())) return null;
  return (
    <div className={styles.notice}>
      <Banner tone="info" action={{ label: t.update.action, onSelect: update.openDialog }} other={{ label: t.update.later, onSelect: update.later }} onDismiss={update.later}>
        {t.update.out(found.version)}
      </Banner>
    </div>
  );
}
