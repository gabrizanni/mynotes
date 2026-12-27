import { AudioLines, CalendarClock, CalendarPlus, FileCheck, FolderPlus, Mic, UserRound, type LucideIcon } from "lucide-react";

import { Button, Card, Icon, List, ListRow } from "../../components";
import { useT } from "../../i18n";
import { routeToHash } from "../../state";
import { DownloadProgress } from "../DownloadProgress";
import type { Download, DownloadId } from "../useDownload";
import type { SetupItem, SetupItemId } from "./model";
import styles from "./Today.module.css";

const icons: Record<SetupItemId, LucideIcon> = { course: FolderPlus, speech: AudioLines, office: FileCheck, profile: UserRound, schedule: CalendarPlus, microphone: Mic, automatic: CalendarClock };

/** Not a page to go to: the download starts here, and says here how it goes. */
function DownloadRow({ download }: { download: Download }) {
  const t = useT();
  const f = t.today.finishSetup;
  const { id, state } = download;
  return (
    <>
      <ListRow title={f[id]} description={state === "failed" ? download.why : state === "downloading" ? f.running : f.bodies[id]} leading={<Icon icon={icons[id]} size={16} />} />
      <div className={styles.setupAction}>
        {state === "downloading" && download.stage && <DownloadProgress download={download} />}
        <Button size="sm" loading={state === "downloading"} onClick={download.start}>
          {state === "failed" ? t.common.retry : id === "speech" ? t.settings.transcription.download : t.settings.diagnostics.officeDownload}
        </Button>
      </div>
    </>
  );
}

/** Onboarding steps the student skipped (UX-SPEC §2 "Finish setup"), and what it did not manage to download. Hidden when none. */
export function FinishSetup({ items, downloads }: { items: readonly SetupItem[]; downloads: Readonly<Record<DownloadId, Download>> }) {
  const t = useT();
  const pending = items.filter((item) => !item.done);
  if (pending.length === 0) return null;
  return (
    <Card title={t.today.finishSetup.title} description={t.today.finishSetup.progress(items.length - pending.length, items.length)}>
      <List className={styles.setupList}>
        {pending.map((item) => (
          <li key={item.id}>
            {item.id === "speech" || item.id === "office" ? (
              <DownloadRow download={downloads[item.id]} />
            ) : (
              <ListRow title={t.today.finishSetup[item.id]} leading={<Icon icon={icons[item.id]} size={16} />} href={routeToHash(item.target)} />
            )}
          </li>
        ))}
      </List>
    </Card>
  );
}
