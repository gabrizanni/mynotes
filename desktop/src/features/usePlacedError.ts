import { useCallback, useEffect, useRef, useState } from "react";

import { useActions } from "../state";

/**
 * Why something that matters did not work, said where the student did it and until they try again: a
 * notice goes away by itself, and with it the only trace of a save that failed. If by then they are on
 * another page, it is a notice.
 */
export function usePlacedError(): [error: string | null, place: (words: string | null) => void] {
  const { ui } = useActions();
  const here = useRef(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const place = useCallback(
    (words: string | null) => {
      if (here.current) setError(words);
      else if (words) ui.toast({ message: words, tone: "danger" });
    },
    [ui],
  );
  return [error, place];
}
