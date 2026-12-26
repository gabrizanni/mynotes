import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n";
import { RpcError } from "../rpc/errors";
import type { SetupStatus } from "../rpc/schema";
import { EngineUpdate } from "./EngineUpdate";

const old: SetupStatus = { state: "idle", reason: "ENGINE_OUTDATED", installed: "0.4.1", needed: "0.5.0", error: "MyNotes 0.4.1 is installed; this app needs 0.5.0" };

function show(start: () => Promise<SetupStatus>, loaded: SetupStatus = old, missing = false) {
  let tell: (status: SetupStatus) => void = () => undefined;
  const load = () => Promise.resolve(loaded);
  const listen = (listener: (status: SetupStatus) => void) => {
    tell = listener;
    return () => undefined;
  };
  render(
    <I18nProvider lang="it">
      <EngineUpdate missing={missing} load={load} start={start} listen={listen} />
    </I18nProvider>,
  );
  return { progress: (status: SetupStatus) => act(() => tell(status)) };
}

describe("the app over an older MyNotes", () => {
  it("names both versions, says what stays, and updates with one button", async () => {
    const start = vi.fn(() => Promise.resolve<SetupStatus>({ state: "running", stage: "starting" }));
    const { progress } = show(start);
    expect(await screen.findByText(/c'è MyNotes 0\.4\.1.*bisogno di MyNotes 0\.5\.0/)).toBeTruthy();
    expect(screen.getByText(/Word restano dove sono/)).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: "Aggiorna ora" }));
    expect(start).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button")).toBeNull(); // Nothing to press twice.
    progress({ state: "running", stage: "components", bytesDone: 150_000_000, bytesTotal: 300_000_000 });
    expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe("150 / 300 MB");
  });

  it("says why it stopped in the student's words, never the script's text", async () => {
    const user = userEvent.setup();
    const { progress } = show(() => Promise.resolve<SetupStatus>({ state: "running" }));
    await user.click(await screen.findByRole("button", { name: "Aggiorna ora" }));
    progress({ state: "failed", reason: "RECORDING", error: "Capture is busy. Retry after the recording/export completes." });
    expect(screen.getByText(/Una lezione è in registrazione/)).toBeTruthy();
    expect(screen.queryByText(/Capture is busy/)).toBeNull();
    progress({ state: "failed", reason: "OTHER", error: "[Errno 5] Input/output error" });
    expect(screen.queryByText(/Errno/)).toBeNull();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeTruthy();
  });

  it("says when this copy of the app cannot update it", async () => {
    show(() => Promise.reject(new RpcError("setup.run", -32602, "no payload", { reason: "PAYLOAD_MISSING" })));
    await userEvent.setup().click(await screen.findByRole("button", { name: "Aggiorna ora" }));
    expect(await screen.findByText(/non contiene i componenti di MyNotes/)).toBeTruthy();
  });

  it("puts back an engine that is gone, in words that fit", async () => {
    const start = vi.fn(() => Promise.resolve<SetupStatus>({ state: "running", stage: "starting" }));
    show(start, { state: "idle", reason: "RUNTIME_MISSING", error: "MyNotes is not installed yet" }, true);
    expect(await screen.findByRole("heading", { name: "Reinstalla MyNotes" })).toBeTruthy();
    expect(screen.getByText(/senza rifare le domande iniziali/)).toBeTruthy();
    expect(screen.queryByText(/not installed/)).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Reinstalla" }));
    expect(start).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Installazione in corso/)).toBeTruthy();
  });

  it("goes on showing an update that was already running", async () => {
    show(() => Promise.reject(new Error("not called")), { state: "running", stage: "installation" });
    expect(await screen.findByText(/Aggiornamento in corso/)).toBeTruthy();
  });
});
