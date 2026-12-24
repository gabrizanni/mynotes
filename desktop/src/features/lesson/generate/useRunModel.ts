import { useI18n } from "../../../i18n";
import type { MethodResult } from "../../../rpc";
import { assistantName } from "../platform";
import { useRpcData } from "../useRpcData";

type RequestedModel = MethodResult<"notes.plan">["data"]["requested_model"];

export interface RunModel {
  assistant: string;
  /** As Settings call it; null when the agent uses its own default, or nobody knows. */
  model: string | null;
  loading: boolean;
}

/** Who really writes: the engine says it in the plan, from the saved settings or the batch that is resumed. */
export function useRunModel(requested: RequestedModel, fallback: string): RunModel {
  const { t } = useI18n();
  const { provider, model, effort } = requested ?? { provider: "", model: "", effort: null };
  const catalog = useRpcData("models.catalog", provider && model ? { provider, saved: model, ...(effort ? { savedEffort: effort } : {}) } : null, `${provider}:${model}:${effort ?? ""}`);
  const assistant = provider ? assistantName(provider) : fallback;
  if (!provider || !model) return { assistant, model: null, loading: false };
  const label = catalog.status === "ready" ? (catalog.data.data.choices.find((choice) => choice.model === model)?.label ?? model) : model;
  // Some agents have a model for each depth, and say it in the name.
  const depth = effort && !label.includes("(") ? ` (${t.settings.assistant.efforts[effort] ?? effort})` : "";
  return { assistant, model: `${label}${depth}`, loading: catalog.status === "loading" };
}
