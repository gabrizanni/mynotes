/** Settings › AI assistant with one that nobody can check (Antigravity): what it did is the proof. */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import doctorFixture from "../../../tests/fixtures/rpc/doctor.get.json";
import preferencesFixture from "../../../tests/fixtures/rpc/preferences.get.json";
import { loadAll, mockApp } from "../../../tests/unit/helpers";
import { I18nProvider, type Lang } from "../../i18n";
import { it as italian } from "../../i18n/it";
import { StoreProvider } from "../../state";
import type { SettingsSection } from "../../state/routes";
import { RpcCode, RpcError } from "../../rpc";
import { SettingsPage } from ".";

// Local noon and morning, whatever the zone the tests run in.
const NOW = new Date(2026, 10, 26, 12, 0);
const at = (day: number, hour: number, minute: number) => new Date(2026, 10, day, hour, minute).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

async function open(section: SettingsSection, status: object, efforts: string[] = ["medium"], lang: Lang = "it") {
  const preferences = structuredClone(preferencesFixture) as { data: Record<string, unknown> };
  preferences.data.default = { provider: "agy", model: "gemini-4-hydrogen", effort: "medium" };
  const doctor = structuredClone(doctorFixture) as { data: { checks: Record<string, unknown> } };
  doctor.data.checks = { agent: { provider: "agy", ...status } };
  const saved = { id: "gemini-4-hydrogen", model: "gemini-4-hydrogen", provider: "agy", label: "gemini-4-hydrogen", default_effort: "", supported_efforts: efforts, availability: "assumed", selectable: true, source: "saved_preference" };
  const { app } = mockApp("default", {
    now: NOW,
    fixtures: { "preferences.get": preferences, "doctor.get": doctor },
    answers: {
      "provider.status": () => ({ exitCode: 0, data: { provider: "agy", ...status } }),
      "models.catalog": () => ({ exitCode: 0, data: { provider: "agy", status: "stale", choices: [saved] } }),
    },
  });
  await loadAll(app);
  render(
    <StoreProvider value={app}>
      <I18nProvider lang={lang}>
        <SettingsPage route={{ name: "settings", section }} />
      </I18nProvider>
    </StoreProvider>,
  );
}

describe("the assistant's state", () => {
  it("says when it last answered instead of 'not verified'", async () => {
    await open("assistant", { status: "unverified", last_success_at: at(26, 8, 55) });
    expect(await screen.findByText("Ha risposto oggi alle 08:55")).toBeTruthy();
    expect(screen.queryByText("Non verificato")).toBeNull();
    expect(screen.queryByText(/MyNotes non può controllarlo/)).toBeNull();
  });

  it("names the day of an older answer", async () => {
    await open("assistant", { status: "unverified", last_success_at: at(24, 18, 5) });
    expect(await screen.findByText("Ultima risposta mar 24 nov alle 18:05")).toBeTruthy();
  });

  it("stays 'not verified' with no answer on record, or with an engine that does not say", async () => {
    await open("assistant", { status: "unverified", last_success_at: null });
    expect(await screen.findByText(/MyNotes non può controllarlo/)).toBeTruthy();
    expect(screen.getByText("Non verificato")).toBeTruthy();
  });

  it("asks to sign in even if it answered earlier today", async () => {
    await open("assistant", { status: "login_required", last_success_at: at(26, 8, 55) });
    expect(await screen.findByRole("button", { name: "Accedi" })).toBeTruthy();
    expect(screen.queryByText(/Ha risposto/)).toBeNull();
  });

  it("does not count as a problem in Check setup once it has answered", async () => {
    await open("diagnostics", { status: "unverified", last_success_at: at(26, 8, 55) });
    expect(await screen.findByText("Ha risposto oggi alle 08:55")).toBeTruthy();
    expect(screen.getByText("È tutto pronto.")).toBeTruthy();
  });
});

describe("a computer that is not ready", () => {
  // `doctor` and `provider status` leave with 1 then: the answer is whole, and says what is missing.
  const notReady = (data: unknown) => () => ({ exitCode: 1, data });

  it("is read as the list of what is missing, not as a broken installation", async () => {
    const { app } = mockApp("default", {
      now: NOW,
      answers: {
        "doctor.get": notReady({ ready: false, status: "not_ready", checks: { agent: { provider: "agy", status: "login_required", message: "Accedi." }, word: { status: "ready", message: "" } } }),
        "provider.status": notReady({ provider: "agy", status: "login_required" }),
      },
    });
    await loadAll(app);
    render(
      <StoreProvider value={app}>
        <I18nProvider lang="it">
          <SettingsPage route={{ name: "settings", section: "diagnostics" }} />
        </I18nProvider>
      </StoreProvider>,
    );
    expect(await screen.findByText(italian.settings.diagnostics.problemCount(1))).toBeTruthy();
    expect(screen.queryByText(italian.settings.loadError)).toBeNull();
    expect(await app.actions.settings.checkProvider("agy")).toMatchObject({ ok: true, value: { status: "login_required" } });
  });

  it("shows a check that failed only where it was asked for", async () => {
    const broken = () => {
      throw new RpcError("doctor.get", RpcCode.CliError, "Traceback (most recent call last)");
    };
    const { app } = mockApp("default", { now: NOW, answers: { "doctor.get": broken } });
    await loadAll(app);
    const page = (section: SettingsSection) => (
      <StoreProvider value={app}>
        <I18nProvider lang="it">
          <SettingsPage route={{ name: "settings", section }} />
        </I18nProvider>
      </StoreProvider>
    );
    const { rerender } = render(page("diagnostics"));
    expect(await screen.findByText(italian.settings.loadError)).toBeTruthy();
    rerender(page("assistant"));
    await screen.findByRole("button", { name: "Aggiorna i modelli" });
    expect(screen.queryByText(italian.settings.loadError)).toBeNull();
    expect(document.body.textContent).not.toMatch(/Traceback/);
    expect(app.store.getState().ui.toasts).toEqual([]);
  });
});

describe("an assistant that is not installed", () => {
  it("has its steps in the settings, and they go once it is found", async () => {
    let status = "missing";
    const command = "curl -fsSL https://antigravity.google/cli/install.sh | bash";
    const { app } = mockApp("default", {
      now: NOW,
      answers: {
        "provider.status": () => ({ exitCode: 0, data: { provider: "claude", status, install_url: "https://code.claude.com/docs/en/setup", install_command: command } }),
      },
    });
    await loadAll(app);
    render(
      <StoreProvider value={app}>
        <I18nProvider lang="it">
          <SettingsPage route={{ name: "settings", section: "assistant" }} />
        </I18nProvider>
      </StoreProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Installa Claude Code" })).toBeTruthy();
    expect(screen.getByText(/L'app e il sito di Claude Code non bastano/)).toBeTruthy();
    expect(screen.getByText(command)).toBeTruthy();
    status = "login_required";
    window.dispatchEvent(new Event("focus"));
    expect(await screen.findByRole("button", { name: "Accedi" })).toBeTruthy();
    expect(screen.queryByText(command)).toBeNull();
  });
});

describe("an assistant for the notes alone", () => {
  it("can be signed in to from here, like the main one", async () => {
    const preferences = structuredClone(preferencesFixture) as { data: { default: object; overrides: object } };
    preferences.data.default = { provider: "codex", model: "", effort: "" };
    preferences.data.overrides = { chat: null, notes: { provider: "claude", model: "", effort: "" } };
    const { app } = mockApp("default", {
      now: NOW,
      fixtures: { "preferences.get": preferences },
      answers: {
        "provider.status": (params) => {
          const { provider } = params as { provider: string };
          return { exitCode: 0, data: { provider, status: provider === "claude" ? "login_required" : "ready" } };
        },
      },
    });
    await loadAll(app);
    const call = vi.spyOn(app.rpc, "call");
    render(
      <StoreProvider value={app}>
        <I18nProvider lang="it">
          <SettingsPage route={{ name: "settings", section: "assistant" }} />
        </I18nProvider>
      </StoreProvider>,
    );
    await userEvent.setup({ delay: null }).click(await screen.findByRole("button", { name: "Accedi" }));
    expect(call).toHaveBeenCalledWith("provider.login", { provider: "claude" });
  });
});

describe("thinking depth", () => {
  it("states the only level of a model, without a control that cannot change anything", async () => {
    await open("assistant", { status: "unverified" });
    expect(await screen.findByText("Questo modello ha solo questo livello. Per cambiarlo scegli un altro modello.")).toBeTruthy();
    expect(screen.getByText("Standard")).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("offers a choice when the model has more levels, on the saved one", async () => {
    await open("assistant", { status: "unverified" }, ["low", "medium", "high"]);
    expect((await screen.findByRole("radio", { name: "Standard" })).getAttribute("aria-checked")).toBe("true");
    expect(screen.getAllByRole("radio")).toHaveLength(3);
  });
});

describe("the list of models", () => {
  async function openList(answers: Record<string, () => unknown> = {}) {
    const { app } = mockApp("default", { now: NOW, answers });
    await loadAll(app);
    render(
      <StoreProvider value={app}>
        <I18nProvider lang="it">
          <SettingsPage route={{ name: "settings", section: "assistant" }} />
        </I18nProvider>
      </StoreProvider>,
    );
    expect(await screen.findByText(/^Elenco letto mer 25 nov alle \d\d:\d\d\.$/)).toBeTruthy();
    await userEvent.setup({ delay: null }).click(screen.getByRole("button", { name: "Aggiorna i modelli" }));
  }

  it("is not called an old one right after a refresh", async () => {
    await openList();
    expect(await screen.findByText("Elenco letto dal tuo assistente.")).toBeTruthy();
    expect(screen.queryByText(/Aggiorna per vedere/)).toBeNull();
  });

  it("says when a refresh read nothing new, and keeps the models it had", async () => {
    await openList({
      "models.refresh": () => {
        throw new RpcError("models.refresh", RpcCode.CliError, "Impossibile leggere la CLI.");
      },
    });
    expect(await screen.findByText("Impossibile leggere i modelli. Controlla l'accesso e aggiorna.")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Modello" }).options.length).toBeGreaterThan(1));
  });
});

it("another assistant comes with the model MyNotes proposes, and its own default stays a choice", async () => {
  const row = (provider: string, model: string, label: string) => ({ id: model, model, provider, label, default_effort: "", supported_efforts: model ? ["medium", "high"] : [], availability: model ? "listed" : "provider_default", selectable: true });
  const { app } = mockApp("default", {
    now: NOW,
    answers: {
      "models.catalog": (params) => {
        const { provider } = params as { provider: string };
        return {
          exitCode: 0,
          data: { provider, status: "stale", default_preset: "best", presets: [{ id: "best", model: `${provider}-middle`, default_effort: "high" }], choices: [row(provider, `${provider}-middle`, "Middle"), row(provider, "", "CLI")] },
        };
      },
    },
  });
  await loadAll(app);
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <SettingsPage route={{ name: "settings", section: "assistant" }} />
      </I18nProvider>
    </StoreProvider>,
  );
  const [provider, model] = (await screen.findAllByRole("combobox")) as [HTMLSelectElement, HTMLSelectElement];
  await userEvent.selectOptions(provider, "codex");
  await waitFor(() => expect(model.value).toBe("codex-middle"));
  expect(screen.getByRole("radio", { name: "Deep" }).getAttribute("aria-checked")).toBe("true");
  await userEvent.selectOptions(model, "");
  expect(model.value).toBe("");
});
