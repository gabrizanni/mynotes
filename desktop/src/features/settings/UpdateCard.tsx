import { RotateCw } from "lucide-react";

import { version } from "../../../package.json";
import { Button, Card, Toggle } from "../../components";
import { useT } from "../../i18n";
import { shallowEqual, useActions, useAppState } from "../../state";
import styles from "./Settings.module.css";

/** Settings → General: the version on this computer, the search by hand, and whether MyNotes searches by itself. */
export function UpdateCard() {
  const t = useT();
  const u = t.update.settings;
  const { update } = useActions();
  const { auto, searching, outcome, found } = useAppState(
    (state) => ({ auto: state.update.auto, searching: state.update.searching, outcome: state.update.outcome, found: state.update.found }),
    shallowEqual,
  );
  // Put off or skipped, it is still offered here.
  const offered = !searching && outcome === "newer" ? found : null;
  const said = searching ? u.checking : offered ? t.update.out(offered.version) : outcome === "current" ? u.current : outcome === "unreachable" ? u.unreachable : "";
  return (
    <Card title={u.title} headingLevel={3}>
      <div className={styles.cardStack}>
        <div className={styles.actionRow}>
          <div>
            <p className={styles.rowTitle}>{u.installed(version)}</p>
            <p className={styles.muted} role="status">
              {said}
            </p>
          </div>
          <span className={styles.buttonRow}>
            {offered && (
              <Button size="sm" variant="primary" onClick={update.openDialog}>
                {t.update.action}
              </Button>
            )}
            <Button size="sm" variant="outline" icon={RotateCw} loading={searching} onClick={() => void update.searchNow()}>
              {u.check}
            </Button>
          </span>
        </div>
        <div className={styles.divider} />
        <Toggle label={u.auto} description={u.autoHint} checked={auto} onChange={update.setAuto} />
      </div>
    </Card>
  );
}
