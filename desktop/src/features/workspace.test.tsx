/** Page-level tests for the workspace screens (Calendar, Library, Activity, Settings, palette). */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import realLibrary from "../../tests/fixtures/rpc-real/library.list.json";
import queueStatus from "../../tests/fixtures/rpc/queue.status@workspace.json";
import { libraryWith, loadAll, mockApp, type MockAppOptions } from "../../tests/unit/helpers";
import { I18nProvider } from "../i18n";
import { RpcCode, RpcError, type LibraryLesson } from "../rpc";
import { methods } from "../rpc/schema";
import { StoreProvider, type AppStore } from "../state";
import type { SettingsSection } from "../state/routes";
import { ActivityPage } from "./activity";
import { CalendarPage } from "./calendar";
import { LibraryPage } from "./library";
import { CommandPalette } from "./palette";
import { SettingsPage } from "./settings";

const NOW = "2026-11-26T09:42:00Z";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
});

async function setup(scenario: string, ui: (app: AppStore) => React.ReactNode, lang: "en" | "it" = "en", fixtures?: MockAppOptions["fixtures"], answers?: MockAppOptions["answers"]) {
  const { app } = mockApp(scenario, { now: new Date(NOW), fixtures, answers });
  await loadAll(app);
  render(
    <StoreProvider value={app}>
      <I18nProvider lang={lang}>{ui(app)}</I18nProvider>
    </StoreProvider>,
  );
  return { app, user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }) };
}

function primaryButtons(): HTMLElement[] {
  return screen.queryAllByRole("button").filter((button) => button.className.includes("primary"));
}

describe("Calendar", () => {
  it("shows the week with clash labels and opens a lesson's details", async () => {
    const { user } = await setup("workspace", () => <CalendarPage route={{ name: "calendar", view: "week", date: null }} zone="Europe/Rome" />);
    expect(screen.getByRole("heading", { level: 1, name: "Calendar" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toMatch(/23\s?–\s?29.*2026/);
    const clash = screen.getByRole("button", { name: /^Diritto commerciale, Lesson 3, .*Time clash/ });
    await user.click(clash);
    const popover = screen.getByRole("dialog", { name: "Diritto commerciale, details" });
    expect(within(popover).getByText(/Overlaps Corporate Finance, 09:30–11:00\./)).toBeTruthy();
    expect(primaryButtons()).toHaveLength(0);
  });

  it("restores a lesson edited here", async () => {
    const { app, user } = await setup("workspace", () => <CalendarPage route={{ name: "calendar", view: "week", date: null }} zone="Europe/Rome" />);
    const reset = vi.spyOn(app.actions.capture, "resetLesson");
    await user.click(screen.getByRole("button", { name: /^Corporate Finance, Lesson 4, .*Edited here/ }));
    await user.click(screen.getByRole("button", { name: "Restore from calendar" }));
    expect(reset).toHaveBeenCalledWith("uni-timetable:CORPFIN-L04");
  });

  /** CORPFIN 5 was added here, on the calendar and in the library. */
  const guest = (change: Partial<LibraryLesson> = {}) =>
    libraryWith("workspace", ({ lessons }) => lessons.push({ id: "lesson-guest", course: "CORPFIN", number: 5, title: "Guest lecture", date: "2026-11-27T08:30:00Z", recording_ids: [], transcript_ids: [], event_ids: ["special:corpfin-guest"], not_recorded: false, hidden: false, revision_required: false, ...change }));
  const week = () => <CalendarPage route={{ name: "calendar", view: "week", date: null }} zone="Europe/Rome" />;

  it("deletes a lesson added here, after a yes, and can bring it back", async () => {
    const { app, user } = await setup("workspace", week, "en", guest());
    const lesson = () => screen.queryByRole("button", { name: /^Corporate Finance, Lesson 5, / });
    await user.click(lesson() as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Delete lesson" }));
    const question = screen.getByRole("alertdialog", { name: "Delete this lesson?" });
    expect(lesson()).not.toBeNull();
    await user.click(within(question).getByRole("button", { name: "Delete lesson" }));
    await waitFor(() => expect(lesson()).toBeNull());
    await waitFor(() => expect(app.store.getState().ui.toasts.map((toast) => toast.message)).toEqual(["Lesson deleted. You can restore it from Library, under Hidden."]));
    act(() => app.store.getState().ui.toasts[0]?.action?.run());
    await waitFor(() => expect(lesson()).not.toBeNull());
  });

  it("only hides one that has files or notes, and offers neither for a calendar's own lessons", async () => {
    const { user } = await setup("workspace", week, "en", guest({ in_course_word: true, course_word: "/srv/CORPFIN.docx" }));
    await user.click(screen.getByRole("button", { name: /^Corporate Finance, Lesson 5, / }));
    await user.click(screen.getByRole("button", { name: "Remove lesson" }));
    expect(within(screen.getByRole("alertdialog", { name: "Remove this lesson?" })).getByText(/stay on this computer/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: /^Corporate Finance, Lesson 4, / }));
    expect(screen.queryByRole("button", { name: /^(Delete|Remove) lesson$/ })).toBeNull();
  });

  it("says where a number that is refused went: the lesson that had it was removed", async () => {
    const refuse = () => {
      throw new RpcError("capture.addLesson", RpcCode.CliError, "This course and lesson number already exist");
    };
    const { user } = await setup("workspace", week, "it", guest({ hidden: true }), { "capture.addLesson": refuse });
    await user.click(screen.getByRole("button", { name: "Aggiungi" }));
    await user.click(screen.getByRole("menuitem", { name: /^Programma una lezione/ }));
    const dialog = screen.getByRole("dialog", { name: "Programma una lezione" });
    await user.selectOptions(within(dialog).getByRole("combobox", { name: "Corso" }), "CORPFIN");
    await user.type(within(dialog).getByRole("textbox", { name: /^Numero della lezione/ }), "5");
    await user.click(within(dialog).getByRole("button", { name: "Programma la lezione" }));
    expect(await within(dialog).findByText(/^La Lezione 5 di questo corso è tra quelle rimosse/)).toBeTruthy();
  });

  it("lays out 42 days in the month and speaks Italian", async () => {
    await setup("workspace", () => <CalendarPage route={{ name: "calendar", view: "month", date: "2026-11-26" }} zone="Europe/Rome" />, "it");
    expect(screen.getAllByRole("button", { name: /^Mostra la settimana di / })).toHaveLength(42);
    expect(screen.getByRole("heading", { level: 2, name: "Novembre 2026" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/CONFLICT|NEEDS_REVIEW|UNKNOWN_COURSE/);
  });
});

describe("a lesson without its course", () => {
  it("leads to the pages where its course is added", async () => {
    const { app, user } = await setup("workspace", () => <CalendarPage route={{ name: "calendar", view: "week", date: null }} zone="Europe/Rome" />);
    await user.click(screen.getByRole("button", { name: /^Research methods seminar/ }));
    const popover = screen.getByRole("dialog", { name: /^Research methods seminar/ });
    await user.click(within(popover).getByRole("button", { name: "Add course" }));
    expect(app.store.getState().ui.route).toEqual({ name: "new-course", step: "course" });
  });
});

describe("Library", () => {
  // Recorded from `mynotes serve` by the contract tests: `date` is a timestamp with microseconds.
  it.each(["en", "it"] as const)("shows what the engine really lists (%s)", async (lang) => {
    const { app } = await setup("workspace", () => <LibraryPage route={{ name: "library", course: null, q: "", unassigned: false }} />, lang);
    const library = methods["library.list"].result.parse(realLibrary).data;
    expect(library.lessons?.map((lesson) => lesson.date)).toContain("2026-11-26T10:55:22.104000+00:00");
    act(() => app.actions.library.apply(library));
    expect(screen.getAllByRole("button", { name: /DEMO-L0[12].*26/ })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: /SYNTHETICSYS|Synthetic/ }).length).toBeGreaterThan(0);
  });

  it("filters to Needs a course and shows the details with Choose a course", async () => {
    const { user } = await setup("workspace", () => <LibraryPage route={{ name: "library", course: null, q: "", unassigned: false }} />);
    expect(primaryButtons().map((button) => button.textContent)).toEqual(["Import audio or text"]);
    await user.click(screen.getByRole("button", { name: /Needs a course/, pressed: false }));
    const rows = screen.getAllByRole("listitem").filter((item) => item.closest("ul")?.getAttribute("role") === "list");
    expect(rows.some((row) => row.textContent?.includes("Recording 19 Nov 14:02"))).toBe(true);
    expect(screen.getByRole("heading", { level: 2, name: "Recording 19 Nov 14:02" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add to course" })).toBeTruthy();
  });

  it("restores a removed lesson from Hidden, and opens that one rather than its namesake", async () => {
    const { app, user } = await setup("workspace", () => <LibraryPage route={{ name: "library", course: null, q: "", unassigned: false }} />);
    const find = () => app.store.getState().library.library?.lessons?.find((lesson) => lesson.title === "Microphone test");
    const id = find()?.id ?? "";
    await user.click(screen.getByRole("button", { name: /^Hidden/ }));
    expect(screen.getByRole("heading", { level: 2, name: "Microphone test" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open lesson" }).getAttribute("href")).toBe(`#/lessons/${id}`);
    await user.click(screen.getByRole("button", { name: "Restore lesson" }));
    await waitFor(() => expect(find()?.hidden).toBe(false));
    expect(screen.queryByRole("heading", { level: 2, name: "Microphone test" })).toBeNull();
  });

  it("shows a lesson still to come as scheduled, below the ones to open", async () => {
    const { app } = await setup("workspace", () => <LibraryPage route={{ name: "library", course: null, q: "", unassigned: false }} />);
    const library = app.store.getState().library.library;
    const [first] = library?.lessons ?? [];
    if (!library || !first) throw new Error("no lessons");
    const coming = { ...first, id: "lesson-coming", number: 40, date: "2026-12-10T08:00:00Z", recording_ids: [], transcript_ids: [], event_ids: [] };
    act(() => app.actions.library.apply({ ...library, lessons: [coming, ...(library.lessons ?? [])] }));
    const rows = screen.getAllByRole("button", { name: /Lesson \d+/ });
    expect(rows.at(-1)?.textContent).toMatch(/Lesson 40.*No audio.*Scheduled/);
    expect(screen.queryByRole("heading", { level: 2, name: /Lesson 40/ })).toBeNull();
  });

  it("searches without accents and offers to clear filters", async () => {
    const { user } = await setup("workspace", () => <LibraryPage route={{ name: "library", course: null, q: "", unassigned: false }} />);
    await user.type(screen.getByRole("searchbox", { name: "Search recordings and transcripts" }), "nothing here");
    expect(screen.getByText("Nothing matches.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.queryByText("Nothing matches.")).toBeNull();
  });
});

describe("Activity", () => {
  it("pauses the queue and shows the paused banner", async () => {
    const { user } = await setup("paused", () => <ActivityPage />);
    expect(screen.getByText("Paused · 3 waiting, 1 finishing")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "In progress" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Resume all" }));
    expect(screen.queryByText(/Paused ·/)).toBeNull();
    expect(screen.getByRole("button", { name: "Pause all" })).toBeTruthy();
  });

  it("says once that a recording is transcribed, with the time it took when known", async () => {
    const queue = structuredClone(queueStatus) as { data: { jobs: Array<{ id: string; elapsed_seconds: number | null }> } };
    for (const job of queue.data.jobs) if (job.id === "q-micro-04") job.elapsed_seconds = null;
    await setup("workspace", () => <ActivityPage />, "en", { "queue.status@workspace": queue });
    const history = screen.getByRole("heading", { level: 2, name: "History" }).closest("section");
    const row = (title: string) => within(history as HTMLElement).getByText(title).closest("li")?.textContent ?? "";
    expect(row("Microeconomics · Lesson 4").match(/Transcribed/g)).toHaveLength(1);
    expect(row("Corporate Finance · Lesson 3")).toContain("Transcribed in 31 min");
  });

  it("transcribes every ready recording with the one primary button", async () => {
    const { app, user } = await setup("workspace", () => <ActivityPage />);
    const enqueue = vi.spyOn(app.actions.queue, "enqueue");
    expect(primaryButtons().map((button) => button.textContent)).toEqual(["Transcribe all (2)"]);
    await user.click(screen.getByRole("button", { name: "Transcribe all (2)" }));
    expect(enqueue).toHaveBeenCalledWith();
    expect(screen.getByRole("radio", { name: "2", checked: true })).toBeTruthy();
  });
});

describe("Settings", () => {
  it.each<[SettingsSection, string]>([
    ["assistant", "AI assistant"],
    ["transcription", "Transcription"],
    ["recording", "Recording"],
    ["calendars", "Calendars"],
    ["general", "General"],
    ["profile", "About you"],
    ["diagnostics", "Check setup"],
  ])("renders the %s section with at most one primary action", async (section, title) => {
    await setup("workspace", () => <SettingsPage route={{ name: "settings", section }} />);
    expect(await screen.findByRole("heading", { level: 2, name: title })).toBeTruthy();
    expect(screen.getByRole("link", { name: title }).getAttribute("aria-current")).toBe("page");
    expect(primaryButtons().length).toBeLessThanOrEqual(1);
  });

  it("shows the Google calendar problem with its fix", async () => {
    await setup("workspace", () => <SettingsPage route={{ name: "settings", section: "calendars" }} />);
    expect(screen.getByText("Google won't share this calendar publicly.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Paste your private iCal address" })).toBeTruthy();
  });

  it("lists setup checks with a fix for each problem", async () => {
    await setup("workspace", () => <SettingsPage route={{ name: "settings", section: "diagnostics" }} />);
    expect(await screen.findByText("Word rendering isn't verified.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Verify Word" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy report" })).toBeTruthy();
  });
});

describe("Command palette", () => {
  it("opens with Ctrl+K, filters, and navigates on Enter", async () => {
    const { app, user } = await setup("default", () => <CommandPalette />);
    await user.keyboard("{Control>}k{/Control}");
    const field = screen.getByRole("combobox", { name: "Type a command or a course" });
    await user.type(field, "activity");
    await user.keyboard("{Enter}");
    expect(app.store.getState().ui.route).toEqual({ name: "activity" });
  });

  it("knows a course added a moment ago, before the recorder does", async () => {
    const { app, user } = await setup("workspace", () => <CommandPalette />);
    const config = app.store.getState().config.config;
    act(() => app.actions.config.apply({ ...config, courses: [...(config?.courses ?? []), { code: "NUOVO", name: "Corso appena nato" }] } as NonNullable<typeof config>));
    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox"), "appena");
    expect(await screen.findByRole("option", { name: /Corso appena nato/ })).toBeTruthy();
  });

  it("asks which course before undoing, then confirms", async () => {
    const { app, user } = await setup("default", () => <CommandPalette />);
    const undo = vi.spyOn(app.actions.jobs, "undoLastUpdate");
    await user.keyboard("{Control>}k{/Control}");
    await user.type(screen.getByRole("combobox"), "undo");
    await user.keyboard("{Enter}");
    await user.type(screen.getByRole("combobox"), "statistics");
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("button", { name: "Undo update" }));
    expect(undo).toHaveBeenCalledWith("STAT");
  });
});
