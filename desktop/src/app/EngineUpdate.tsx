import { useEffect, useState } from "react";

import { Banner, Button, ProgressBar } from "../components";
import { setupStopped } from "../features/onboarding/SetupStatus";
import { megabytes } from "../features/onboarding/model";
import { useT } from "../i18n";
import type { SetupStatus } from "../rpc/schema";
import { getSetupStatus, onSetupProgress, refusalReason, runSetup } from "../rpc/setup";
import styles from "./BackendFailure.module.css";

export interface EngineUpdateProps {
  /** Nothing is installed any more, on a computer that had finished the first setup. */
  missing?: boolean;
  /** Injected in tests; the app asks the Rust shell (`installer.rs`). */
  load?: () => Promise<SetupStatus>;
  start?: () => Promise<SetupStatus>;
  listen?: (listener: (status: SetupStatus) => void) => () => void;
}

/** No agent and no folder: an update keeps the ones already saved. */
const update = () => runSetup({});

/**
 * MyNotes on this computer is older than this app (`backend://status` → `ENGINE_OUTDATED`), for
 * example 0.4.1 under the first version with this window. One button updates it; when it is done
 * the shell starts the new one and the app takes this page's place by itself. The same page puts
 * back an engine that is gone (`NOT_INSTALLED` after a finished first setup).
 */
export function EngineUpdate({ missing = false, load = getSetupStatus, start = update, listen = onSetupProgress }: EngineUpdateProps) {
  const t = useT();
  const u = t.backend.update;
  const s = t.onboarding.setup;
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [versions, setVersions] = useState<{ installed: string; needed: string } | null>(null);
  const [refused, setRefused] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const stop = listen(setStatus);
    load().then(
      (loaded) => {
        if (!active) return;
        setStatus((current) => current ?? loaded);
        if (loaded.installed && loaded.needed) setVersions({ installed: loaded.installed, needed: loaded.needed });
      },
      () => undefined, // The button still works, and its refusal is shown.
    );
    return () => {
      active = false;
      stop();
    };
  }, [load, listen]);

  const begin = async () => {
    setRefused(null);
    try {
      const started = await start();
      setStatus((current) => (current?.state === "running" ? current : started));
    } catch (error) {
      setRefused(refusalReason(error));
    }
  };

  const running = status?.state === "running" || status?.state === "complete";
  const stopped = refused ?? (status?.state === "failed" ? (status.reason ?? "") : null);
  const { bytesDone, bytesTotal, stage } = status ?? {};
  return (
    <main className={styles.screen} aria-labelledby="engine-update-title">
      <div className={styles.panel}>
        <h1 id="engine-update-title" className={styles.title}>
          {missing ? u.missingTitle : u.title}
        </h1>
        {missing && <p className={styles.body}>{u.missingBody}</p>}
        {versions && <p className={styles.body}>{u.body(versions.installed, versions.needed)}</p>}
        <p className={styles.body}>{missing ? u.missingKept : u.kept}</p>
        {running ? (
          <div role="status" className={styles.panel}>
            <p className={styles.label}>{missing ? u.missingRunning : u.running}</p>
            {bytesTotal && typeof bytesDone === "number" ? (
              <ProgressBar
                label={s.stages[stage ?? ""] ?? s.running}
                value={bytesDone}
                max={bytesTotal}
                valueText={s.bytes(megabytes(bytesDone), megabytes(bytesTotal))}
              />
            ) : (
              <p className={styles.note}>{s.stages[stage ?? ""] ?? s.running}</p>
            )}
          </div>
        ) : (
          <>
            {stopped !== null && <Banner tone="danger">{setupStopped(t, stopped)}</Banner>}
            <div className={styles.actions}>
              <Button variant="primary" onClick={() => void begin()}>
                {stopped !== null ? s.retry : missing ? u.missingStart : u.start}
              </Button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
