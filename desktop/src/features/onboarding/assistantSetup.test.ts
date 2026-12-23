import { describe, expect, it, vi } from "vitest";
import { createRpcClient } from "../../rpc/client";
import preferences from "../../../tests/fixtures/rpc/preferences.get.json";
import setup from "../../../tests/fixtures/rpc/setup.status.json";
import { prepareAssistant } from "./assistantSetup";

function client(state = "complete") {
  const request = vi.fn((method: string, _params: unknown): Promise<unknown> => {
    if (method === "setup.status") return Promise.resolve({ ...setup, state });
    if (method === "preferences.get" || method === "preferences.saveModels") return Promise.resolve(preferences);
    if (method === "setup.run") return Promise.resolve({ ...setup, state: "running" });
    throw new Error(method);
  });
  const rpc = createRpcClient({ kind: "mock", request, subscribe: () => () => {}, close: () => {} });
  return { rpc, request };
}

describe("onboarding with an installed runtime", () => {
  it("reuses the runtime without asking for an installer payload", async () => {
    const { rpc, request } = client();
    await prepareAssistant(rpc, "claude");
    expect(request.mock.calls.map(([method]) => method)).not.toContain("setup.run");
    expect(request).toHaveBeenCalledWith("preferences.saveModels", {
      models: { default: preferences.data.default, overrides: preferences.data.overrides, language: "en" },
      expectedRevision: preferences.data.revision,
    });
  });

  it("saves a different provider without carrying over an incompatible model", async () => {
    const { rpc, request } = client();
    await prepareAssistant(rpc, "codex");
    expect(request).toHaveBeenCalledWith("preferences.saveModels", {
      models: { default: { provider: "codex", model: "", effort: "" }, overrides: preferences.data.overrides, language: "en" },
      expectedRevision: preferences.data.revision,
    });
  });

  it("still installs when the runtime is missing", async () => {
    const { rpc, request } = client("idle");
    await prepareAssistant(rpc, "claude");
    expect(request).toHaveBeenCalledWith("setup.run", { provider: "claude" });
    expect(request.mock.calls.map(([method]) => method)).not.toContain("preferences.get");
  });
});
