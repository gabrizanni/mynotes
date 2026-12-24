import { useCallback, useMemo } from "react";

import { useI18n } from "../../i18n";
import type { CourseWord } from "../../rpc/lessons";
import { useActions } from "../../state";
import { openPath, revealPath } from "./platform";

/** Why Rust refused the path (`PathError::reason`, paths.rs). */
function reasonOf(error: unknown): unknown {
  return (error as { data?: { reason?: unknown } | null } | null)?.data?.reason;
}

/** Opens or shows a file, and the course Word, from any screen; says in words when it cannot. */
export function useOpenFile(): { openFile: (path: string, reveal?: boolean) => Promise<void>; openWord: (word: CourseWord, reveal?: boolean) => void } {
  const { t } = useI18n();
  const actions = useActions();
  const openFile = useCallback(
    async (path: string, reveal = false) => {
      const o = t.lesson.outcome;
      const name = path.split(/[\\/]/).pop() ?? path;
      try {
        const result = reveal ? await revealPath(path) : await openPath(path);
        if (result === "preview") actions.ui.toast({ message: o.opening(name), tone: "neutral" });
      } catch (error) {
        const reason = reasonOf(error);
        actions.ui.toast({ message: reason === "missing" ? o.openMissing(name) : reason === "kind" ? o.openKind(name) : o.openError, tone: "danger" });
      }
    },
    [actions, t],
  );
  const openWord = useCallback(
    (word: CourseWord, reveal = false) => {
      if (word.path) void openFile(word.path, reveal);
      else actions.ui.toast({ message: word.missing ? t.courses.notes.wordMissing : t.courses.notes.noFile, tone: "warning" });
    },
    [actions, t, openFile],
  );
  return useMemo(() => ({ openFile, openWord }), [openFile, openWord]);
}
