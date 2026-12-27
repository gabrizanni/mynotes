import { useEffect } from "react";

import { useActions, useAppState } from "../state";

/** How often it looks whether six hours have passed: a timer of hours stands still while the computer sleeps. */
const LOOK_EVERY_MS = 5 * 60_000;

/**
 * Searches for a newer MyNotes at start, every 6 hours, and when the window is back after that long
 * (`searchIfDue`). Turned off in Settings, nothing is asked.
 */
export function useUpdateSearch(): void {
  const { update } = useActions();
  const auto = useAppState((state) => state.update.auto);
  useEffect(() => {
    if (!auto) return undefined;
    const look = () => void update.searchIfDue();
    look();
    window.addEventListener("focus", look);
    const timer = setInterval(look, LOOK_EVERY_MS);
    return () => {
      window.removeEventListener("focus", look);
      clearInterval(timer);
    };
  }, [auto, update]);
}
