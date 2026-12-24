/** Small things a student meets: a question that waits for its answer, names read aloud, what comes back by itself. */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { libraryWith, loadAll, mockApp, type MockAppOptions } from "../../tests/unit/helpers";
import { I18nProvider } from "../i18n";
import { StoreProvider } from "../state";
import { Conversation } from "./assistant/Conversation";
import { createAssistantStore } from "./assistant/store";
import type { Turn } from "./assistant/model";
import { ActivityPage } from "./activity";
import { CoursePage } from "./courses";
import { LibraryDetail } from "./library/LibraryDetail";
import type { LibraryItem } from "./library/model";
import { CommandPalette } from "./palette/CommandPalette";

const NOW = "2026-11-26T09:42:00Z";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open(ui: React.ReactNode, scenario: string, options: MockAppOptions = {}) {
  const { app } = mockApp(scenario, { now: new Date(NOW), ...options });
  await loadAll(app);
  const view = render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">{ui}</I18nProvider>
    </StoreProvider>,
  );
  const again = (next: React.ReactNode) =>
    view.rerender(
      <StoreProvider value={app}>
        <I18nProvider lang="en">{next}</I18nProvider>
      </StoreProvider>,
    );
  return { app, again, user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }) };
}

it("keeps the question open while the Word goes back, so what came of it is always said", async () => {
  let refuse = () => {};
  const slow = new Promise<never>((_resolve, reject) => {
    refuse = () => reject(new Error("no"));
  });
  const { user } = await open(<CoursePage route={{ name: "course", code: "STAT", tab: "notes" }} />, "course", { answers: { "notes.undo": () => slow } });
  await user.click(screen.getByRole("button", { name: "Undo last update" }));
  const dialog = screen.getByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Undo update" }));
  expect(within(dialog).queryByRole("button", { name: "Close" })).toBeNull();
  expect(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Leave it as it is" }).disabled).toBe(true);
  refuse();
  expect((await within(dialog).findByRole("alert")).textContent).toMatch(/couldn't be undone/);
});

it("names a lesson without a number by its title, never as lesson 0", async () => {
  const fixtures = libraryWith("course", ({ lesson }) => Object.assign(lesson("STAT", 1), { number: null, title: "Guest lecture" }));
  await open(<CoursePage route={{ name: "course", code: "STAT", tab: "lessons" }} />, "course", { fixtures });
  expect(screen.queryByRole("checkbox", { name: "Select lesson 0" })).toBeNull();
  expect(screen.getByRole("checkbox", { name: "Select Guest lecture" })).toBeTruthy();
});

it("adds a recording to the course on screen even when the courses arrived after it", async () => {
  const item = { id: "i1", lessonId: null, lectureId: null, title: "Recording", courseCode: null, courseName: null, lessonNumber: null, unassigned: true, hidden: false, onlyNotes: false, recordings: [{ id: "r1", title: "Recording", path: "/srv/r1.m4a" }], transcripts: [], transcription: "NOT_STARTED", notes: null, upcoming: null, date: null, duration: null } as unknown as LibraryItem;
  const { again } = await open(<LibraryDetail item={item} courses={[]} />, "default");
  again(<LibraryDetail item={item} courses={[{ code: "STAT", name: "Statistics" }]} />);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add to course" }).disabled).toBe(false);
});

describe("the assistant's conversation", () => {
  it("comes back the next time the panel opens when it could not be read at first", async () => {
    let down = true;
    const { rpc } = mockApp("assistant-finished", {
      answers: {
        "assistant.list": () => {
          if (down) throw new Error("starting");
          return undefined; // The mock's own.
        },
      },
    });
    const store = createAssistantStore(rpc);
    await store.restore();
    expect(store.getState().status).not.toBe("ready");
    down = false;
    await store.restore();
    expect(store.getState().status).toBe("ready");
  });

  it("follows the reply, but leaves alone a student who scrolled up to read", () => {
    let see = (_inView: boolean) => {};
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
          see = (isIntersecting) => callback([{ isIntersecting }]);
        }
        observe() {}
        disconnect() {}
      },
    );
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const turn = (text: string): Turn => ({ id: "t1", message: "Hello", text, tools: [], state: "running", error: null });
    const show = (text: string) => (
      <I18nProvider lang="en">
        <Conversation turns={[turn(text)]} provider={{ name: "Codex", company: "OpenAI" }} onFix={() => {}} />
      </I18nProvider>
    );
    const view = render(show("One"));
    act(() => see(true));
    view.rerender(show("One two"));
    const followed = scroll.mock.calls.length;
    expect(followed).toBeGreaterThan(1);
    act(() => see(false));
    view.rerender(show("One two three"));
    expect(scroll).toHaveBeenCalledTimes(followed);
    cleanup();
  });
});

it("brings the command chosen with the arrows into view", async () => {
  const { user } = await open(<CommandPalette />, "default");
  const seen: string[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    seen.push(this.id);
  };
  await user.keyboard("{Control>}k{/Control}{Meta>}k{/Meta}");
  if (!screen.queryByRole("combobox")) await user.keyboard("{Control>}k{/Control}");
  await user.type(screen.getByRole("combobox"), "{End}");
  expect(seen.at(-1)).toBe(screen.getAllByRole("option").at(-1)?.id);
});

it("keeps each Activity button waiting for its own answer", async () => {
  const never = () => new Promise<never>(() => {});
  const { user } = await open(<ActivityPage />, "workspace", { answers: { "queue.enqueue": never, "queue.pause": () => ({ exitCode: 0, data: {} }), "queue.resume": () => ({ exitCode: 0, data: {} }) } });
  const all = screen.getByRole<HTMLButtonElement>("button", { name: /Transcribe all/ });
  expect(all.disabled).toBe(false);
  await user.click(all);
  expect(all.disabled).toBe(true);
  await user.click(screen.getByRole("button", { name: /^(Pause|Resume)/ }));
  await act(async () => {});
  expect(all.disabled).toBe(true);
});
