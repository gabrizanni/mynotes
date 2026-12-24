import { CircleCheck } from "lucide-react";

import { Icon } from "../../components";
import { useI18n } from "../../i18n";
import { backendDate, localDay } from "../../rpc/lessons";
import styles from "./Settings.module.css";

/**
 * When the assistant last answered, from any app. Some assistants (Antigravity) offer no way to
 * check a sign-in: an answer on record is the proof. A sign-in known to be missing still wins.
 */
export function lastAnswer(status: string | null, lastSuccessAt: string | null | undefined): Date | null {
  return status === "ready" || status === "unverified" ? backendDate(lastSuccessAt) : null;
}

export function LastAnswer({ at }: { at: Date }) {
  const { t, format } = useI18n();
  const a = t.settings.assistant;
  const today = localDay(at) === localDay(new Date());
  return (
    <span className={styles.answered}>
      <Icon icon={CircleCheck} size={16} className={styles.okIcon} />
      {today ? a.answeredToday(format.time(at)) : a.answeredOn(format.dayShort(at), format.time(at))}
    </span>
  );
}
