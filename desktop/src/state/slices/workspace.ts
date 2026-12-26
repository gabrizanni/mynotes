/**
 * Whether MyNotes can work at all. With settings it cannot use, or without its work folder, the
 * engine answers every method the same way (docs/SERVE.md, "What the student reads"). It is kept
 * here once, whichever call or topic met it first, and `app/WorkspaceTrouble.tsx` shows the way out.
 */
import type { SettingsRestore } from "../../rpc";
import { refusalCode } from "../../rpc/errors";
import { attempt, type ActionResult } from "../result";
import type { SliceContext } from "../types";

export interface Trouble {
  readonly code: string;
  /** The engine's own sentence, in Italian. */
  readonly message: string | null;
}

export interface WorkspaceState {
  readonly trouble: Trouble | null;
  /** Goes up each time MyNotes can work again: what a screen could not read is read again. */
  readonly round: number;
}

export const workspaceInitial: WorkspaceState = { trouble: null, round: 0 };

/** The trouble an error speaks of, from a call, a job or a watched topic; null for any other error. */
export function troubleIn(error: unknown): Trouble | null {
  const code = refusalCode(error);
  if (!code || !/^(SETTINGS|WORKSPACE)_/.test(code)) return null;
  const message = (error as { message?: unknown }).message;
  return { code, message: typeof message === "string" && message ? message : null };
}

export function workspaceActions(ctx: SliceContext<"workspace">, readAll: () => Promise<unknown>) {
  const over = async () => {
    if (!ctx.get().trouble) return;
    ctx.set((state) => ({ trouble: null, round: state.round + 1 }));
    await readAll();
  };
  /** Whether MyNotes can work now; if not, `trouble` says why it cannot. */
  const check = async (): Promise<boolean> => {
    try {
      await ctx.rpc.call("config.get");
    } catch (error) {
      if (troubleIn(error)) return false; // Already reported by the call itself (app.ts).
    }
    await over();
    return true;
  };
  return {
    report: (error: unknown) => {
      const trouble = troubleIn(error);
      const now = ctx.get().trouble;
      if (trouble && (trouble.code !== now?.code || trouble.message !== now.message)) ctx.set({ trouble });
    },
    check,
    /** Puts the last settings that work back, or new ones when none was kept. */
    restoreSettings: (): Promise<ActionResult<SettingsRestore>> =>
      attempt(async () => {
        const { data } = await ctx.rpc.call("config.restore");
        await check();
        return data;
      }),
    /** Starts again with an empty work folder, in place of one that is gone. */
    create: () =>
      attempt(async () => {
        await ctx.rpc.call("workspace.create");
        await check();
      }),
  };
}
