import { useEffect, useRef } from "react";

export const RECHECK_MS = 4000;

/**
 * While an assistant's program is not there: look again every few seconds and as the student comes back to the
 * window, having installed it. `look` only looks (no request is paid for, nothing is said if it fails); one at a time.
 */
export function useRecheck(active: boolean, look: () => Promise<unknown>): void {
  const looking = useRef(false);
  useEffect(() => {
    if (!active) return undefined;
    const again = () => {
      if (looking.current) return;
      looking.current = true;
      void look()
        .catch(() => undefined)
        .finally(() => {
          looking.current = false;
        });
    };
    const timer = setInterval(again, RECHECK_MS);
    window.addEventListener("focus", again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", again);
    };
  }, [active, look]);
}
