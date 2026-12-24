import { Button, Dialog } from "../../../components";
import { useI18n } from "../../../i18n";
import type { MethodParams } from "../../../rpc";
import { useRpcData } from "../useRpcData";
import { useRunModel } from "./useRunModel";

export interface ConfirmRunProps {
  /** `rewrite`: a new writing. `resume`: the same one, which had not come yet. */
  kind: "rewrite" | "resume";
  /** What would be asked: the engine names the agent and the model it would start now. */
  params: MethodParams<"notes.run">;
  /** The agent of the saved settings, until the engine answers. */
  assistant: string;
  /** The Word has notes of these lessons: they stay until the new ones come. */
  inWord: boolean;
  /** What leads to this, when the sheet does not say it. */
  reason?: string | null;
  onClose: () => void;
  onConfirm: () => void;
}

/** Asked before every request that the subscription pays for. Read again each time: the settings may have changed. */
export function ConfirmRun({ kind, params, assistant: saved, inWord, reason, onClose, onConfirm }: ConfirmRunProps) {
  const { t } = useI18n();
  const o = t.lesson.outcome;
  const plan = useRpcData("notes.plan", params, JSON.stringify(params));
  const { assistant, model, loading } = useRunModel(plan.status === "ready" ? plan.data.data.requested_model : null, saved);
  const resuming = kind === "resume";
  return (
    <Dialog
      open
      role="alertdialog"
      onClose={onClose}
      title={resuming ? o.resumeTitle : o.rewriteTitle}
      description={[reason, resuming ? o.resumeBody(assistant) : o.rewriteBody(assistant), model && o.runsWith(assistant, model), inWord && o.rewriteKeeps].filter(Boolean).join(" ")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button variant="primary" loading={plan.status === "loading" || loading} onClick={onConfirm}>
            {resuming ? o.resume : o.rewriteConfirm}
          </Button>
        </>
      }
    />
  );
}
