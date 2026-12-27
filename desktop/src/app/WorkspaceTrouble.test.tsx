import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { mockApp } from "../../tests/unit/helpers";
import type { Lang } from "../i18n";
import { RpcCode, RpcError } from "../rpc/errors";
import { startSync } from "../state/sync";
import { App } from "./App";

const SAID = "Le impostazioni di MyNotes sono rovinate. Ne ho una copia del 24/12/2026 alle 09:10: ripristinala e ritrovi corsi e preferenze.";

/** MyNotes that answers every method that needs the work folder with `code`, until `works()`. */
function broken(code: string, { lang = "it", answers = {} }: { lang?: Lang; answers?: Record<string, () => unknown> } = {}) {
  let trouble: string | null = code;
  const refuse = () => {
    if (trouble) throw new RpcError("config.get", RpcCode.CliError, SAID, { exitCode: 1, code: trouble });
    return undefined;
  };
  const works = () => {
    trouble = null;
  };
  const watched = ["config.get", "capture.dashboard", "queue.status", "library.list", "watch.subscribe", "notes.history"];
  const { app } = mockApp("default", { answers: { ...Object.fromEntries(watched.map((method) => [method, refuse])), ...answers } });
  app.actions.ui.setLang(lang);
  return { app, works };
}

async function open(app: ReturnType<typeof broken>["app"]) {
  render(<App app={app} />);
  await act(() => app.actions.config.refresh());
  return within(await screen.findByRole("alertdialog"));
}

describe("when MyNotes cannot use its settings or its work folder", () => {
  it("says so in the engine's words over the whole window, and starts no setup again", async () => {
    const { app } = broken("SETTINGS_DAMAGED");
    const dialog = await open(app);
    expect(dialog.getByRole("heading", { name: "Le impostazioni di MyNotes vanno riparate" })).toBeTruthy();
    expect(dialog.getByText(SAID)).toBeTruthy();
    expect(dialog.queryByRole("button", { name: "Chiudi" })).toBeNull();
    expect(app.store.getState().ui.route.name).toBe("today");
  });

  it("puts the settings back, says which, and reads everything again", async () => {
    const said = "Ho rimesso le impostazioni del 24/12/2026 alle 09:10.";
    const { app, works } = broken("SETTINGS_DAMAGED", {
      answers: {
        "config.restore": () => {
          works();
          return { exitCode: 0, data: { status: "RESTORED", message: said } };
        },
      },
    });
    const dialog = await open(app);
    await userEvent.setup().click(dialog.getByRole("button", { name: "Ripristina le impostazioni" }));
    expect(await screen.findByText(said)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(app.store.getState().library.load.status).toBe("ready"));
    expect(app.store.getState().config.config).not.toBeNull();
    expect(app.store.getState().workspace.round).toBe(1);
  });

  it("offers new settings when no copy was kept, and stays when that fails", async () => {
    const { app } = broken("SETTINGS_LOST", {
      lang: "en",
      answers: {
        "config.restore": () => {
          throw new RpcError("config.restore", RpcCode.CliError, "Lo spazio sul disco è finito.", { exitCode: 1 });
        },
      },
    });
    const dialog = await open(app);
    expect(dialog.getByText(/has no copy of them/)).toBeTruthy();
    await userEvent.setup().click(dialog.getByRole("button", { name: "Start with new settings" }));
    expect(await dialog.findByText("That did not work. Nothing was changed: try again.")).toBeTruthy();
    expect(app.store.getState().workspace.trouble).toMatchObject({ code: "SETTINGS_LOST" });
  });

  it.each(["SETTINGS_NEWER", "SETTINGS_UNREADABLE", "WORKSPACE_UNREACHABLE", "WORKSPACE_FROM_THE_FUTURE"])("%s: can only be tried again or reported, and says when nothing changed", async (code) => {
    const { app, works } = broken(code);
    const dialog = await open(app);
    const user = userEvent.setup();
    expect(dialog.getAllByRole("button").map((button) => button.textContent)).toEqual(["Segnala un problema o un’idea", "Riprova"]);
    await user.click(dialog.getByRole("button", { name: "Riprova" }));
    expect(await dialog.findByText("Ho riprovato: per ora non è cambiato niente.")).toBeTruthy();
    works();
    await user.click(dialog.getByRole("button", { name: "Riprova" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("can be reported from there", async () => {
    const { app } = broken("SETTINGS_UNREADABLE");
    const dialog = await open(app);
    const user = userEvent.setup();
    await user.click(dialog.getByRole("button", { name: "Segnala un problema o un’idea" }));
    const report = within(screen.getByRole("dialog", { name: "Segnala un problema o un’idea" }));
    await user.type(report.getByRole("textbox", { name: /Che cosa è successo/ }), "Non si apre");
    await waitFor(() => expect(report.getByRole<HTMLButtonElement>("button", { name: "Invia" }).disabled).toBe(false));
    await user.click(report.getByRole("button", { name: "Invia" }));
    expect(await report.findByText(/^Inviata, grazie/)).toBeTruthy();
  });

  it("makes a new work folder only after a yes that says what it means", async () => {
    const create = vi.fn(() => ({ exitCode: 0, data: null, text: "" }));
    const { app, works } = broken("WORKSPACE_GONE", { answers: { "workspace.create": create } });
    const dialog = await open(app);
    const user = userEvent.setup();
    await user.click(dialog.getByRole("button", { name: "Ricomincia con una cartella nuova…" }));
    expect(dialog.getByText(/crea una cartella di lavoro vuota/)).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "Annulla" }));
    expect(dialog.getByText(SAID)).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: "Ricomincia con una cartella nuova…" }));
    works();
    await user.click(dialog.getByRole("button", { name: "Crea la cartella nuova" }));
    expect(await screen.findByText(/La cartella nuova è pronta/)).toBeTruthy();
    expect(create).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("goes on by itself when the student comes back with the disk connected", async () => {
    const { app, works } = broken("WORKSPACE_UNREACHABLE");
    await open(app);
    works();
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });
});

describe("where the trouble is met first", () => {
  const error = { code: -32001, message: SAID, data: { exitCode: 1, code: "WORKSPACE_GONE" } };
  const settle = () => new Promise((done) => setTimeout(done, 5));

  it("a watched topic, at once or later: another topic that still answers does not hide it", async () => {
    const down = { topic: "config", hash: "x", data: null, error };
    let gone = true;
    const { app } = mockApp("default", {
      answers: {
        "watch.subscribe": () => ({ topics: ["config"], snapshots: { config: down } }),
        "config.get": () => {
          if (gone) throw new RpcError("config.get", error.code, error.message, error.data);
          return undefined;
        },
      },
    });
    const stop = startSync(app, { onBackendStatus: () => () => undefined });
    await settle();
    expect(app.store.getState().workspace.trouble).toEqual({ code: "WORKSPACE_GONE", message: SAID });
    gone = false;
    expect(await app.actions.workspace.check()).toBe(true);
    expect(app.store.getState().workspace.trouble).toBeNull();
    stop();
  });

  it("a job that ends because of it; any other error is not one", () => {
    const { app } = mockApp("default");
    app.actions.workspace.report({ code: -32001, message: "Non trovo il corso", data: { exitCode: 1, code: "COURSE_NOT_FOUND" } });
    app.actions.workspace.report(null);
    expect(app.store.getState().workspace.trouble).toBeNull();
    app.actions.workspace.report(error);
    expect(app.store.getState().workspace.trouble?.code).toBe("WORKSPACE_GONE");
  });
});
