import { Button, Dialog } from "../../../components";
import { useI18n } from "../../../i18n";
import type { MethodParams } from "../../../rpc";
import { useRpcData } from "../useRpcData";
import { useRunModel } from "./useRunModel";

export interface ConfirmRunProps {
  /** `rewrite`: a new writing. `resume`: the same one, which had not come yet. `write`: lessons without notes. */
  kind: "rewrite" | "resume" | "write";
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
  const numbers = (params.lessons ?? "").split(",").map(Number).filter(Boolean);
  const words = {
    rewrite: { title: o.rewriteTitle, body: o.rewriteBody(assistant), confirm: o.rewriteConfirm },
    resume: { title: o.resumeTitle, body: o.resumeBody(assistant), confirm: o.resume },
    write: { title: o.writeTitle(t.lesson.lessonsLabel(numbers)), body: o.writeBody(assistant), confirm: t.lesson.generate.start },
  }[kind];
  return (
    <Dialog
      open
      role="alertdialog"
      onClose={onClose}
      title={words.title}
      description={[reason, words.body, model && o.runsWith(assistant, model), inWord && o.rewriteKeeps].filter(Boolean).join(" ")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button variant="primary" loading={plan.status === "loading" || loading} onClick={onConfirm}>
            {words.confirm}
          </Button>
        </>
      }
    />
  );
}
