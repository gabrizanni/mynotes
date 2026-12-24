import { Button, Dialog } from "../../../components";
import { useI18n } from "../../../i18n";
import type { MethodParams } from "../../../rpc";
import { useRpcData } from "../useRpcData";
import { jobLessonNumbers, knowBefore, rewrittenIn } from "./model";
import { pointLines } from "./texts";
import { useRunModel } from "./useRunModel";

export interface ConfirmRunProps {
  /** `rewrite`: a new writing. `resume`: the same one, which had not come yet. `write`: lessons without notes. `keep`: one that came out short stays, and the others go on. */
  kind: "rewrite" | "resume" | "write" | "keep";
  /** What would be asked: the engine names the agent and the model it would start now. */
  params: MethodParams<"notes.run">;
  /** The agent of the saved settings, until the engine answers. */
  assistant: string;
  /** The Word has notes of these lessons: they stay until the new ones come. */
  inWord: boolean;
  /** The requests it takes as far as is known, until the engine answers. */
  requests: number;
  /** The lesson that stays as it is, for `keep`. */
  kept: number | null;
  /** What leads to this, when the sheet does not say it. */
  reason?: string | null;
  /** The sheet behind it shows already what there is to know before the notes start. */
  beforeSaid: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

/** Asked before every request that the subscription pays for. Read again each time: the settings may have changed. */
export function ConfirmRun({ kind, params, assistant: saved, inWord, requests, kept, reason, beforeSaid, onClose, onConfirm }: ConfirmRunProps) {
  const { t, lang } = useI18n();
  const o = t.lesson.outcome;
  const plan = useRpcData("notes.plan", params, JSON.stringify(params));
  const { assistant, model, loading } = useRunModel(plan.status === "ready" ? plan.data.data.requested_model : null, saved);
  const answer = plan.status === "ready" ? plan.data.data : null;
  // Asked to write from scratch, the engine names the lessons whose text in the Word will not be replaced.
  const stays = params.regenerate ? rewrittenIn(answer) : [];
  const staysWords = lang === "it" && stays.every((row) => row.words) ? stays.map((row) => row.words).join(" ") : stays.length > 0 ? o.notOurs(t.lesson.lessonsLabel(jobLessonNumbers({ lectureIds: stays.map((row) => row.lectureId) }))) : null;
  const numbers = (params.lessons ?? "").split(",").map(Number).filter(Boolean);
  const before = beforeSaid ? [] : pointLines(t, lang, knowBefore(answer), numbers.length > 1);
  // An older engine writes them all in one request, and does not count.
  const n = answer ? (answer.requests ?? 1) : requests;
  const words = {
    keep: { title: o.keepTitle(t.lesson.lessonsLabel(kept === null ? [] : [kept])), body: o.keepBody(t.lesson.lessonsLabel(numbers.filter((number) => number !== kept)), assistant, n), confirm: o.keepConfirm },
    rewrite: { title: o.rewriteTitle, body: o.rewriteBody(assistant, n), confirm: o.rewriteConfirm },
    resume: { title: o.resumeTitle, body: o.resumeBody(assistant, n), confirm: o.resume },
    write: { title: o.writeTitle(t.lesson.lessonsLabel(numbers)), body: o.writeBody(assistant, n), confirm: t.lesson.generate.start },
  }[kind];
  return (
    <Dialog
      open
      role="alertdialog"
      onClose={onClose}
      title={words.title}
      description={[reason, ...before, words.body, model && o.runsWith(assistant, model), staysWords, inWord && kind !== "keep" && stays.length === 0 && o.rewriteKeeps].filter(Boolean).join(" ")}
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
