import { useCallback, useEffect, useState } from "react";

import { Banner, Button, Dialog } from "../components";
import { FeedbackButton } from "../features/feedback";
import { useI18n } from "../i18n";
import { useActions, useAppState } from "../state";
import type { Trouble } from "../state/slices/workspace";

/**
 * MyNotes cannot use its settings or its work folder, so no page can do anything: over the whole
 * window, why and the way out (docs/SERVE.md, "What the student reads"). The page stays under it
 * as it was, and goes on as soon as MyNotes can work again.
 */
export function WorkspaceTrouble() {
  const trouble = useAppState((state) => state.workspace.trouble);
  // Another trouble starts from its own question, not from the answer to the one before.
  return trouble && <TroubleDialog key={trouble.code} trouble={trouble} />;
}

function TroubleDialog({ trouble }: { trouble: Trouble }) {
  const { t, lang } = useI18n();
  const w = t.backend.workspace;
  const { ui, workspace } = useActions();
  const [busy, setBusy] = useState<"check" | "repair" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const words = w.codes[trouble.code] ?? w.unknown;
  // The student comes back after plugging in the disk, or putting the folder back.
  const { check } = workspace;
  const look = useCallback(() => void check(), [check]);
  useEffect(() => {
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [look]);

  const again = async () => {
    setBusy("check");
    setNote(null);
    const works = await check();
    setBusy(null);
    if (!works) setNote(w.still);
  };
  const repair = async (run: () => Promise<{ ok: true; said: string } | { ok: false }>) => {
    setBusy("repair");
    setNote(null);
    const result = await run();
    setBusy(null);
    if (result.ok) ui.toast({ message: result.said, tone: "success" });
    else setNote(w.failed);
  };
  const restore = () =>
    repair(async () => {
      const result = await workspace.restoreSettings();
      if (!result.ok) return result;
      const { status, message } = result.value;
      return { ok: true, said: (lang === "it" && message) || (w.restored[status] ?? w.works) };
    });
  const create = () => repair(async () => ((await workspace.create()).ok ? { ok: true, said: w.created } : { ok: false }));

  const fix = trouble.code === "SETTINGS_DAMAGED" ? w.restore : trouble.code === "SETTINGS_LOST" ? w.startSettings : null;
  return (
    <Dialog
      open
      role="alertdialog"
      dismissible={false}
      onClose={() => undefined}
      title={asking ? w.createTitle : words.title}
      description={asking ? w.createBody : (lang === "it" && trouble.message) || words.body}
      footer={
        asking ? (
          <>
            <Button variant="ghost" disabled={busy !== null} onClick={() => setAsking(false)}>
              {t.common.cancel}
            </Button>
            <Button variant="primary" loading={busy === "repair"} onClick={() => void create()}>
              {w.create}
            </Button>
          </>
        ) : (
          <>
            {trouble.code === "WORKSPACE_GONE" && (
              <Button variant="ghost" disabled={busy !== null} onClick={() => setAsking(true)}>
                {w.createAsk}
              </Button>
            )}
            <Button variant={fix ? "outline" : "primary"} loading={busy === "check"} disabled={busy === "repair"} onClick={() => void again()}>
              {t.common.retry}
            </Button>
            {fix && (
              <Button variant="primary" loading={busy === "repair"} disabled={busy === "check"} onClick={() => void restore()}>
                {fix}
              </Button>
            )}
          </>
        )
      }
    >
      {note && <Banner tone="warning">{note}</Banner>}
      <div>
        <FeedbackButton named />
      </div>
    </Dialog>
  );
}
