import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { MethodName, MethodParams, MethodResult } from "../../rpc";
import { useAppState, useRpc } from "../../state";

export type RpcData<T> = { status: "loading"; data: null } | { status: "ready"; data: T } | { status: "error"; data: null; error: unknown };

/**
 * One RPC read owned by a screen (history, style, transcript): not mirrored in the store
 * because no notification updates it. `key` re-runs the call; `reload()`, or another `version` of
 * what it depends on, runs it again under what is on screen. `params` null: nothing is asked, and
 * what was read before is old when something is asked again.
 */
export function useRpcData<M extends MethodName>(method: M, params: MethodParams<M> | null, key: string, version = ""): RpcData<MethodResult<M>> & { reload: () => void } {
  const rpc = useRpc();
  /** Goes up when MyNotes can work again, after a while in which every read failed. */
  const works = useAppState((state) => state.workspace.round);
  const [state, setState] = useState<RpcData<MethodResult<M>>>({ status: "loading", data: null });
  const [round, setRound] = useState(0);
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const lastKey = useRef<string | null>(null);
  const asking = params !== null;

  useEffect(() => {
    const current = paramsRef.current;
    if (!asking || current === null) {
      lastKey.current = null;
      return undefined;
    }
    let alive = true;
    // A reload keeps the current data on screen; another key starts from loading.
    const sameKey = lastKey.current === key;
    lastKey.current = key;
    setState((previous) => (sameKey && previous.status === "ready" ? previous : { status: "loading", data: null }));
    const call = (name: M, args: MethodParams<M>) => (rpc.call as (this: void, name: M, args: MethodParams<M>) => Promise<MethodResult<M>>)(name, args);
    call(method, current).then(
      (data) => {
        if (alive) setState({ status: "ready", data });
      },
      (error: unknown) => {
        if (alive) setState({ status: "error", data: null, error });
      },
    );
    return () => {
      alive = false;
    };
  }, [rpc, method, key, round, version, asking, works]);

  const reload = useCallback(() => setRound((value) => value + 1), []);
  // Stable between renders, so callers can memoize on it (a new object each render looped StyleTab).
  return useMemo(() => ({ ...state, reload }), [state, reload]);
}
