import type { RpcClient } from "../../rpc";
import type { Provider } from "./model";

/** An installed runtime needs a provider preference, not another runtime download. */
export async function prepareAssistant(rpc: RpcClient, provider: Provider): Promise<void> {
  const status = await rpc.call("setup.status");
  if (status.state !== "complete") {
    await rpc.call("setup.run", { provider });
    return;
  }
  const { data } = await rpc.call("preferences.get");
  const selection = data.default.provider === provider
    ? { provider, model: data.default.model, effort: data.default.effort }
    : { provider, model: "", effort: "" };
  const saved = await rpc.call("preferences.saveModels", {
    models: {
      default: selection,
      overrides: { chat: data.overrides.chat ?? null, notes: data.overrides.notes ?? null },
      language: data.language === "it" ? "it" : "en",
    },
    expectedRevision: data.revision,
  });
  if (saved.exitCode !== 0) throw new Error("The assistant preference could not be saved");
}
