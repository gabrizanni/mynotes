/**
 * From "MyNotes X is out" to the new one, one button at a time: download and open (Windows, Mac), or the
 * browser (when the app cannot, and on Linux, where it opens the release page). MyNotes never replaces
 * itself: the student closes it.
 */
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";

import { isMac } from "../../app/platform";
import { Banner, Button, Dialog } from "../../components";
import { useT } from "../../i18n";
import { shallowEqual, useActions, useAppState, type AppState } from "../../state";
import type { NewVersion, UpdatePhase } from "../../state/slices/update";
import { DownloadProgress } from "../DownloadProgress";
import { openPage } from "../openPage";
import { isWindows } from "../settings/platform";
import { useWhy } from "../useWhy";
import styles from "./UpdateDialog.module.css";

const runningDownload = ({ jobs }: AppState) => jobs.order.map((id) => jobs.byId[id]).find((job) => job?.kind === "app-update" && job.state === "running") ?? null;

export function UpdateDialog() {
  const { found, phase, failure } = useAppState((state) => ({ found: state.update.found, phase: state.update.phase, failure: state.update.failure }), shallowEqual);
  return found ? <Steps found={found} phase={phase} failure={failure} /> : null;
}

function Steps({ found, phase, failure }: { found: NewVersion; phase: UpdatePhase; failure: unknown }) {
  const t = useT();
  const u = t.update;
  const why = useWhy();
  const { update } = useActions();
  const job = useAppState(runningDownload);
  // The engine opens the file by itself on Windows and on a Mac alone.
  const mac = !isWindows() && (found.canInstall || isMac());
  // Linux has two packages: its link is the release page, where the student picks one.
  const linux = !isWindows() && !mac;
  const { url, notes } = found;

  const browse = () => {
    if (!url) return;
    openPage(url);
    update.inBrowser();
  };
  const steps = (
    <ol className={styles.steps}>
      {(mac ? u.macSteps : linux ? u.pageSteps : u.traySteps).map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ol>
  );

  const views: Record<UpdatePhase, { body: ReactNode; footer?: ReactNode }> = {
    ask: {
      body: (
        <>
          <p className="type-body">{u.kept}</p>
          <p className="type-body">{u.finishFirst}</p>
          <div className={styles.asides}>
            {notes && (
              <Button size="sm" variant="ghost" trailingIcon={ExternalLink} onClick={() => openPage(notes)}>
                {u.changes}
              </Button>
            )}
            <Button size="sm" variant="ghost" className={styles.skip} onClick={update.skip}>
              {u.skip}
            </Button>
          </div>
        </>
      ),
      footer: (
        <>
          <Button variant="outline" onClick={update.later}>
            {u.later}
          </Button>
          <Button variant="primary" data-autofocus disabled={!found.canInstall && !url} onClick={found.canInstall ? () => void update.download() : browse}>
            {linux ? u.downloadPage : found.canInstall && !mac ? u.downloadInstall : u.download}
          </Button>
        </>
      ),
    },
    downloading: {
      body: (
        <>
          <DownloadProgress download={{ label: u.downloading(found.version), stage: job?.stage ?? null, progress: job?.progress ?? null }} />
          <p className="type-small">{u.goesOn}</p>
        </>
      ),
    },
    opened: {
      body: mac ? (
        <>
          <p className="type-body">{u.diskOpen}</p>
          {steps}
        </>
      ) : (
        <p className="type-body">{u.installerOpen}</p>
      ),
      footer: (
        <Button variant="soft" onClick={() => void update.openAgain()}>
          {u.openAgain}
        </Button>
      ),
    },
    browser: {
      body: (
        <>
          <p className="type-body">{linux ? u.pageStarted : u.browserStarted}</p>
          {steps}
        </>
      ),
      footer: (
        <Button variant="soft" onClick={browse}>
          {u.openAgain}
        </Button>
      ),
    },
    failed: {
      body: <Banner tone="danger">{why(failure, u.failed)}</Banner>,
      footer: (
        <>
          {url && (
            <Button variant="ghost" onClick={browse}>
              {u.withBrowser}
            </Button>
          )}
          <Button variant="primary" onClick={() => void update.download()}>
            {t.common.retry}
          </Button>
        </>
      ),
    },
  };
  const view = views[phase];
  return (
    <Dialog open onClose={update.closeDialog} title={u.title(found.version)} footer={view.footer}>
      {view.body}
    </Dialog>
  );
}
