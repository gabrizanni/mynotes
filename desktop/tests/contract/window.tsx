/**
 * The whole app over the real engine: what a student clicks and types reaches `mynotes serve`, and
 * what the engine answers is what they read. Only the Mac is stood in for: its file dialogs, and
 * the installer, which says that MyNotes is there.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import { App } from "../../src/app/App";
import { createRpcClient, type RpcClient } from "../../src/rpc/client";
import { createAppStore, initialAppState, startSync, type AppStore } from "../../src/state";
import type { Route } from "../../src/state/routes";
import { startServer, type Fixture } from "./engine";
import type { StdioTransport } from "./stdioTransport";

/** What the next native dialog answers. */
export const dialog = vi.fn<(options: Record<string, unknown>) => Promise<string | string[] | null>>();
/** What the app asked the shell to do (`open_path`, …). */
export const shell = vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>();

export interface Sent {
  method: string;
  params: Record<string, unknown> | undefined;
  answer?: unknown;
  error?: unknown;
}

export interface Window {
  app: AppStore;
  rpc: RpcClient;
  transport: StdioTransport;
  sent: Sent[];
  user: ReturnType<typeof userEvent.setup>;
  /** What is on the page, a line for each piece of text. */
  text: () => string;
  press: (name: string | RegExp) => Promise<void>;
  heading: (name: string | RegExp) => Promise<HTMLElement>;
  toasts: () => string[];
  close: () => Promise<number | null>;
}

export async function openWindow(fixture: Fixture, { route, before }: { route?: Route; before?: (method: string, params: unknown) => unknown } = {}): Promise<Window> {
  const transport = startServer(fixture);
  const sent: Sent[] = [];
  const rpc = createRpcClient({
    ...transport,
    request: async (method, params) => {
      if (method === "setup.status") return { state: "complete" };
      const call: Sent = { method, params: params as Sent["params"] };
      sent.push(call);
      try {
        await before?.(method, params);
        call.answer = await transport.request(method, params);
        return call.answer;
      } catch (error) {
        call.error = error;
        throw error;
      }
    },
  });
  await rpc.call("system.hello", { protocol: 1 });
  const app = createAppStore(rpc, initialAppState({ lang: "it", ...(route ? { route } : {}) }));
  const stopSync = startSync(app, { onBackendStatus: () => () => undefined });
  await waitFor(() => {
    if (app.store.getState().config.load.status !== "ready" && !app.store.getState().workspace.trouble) throw new Error("no config yet");
  }, { timeout: 20_000 });
  const user = userEvent.setup();
  render(<App app={app} />);
  return {
    app,
    rpc,
    transport,
    sent,
    user,
    text: () => {
      const lines: string[] = [];
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) if (walk.currentNode.textContent?.trim()) lines.push(walk.currentNode.textContent.trim());
      return lines.join("\n");
    },
    press: async (name) => {
      const button = await screen.findByRole<HTMLButtonElement>("button", { name }, { timeout: 15_000 });
      await waitFor(() => {
        if (button.disabled || button.getAttribute("aria-busy") === "true") throw new Error(`"${String(name)}" cannot be pressed`);
      }, { timeout: 15_000 });
      await user.click(button);
    },
    heading: (name) => screen.findByRole("heading", { level: 1, name }, { timeout: 15_000 }),
    toasts: () => app.store.getState().ui.toasts.map((toast) => toast.message),
    close: async () => {
      stopSync();
      cleanup();
      await act(() => Promise.resolve());
      return transport.shutdown();
    },
  };
}
