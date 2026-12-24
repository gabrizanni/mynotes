import { useState } from "react";

import { useActions } from "../../state";
import type { ActionResult } from "../../state/result";
import { useWhy } from "../useWhy";

/** One change to a lesson's files at a time: which one is under way, and why the last did not work. */
export function useChange(ours: string) {
  const actions = useActions();
  const why = useWhy();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  /** `key` names the button that waits. Null when it failed: the reason is in `failed`. */
  const run = async <T>(key: string, change: () => Promise<ActionResult<T>>, done?: (value: T) => string): Promise<{ value: T } | null> => {
    setBusy(key);
    setFailed(null);
    const result = await change();
    setBusy(null);
    if (!result.ok) {
      setFailed(why(result, ours));
      return null;
    }
    if (done) actions.ui.toast({ message: done(result.value), tone: "success" });
    return { value: result.value };
  };

  return { busy, failed, run, forget: () => setFailed(null) };
}
