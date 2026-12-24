import { useCallback, useEffect, useState } from "react";

import { Banner } from "../components";
import { useT } from "../i18n";
import { getOldApps, revealOldApps, type OldApp } from "../rpc/native";
import { isTauriRuntime } from "../rpc/transports/tauri";
import styles from "./Shell.module.css";

export const DISMISSED_KEY = "mynotes.old-apps.dismissed";

const named = (apps: readonly OldApp[]) => apps.map((app) => `${app.name} ${app.version}`).join(", ");

export interface OldAppsProps {
  /** Injected in tests; the app asks the Rust shell (`old_apps.rs`). */
  load?: () => Promise<OldApp[]>;
  reveal?: () => Promise<unknown>;
}

const fromShell = () => (isTauriRuntime() ? getOldApps() : Promise.resolve([]));

/**
 * The app of 0.4 is called MyNotes too, and offers to put its own engine back. MyNotes never
 * removes an app: it says which one is still there and shows it, and goes quiet when it is gone.
 */
export function OldApps({ load = fromShell, reveal = revealOldApps }: OldAppsProps) {
  const t = useT();
  const [apps, setApps] = useState<OldApp[]>([]);
  const [dismissed, setDismissed] = useState(() => read());
  const look = useCallback(() => {
    load().then(setApps, () => undefined); // Not worth a message: the notice only helps.
  }, [load]);
  useEffect(() => {
    look();
    window.addEventListener("focus", look); // Back from the Finder.
    return () => window.removeEventListener("focus", look);
  }, [look]);

  const names = named(apps);
  if (!names || names === dismissed) return null;
  const dismiss = () => {
    setDismissed(names);
    try {
      window.localStorage.setItem(DISMISSED_KEY, names);
    } catch {
      // Storage blocked: quiet for this session only.
    }
  };
  return (
    <div className={styles.notice}>
      <Banner tone="info" action={{ label: t.backend.oldApps.show, onSelect: () => void reveal().catch(() => undefined) }} onDismiss={dismiss}>
        {t.backend.oldApps.body(names)}
      </Banner>
    </div>
  );
}

function read(): string | null {
  try {
    return window.localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}
