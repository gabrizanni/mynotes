import { AudioLines, CalendarClock, CalendarPlus, FolderPlus, Mic, UserRound, type LucideIcon } from "lucide-react";

import { Button, Card, Icon, List, ListRow } from "../../components";
import { useT } from "../../i18n";
import { routeToHash } from "../../state";
import type { SpeechModel } from "../useSpeechModel";
import type { SetupItem, SetupItemId } from "./model";
import styles from "./Today.module.css";

const icons: Record<SetupItemId, LucideIcon> = { course: FolderPlus, speech: AudioLines, profile: UserRound, schedule: CalendarPlus, microphone: Mic, automatic: CalendarClock };

/** Not a page to go to: the download starts here, and says here how it goes. */
function SpeechRow({ speech }: { speech: SpeechModel }) {
  const t = useT();
  const f = t.today.finishSetup;
  return (
    <>
      <ListRow title={f.speech} description={speech.state === "failed" ? speech.why : speech.state === "downloading" ? f.speechRunning : f.speechBody} leading={<Icon icon={icons.speech} size={16} />} />
      <div className={styles.setupAction}>
        <Button size="sm" loading={speech.state === "downloading"} onClick={speech.download}>
          {speech.state === "failed" ? t.common.retry : t.settings.transcription.download}
        </Button>
      </div>
    </>
  );
}

/** Onboarding steps the student skipped (UX-SPEC §2 "Finish setup"), and what it did not manage to download. Hidden when none. */
export function FinishSetup({ items, speech }: { items: readonly SetupItem[]; speech: SpeechModel }) {
  const t = useT();
  const pending = items.filter((item) => !item.done);
  if (pending.length === 0) return null;
  return (
    <Card title={t.today.finishSetup.title} description={t.today.finishSetup.progress(items.length - pending.length, items.length)}>
      <List className={styles.setupList}>
        {pending.map((item) => (
          <li key={item.id}>
            {item.id === "speech" ? (
              <SpeechRow speech={speech} />
            ) : (
              <ListRow title={t.today.finishSetup[item.id]} leading={<Icon icon={icons[item.id]} size={16} />} href={routeToHash(item.target)} />
            )}
          </li>
        ))}
      </List>
    </Card>
  );
}
