import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Config } from "../../rpc";
import { createRpcClient } from "../../rpc/client";
import { createMockTransport } from "../../rpc/transports/mock";
import { I18nProvider } from "../../i18n";
import { createAppStore, initialAppState, StoreProvider, type AppStore } from "../../state";
import { AssistantPanel, openAssistantWith } from ".";
import { en } from "../../i18n/en";

function renderPanel(options: { scenario?: string; simulate?: boolean; latencyMs?: number; lang?: "en" | "it" } = {}) {
  const rpc = createRpcClient(
    createMockTransport({ scenario: options.scenario ?? "default", simulate: options.simulate ?? true, latencyMs: options.latencyMs ?? 5, now: () => new Date("2026-11-26T09:42:00Z") }),
  );
  const app: AppStore = createAppStore(rpc, initialAppState({ assistantOpen: true }));
  render(
    <StoreProvider value={app}>
      <I18nProvider lang={options.lang ?? "en"}>
        <AssistantPanel />
      </I18nProvider>
    </StoreProvider>,
  );
  return { app, rpc };
}

beforeEach(() => localStorage.clear());

describe("AssistantPanel", () => {
  it("shows suggestions when there is no conversation, and a suggestion fills the composer", async () => {
    const user = userEvent.setup();
    renderPanel({ simulate: false });
    const suggestion = await screen.findByRole("button", { name: "What is left for me to do?" });
    expect(screen.getByText("Messages go to Claude Code (Anthropic).")).toBeTruthy();
    await user.click(suggestion);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe("What is left for me to do?");
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
  });

  it("suggests what makes sense on the page, and to an agent that only answers nothing that changes something", async () => {
    const { app, rpc } = renderPanel({ simulate: false });
    const offered = () => screen.getAllByRole("listitem").map((item) => item.textContent);
    await screen.findByRole("button", { name: "What is left for me to do?" });
    expect(offered()).toContain("How do I connect my calendar?");
    act(() => app.actions.ui.navigate({ name: "lesson", id: "STAT-L06" }));
    expect(offered()).toEqual(["Quiz me on this lesson", "Explain this lesson in five lines", "What do I need from the earlier lessons to follow it?", "Make the notes of this lesson more concise", "Undo the last update"]);
    const { data } = await rpc.call("config.get");
    act(() => app.actions.config.apply({ ...data, providers: { default: "agy" } }));
    await waitFor(() => expect(offered()).toEqual(["Quiz me on this lesson", "Explain this lesson in five lines", "What do I need from the earlier lessons to follow it?"]));
  });

  it("tells the agent the course and number of a lesson opened by its registry id", async () => {
    const { app, rpc } = renderPanel({ simulate: false });
    await act(() => app.actions.library.refresh());
    const lesson = app.store.getState().library.library?.lessons?.find((row) => row.course === "STAT" && row.number === 6);
    act(() => app.actions.ui.navigate({ name: "lesson", id: lesson?.id ?? "" }));
    // By name: the code is the engine's.
    await act(() => app.actions.config.refresh());
    expect(await screen.findByText("Context: Statistics · Lesson 6")).toBeTruthy();
    act(() => app.actions.ui.navigate({ name: "course", code: "STAT", tab: "lessons" }));
    expect(screen.getByText("Context: Statistics")).toBeTruthy();
    act(() => app.actions.ui.navigate({ name: "lesson", id: lesson?.id ?? "" }));
    const call = vi.spyOn(rpc, "call");
    await userEvent.setup().type(await screen.findByRole("textbox", { name: "Message" }), "Hello{Enter}");
    await waitFor(() => expect(call.mock.calls.find(([method]) => method === "assistant.start")?.[1]).toMatchObject({ context: { course: "STAT", lesson: 6, lectureId: "STAT-L06" } }));
  });

  describe("an agent that can run more than MyNotes commands, or none", () => {
    const configured = async (providers: Config["providers"], lang: "en" | "it" = "en") => {
      const { app, rpc } = renderPanel({ simulate: true, lang });
      const { data } = await rpc.call("config.get");
      act(() => app.actions.config.apply({ ...data, providers }));
      return { app, rpc, input: await screen.findByRole("textbox", { name: lang === "en" ? "Message" : "Messaggio" }) };
    };

    it.each([
      ["codex", "en", /^Codex works in your MyNotes folder\. It can also run other commands there, .* without asking you first\.$/],
      ["codex", "it", /^Codex lavora nella tua cartella di MyNotes\. Può eseguire anche altri comandi, .* senza chiederti conferma\.$/],
      ["agy", "en", /^Here Antigravity can only read and answer: it runs no commands and changes nothing\.$/],
      ["agy", "it", /^Qui Antigravity può solo leggere e rispondere: non esegue comandi e non modifica nulla\.$/],
    ] as const)("says so before the first message (%s, %s)", async (provider, lang, text) => {
      const { input } = await configured({ default: provider }, lang);
      const notice = screen.getByText(text);
      expect(document.getElementById(input.getAttribute("aria-describedby") ?? "")?.contains(notice)).toBe(true);
    });

    it("says it once: after \"Got it\" it is one click away, for that agent only", async () => {
      const user = userEvent.setup();
      const { app, rpc, input } = await configured({ default: "codex" }, "it");
      const box = () => screen.queryByRole("status", { name: "" })?.textContent?.startsWith("Codex lavora") ?? false;
      expect(box()).toBe(true);
      expect(screen.queryByRole("button", { name: "Cosa può fare" })).toBeNull();
      await user.click(screen.getByRole("button", { name: "Ho capito" }));
      expect(box()).toBe(false);
      expect(document.activeElement).toBe(input);
      expect(input.getAttribute("aria-describedby")).toBeNull();
      const words = screen.getByText(/^Codex lavora nella tua cartella di MyNotes\./);
      expect(words.hidden).toBe(true);
      await user.click(screen.getByRole("button", { name: "Cosa può fare" }));
      expect(words.hidden).toBe(false);
      const { data } = await rpc.call("config.get");
      act(() => app.actions.config.apply({ ...data, providers: { default: "agy" } }));
      expect(screen.getByRole("button", { name: "Ho capito" })).toBeTruthy();
    });

    it("remembers it the next time, in both languages, until the words change", async () => {
      const user = userEvent.setup();
      await configured({ default: "codex" }, "it");
      await user.click(screen.getByRole("button", { name: "Ho capito" }));
      cleanup();
      await configured({ default: "codex" }, "en");
      expect(screen.queryByRole("button", { name: "Got it" })).toBeNull();
      expect(screen.getByRole("button", { name: "What it can do" })).toBeTruthy();
      cleanup();
      for (const key of Object.keys(localStorage)) localStorage.setItem(key, `${localStorage.getItem(key)} (words of before)`);
      await configured({ default: "codex" }, "en");
      expect(screen.getByRole("button", { name: "Got it" })).toBeTruthy();
    });

    it("keeps a faint line under the composer for Codex, also after \"Got it\"", async () => {
      const user = userEvent.setup();
      await configured({ default: "codex" }, "it");
      await user.click(screen.getByRole("button", { name: "Ho capito" }));
      expect(screen.getByText("Codex può leggere i tuoi file ed eliminare quelli di MyNotes senza chiedere.")).toBeTruthy();
      cleanup();
      await configured({ default: "claude" });
      expect(screen.queryByText(/without asking\.$/)).toBeNull();
    });

    it("says nothing about Claude Code, which only runs MyNotes commands", async () => {
      const { input } = await configured({ default: "claude" });
      expect(screen.queryByText(/other commands/)).toBeNull();
      expect(input.getAttribute("aria-describedby")).toBeNull();
    });

    it("speaks of the agent chosen for the assistant, not of the default one", async () => {
      await configured({ default: "claude", roles: { chat: { provider: "codex", model: "", effort: "" }, notes: null } });
      expect(screen.getByText("Messages go to Codex (OpenAI).")).toBeTruthy();
      expect(screen.getByText(/^Codex works in your MyNotes folder/)).toBeTruthy();
    });

    it("follows the conversation's own agent once Settings change", async () => {
      const { app, rpc, input } = await configured({ default: "claude" });
      const user = userEvent.setup();
      await user.type(input, "Hello{Enter}");
      await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeTruthy(), { timeout: 3000 });
      const { data } = await rpc.call("config.get");
      act(() => app.actions.config.apply({ ...data, providers: { default: "codex" } }));
      expect(screen.getByText("Messages go to Claude Code (Anthropic).")).toBeTruthy();
      expect(screen.queryByText(/other commands/)).toBeNull();
      await user.click(screen.getByRole("button", { name: "New conversation" }));
      expect(screen.getByText(/^Codex works in your MyNotes folder/)).toBeTruthy();
    });
  });

  it("streams a reply with a tool row that expands to its command", async () => {
    const user = userEvent.setup();
    renderPanel();
    const input = await screen.findByRole("textbox", { name: "Message" });
    await user.type(input, "Prepare notes for lesson 3{Enter}");
    expect(await screen.findByRole("button", { name: "Stop" })).toBeTruthy();
    const log = screen.getByRole("log", { name: "Conversation" });
    const row = await within(log).findByRole("button", { name: /Prepared notes for STAT lesson 3 · 2 min/ }, { timeout: 3000 });
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeTruthy(), { timeout: 3000 });
    expect(within(log).getByText("STAT lesson 3")).toBeTruthy(); // **strong** span
    expect(within(log).getByText("mynotes notes STAT --lessons 3").closest("pre")).toBeTruthy(); // fenced code
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await user.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(within(log).getByText("mynotes notes STAT --lessons 3 --json")).toBeTruthy();
    expect(log.querySelector("script, img, iframe")).toBeNull();
  });

  it("stops a running reply and keeps what was written", async () => {
    const user = userEvent.setup();
    renderPanel({ latencyMs: 100 }); // Slow enough to press Stop before the reply ends, on a busy machine too.
    await user.type(await screen.findByRole("textbox", { name: "Message" }), "Long task{Enter}");
    await screen.findByText(/I checked the sources for/, undefined, { timeout: 3000 });
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(await screen.findByText(en.assistant.stopped)).toBeTruthy();
    expect(screen.getByText(/I checked the sources for/)).toBeTruthy();
  });

  it("says so when the reply could not be stopped", async () => {
    const user = userEvent.setup();
    const { app, rpc } = renderPanel({ latencyMs: 100 });
    await user.type(await screen.findByRole("textbox", { name: "Message" }), "Long task{Enter}");
    await screen.findByText(/I checked the sources for/, undefined, { timeout: 3000 });
    const real = rpc.call.bind(rpc);
    vi.spyOn(rpc, "call").mockImplementation(((method, ...rest) => (method === "assistant.cancel" ? Promise.reject(new Error("closed")) : real(method, ...rest))));
    await user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(app.store.getState().ui.toasts.at(-1)?.message).toBe(en.assistant.stopFailed));
  });

  it("restores the last conversation with its error as one problem and one fix", async () => {
    renderPanel({ scenario: "assistant-error", simulate: false });
    expect(await screen.findByText("You're signed out of Claude Code.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByText(/Please run \/login/)).toBeNull(); // backend text stays out of the UI
  });

  it("shows the files of a reply by name, opens them, and says in words what was run", async () => {
    const user = userEvent.setup();
    const { app } = renderPanel({ scenario: "assistant-codex-it", simulate: false, lang: "it" });
    const log = await screen.findByRole("log", { name: "Conversazione" });
    const slides = within(log).getByRole("button", { name: "Slide L11 Campionamento" });
    expect(slides.title).toBe("/srv/student/Library/CloudStorage/OneDrive-UniversitàDegliStudiDiProvincia/2Msc/Statistica applicata/Slide/L11 Campionamento_Online.pptx");
    expect(log.textContent).not.toMatch(/\]\(|%20|\/bin\/zsh/);
    await user.click(slides);
    await waitFor(() => expect(app.store.getState().ui.toasts.at(-1)?.message).toBe("Apertura di L11 Campionamento_Online.pptx…"));
    expect(within(log).getByRole("button", { name: "La pagina del corso" }).title).toBe("https://example.org/statistica/lezione-11");
    expect(within(log).getByText("(example.org)")).toBeTruthy();
    expect(log.querySelector("a, img, script, iframe")).toBeNull();

    const row = within(log).getByRole("button", { name: "Ho cercato nei materiali del corso" });
    await user.click(row);
    expect(within(log).getByText(/^\/bin\/zsh -lc "mynotes inventory /)).toBeTruthy();
    expect(within(log).getByRole("button", { name: /^Eseguo un comando\s*Non riuscito$/ })).toBeTruthy();
  });

  it("restores a reply that is still streaming in Italian", async () => {
    renderPanel({ scenario: "assistant-streaming-it", simulate: false, lang: "it" });
    expect(await screen.findByText("Al lavoro…")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ferma" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Preparo gli appunti per STAT, lezione 3/ })).toBeTruthy();
  });

  it("opens with a prefilled message from the Generate flow's conflict outcome", async () => {
    const rpc = createRpcClient(createMockTransport({ simulate: false, latencyMs: 0 }));
    const app = createAppStore(rpc, initialAppState());
    act(() => openAssistantWith(app.actions, en.assistant.handoff.personalContentConflict("Statistics (STAT)", "Lesson 3")));
    expect(app.store.getState().ui.assistantOpen).toBe(true);
    render(
      <StoreProvider value={app}>
        <I18nProvider lang="en">
          <AssistantPanel />
        </I18nProvider>
      </StoreProvider>,
    );
    const input = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    expect(input.value).toMatch(/^My edits in the Statistics \(STAT\) course Word overlap the new notes for Lesson 3/);
    expect(document.activeElement).toBe(input);
  });
});
