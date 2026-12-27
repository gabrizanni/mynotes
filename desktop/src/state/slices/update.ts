/**
 * "A newer MyNotes is out": what the last search said, what the student answered to the reminder
 * (updateReminder.ts) and how the download goes. The engine does the asking and the downloading
 * (`update.check`, `.download`, `.open`); the download's progress is in the jobs slice.
 */
import type { UpdateCheck } from "../../rpc";
import { runJob } from "../../rpc/jobs";
import { isTauriRuntime } from "../../rpc/transports/tauri";
import type { SliceContext } from "../types";
import { AUTO_KEY, isQuiet, keep, putOff, readAuto, readReminder, REMINDER_KEY, reminderFor, type Reminder } from "../updateReminder";

export interface NewVersion {
  readonly version: string;
  /** The page that says what changes. */
  readonly notes: string | null;
  /** The file for this computer, for the browser. */
  readonly url: string | null;
  /** The app can download the file and open it itself. */
  readonly canInstall: boolean;
}

/** `opened`: the installer or disk image is open. `browser`: the student downloads it there. */
export type UpdatePhase = "ask" | "downloading" | "opened" | "browser" | "failed";

export interface UpdateState {
  /** Search by itself, and remind. */
  readonly auto: boolean;
  readonly searching: boolean;
  /** When the last search ended. */
  readonly searchedAt: number | null;
  /** What the last search said. One that got no answer says so only when the student asked for it. */
  readonly outcome: "newer" | "current" | "unreachable" | null;
  /** The newer version the last search with an answer found. */
  readonly found: NewVersion | null;
  readonly reminder: Reminder | null;
  readonly dialog: boolean;
  readonly phase: UpdatePhase;
  /** What stopped the download or the opening. */
  readonly failure: unknown;
}

export const updateInitial = (): UpdateState => ({
  auto: readAuto(),
  searching: false,
  searchedAt: null,
  outcome: null,
  found: null,
  reminder: readReminder(),
  dialog: false,
  phase: "ask",
  failure: null,
});

export const SEARCH_EVERY_MS = 6 * 3_600_000;

export function updateActions(ctx: SliceContext<"update">) {
  const remember = (reminder: Reminder) => {
    keep(REMINDER_KEY, JSON.stringify(reminder));
    ctx.set({ reminder });
  };
  const current = (version: string) => reminderFor(ctx.get().reminder, version);

  /** One system notification for a version, to a student who is not looking: in front of them there is the banner. */
  const announce = (version: string) => {
    const reminder = current(version);
    if (!ctx.get().auto || reminder.notified || isQuiet(reminder, Date.now()) || !isTauriRuntime() || document.hasFocus()) return;
    remember({ ...reminder, notified: true });
    void import("../../rpc/native").then((native) => native.notifyUpdate(version)).catch(() => undefined);
  };

  let running: Promise<void> | null = null;
  let byHand = false;

  const ask = async () => {
    ctx.set({ searching: true });
    let answer: UpdateCheck | null = null;
    try {
      answer = (await ctx.rpc.call("update.check")).data;
    } catch {
      // No answer, like UNKNOWN.
    }
    const ended = { searching: false, searchedAt: Date.now() };
    if (answer?.status === "NEWER" && answer.version) {
      const found: NewVersion = { version: answer.version, notes: answer.notes ?? null, url: answer.url ?? null, canInstall: answer.canInstall === true };
      // A newer one than before starts from the question, unless a download is going on.
      const another = ctx.get().found?.version !== found.version && ctx.get().phase !== "downloading";
      ctx.set({ ...ended, outcome: "newer", found, ...(another ? { phase: "ask", failure: null } : {}) });
      announce(found.version);
    } else if (answer?.status === "CURRENT") {
      ctx.set({ ...ended, outcome: "current", found: null, dialog: false });
    } else {
      // What was found before is still true.
      ctx.set(byHand ? { ...ended, outcome: "unreachable" } : ended);
    }
  };

  /** One search at a time: the student's button joins the one that is going on. */
  const search = (asked: boolean) => {
    byHand ||= asked;
    running ??= ask().finally(() => {
      running = null;
      byHand = false;
    });
    return running;
  };

  /** Opens what was downloaded. The steps are in the dialog, which comes back if it was closed meanwhile. */
  const open = async () => {
    await ctx.rpc.call("update.open");
    ctx.set({ phase: "opened", failure: null, dialog: true });
  };
  const stopped = (failure: unknown) => ctx.set({ phase: "failed", failure, dialog: true });

  return {
    searchNow: () => search(true),
    /** At start, then every 6 hours; never when the student turned it off. */
    searchIfDue: async () => {
      const { auto, searchedAt } = ctx.get();
      if (auto && (searchedAt === null || Date.now() - searchedAt >= SEARCH_EVERY_MS)) await search(false);
    },
    setAuto: (auto: boolean) => {
      keep(AUTO_KEY, auto ? "on" : "off");
      ctx.set({ auto });
    },
    openDialog: () => ctx.set({ dialog: true }),
    closeDialog: () => ctx.set({ dialog: false }),
    later: () => {
      const version = ctx.get().found?.version;
      if (!version) return;
      remember(putOff(current(version), Date.now()));
      ctx.set({ dialog: false });
    },
    skip: () => {
      const version = ctx.get().found?.version;
      if (!version) return;
      remember({ ...current(version), skipped: true });
      ctx.set({ dialog: false });
    },
    /** Downloads, checks and opens, with no other click. Also "Try again": the engine goes on from what had come. */
    download: async () => {
      if (ctx.get().phase === "downloading") return;
      ctx.set({ phase: "downloading", failure: null });
      try {
        await runJob(ctx.rpc, "update.download", undefined);
        await open();
      } catch (error) {
        stopped(error);
      }
    },
    openAgain: () => open().catch(stopped),
    inBrowser: () => ctx.set({ phase: "browser", failure: null }),
  };
}
