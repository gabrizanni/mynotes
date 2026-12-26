import { useEffect, useState } from "react";

import { isTauriRuntime } from "../rpc/transports/tauri";

/** Whether the system gave the app its record shortcut. Wayland gives none, and another app may hold the keys. */
export function useRecordShortcut(): boolean {
  const [given, setGiven] = useState(true);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let gone = false;
    void import("../rpc/native")
      .then((native) => native.recordShortcutGiven())
      .then((answer) => {
        if (!gone) setGiven(answer);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, []);
  return given;
}
