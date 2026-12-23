import { Undo2 } from "lucide-react";
import { useState } from "react";

import { Banner, Button } from "../../components";
import { useT } from "../../i18n";
import type { LibraryLesson } from "../../rpc";
import { useActions } from "../../state";
import styles from "./Lesson.module.css";

export interface RestoreLessonProps {
  registryId: string;
  variant?: "primary" | "soft";
}

/** Brings a removed lesson back, or says what stops it: on its own page and in Library's details. */
export function RestoreLesson({ registryId, variant = "soft" }: RestoreLessonProps) {
  const t = useT();
  const r = t.lesson.removed;
  const actions = useActions();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ holder: LibraryLesson | null } | null>(null);

  const restore = async () => {
    setBusy(true);
    setProblem(null);
    const result = await actions.library.restoreLesson(registryId);
    setBusy(false);
    if (!result.ok) setProblem({ holder: null });
    else if (result.value.kind === "taken") setProblem({ holder: result.value.lesson });
    else actions.ui.toast({ message: r.restored, tone: "success" });
  };

  const holder = problem?.holder;
  return (
    <div className={styles.dialogFields}>
      <div>
        <Button variant={variant} icon={Undo2} loading={busy} onClick={() => void restore()}>
          {r.restore}
        </Button>
      </div>
      {problem && (
        <Banner tone="danger" action={holder ? { label: r.openHolder, onSelect: () => actions.ui.navigate({ name: "lesson", id: holder.id }) } : undefined}>
          {holder ? r.taken(holder.number ?? 0) : r.error}
        </Banner>
      )}
    </div>
  );
}
