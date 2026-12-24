/** A recording that failed: why, on every screen that shows its lesson, and how the recovery of its audio ended. */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { addedLater, loadAll, mockApp } from "../../tests/unit/helpers";
import { I18nProvider, type Lang } from "../i18n";
import type { CaptureDashboard } from "../rpc";
import type { RecordingFailure } from "../rpc/recorder";
import { StoreProvider } from "../state";
import { calendarFormat } from "./calendar/format";
import { LessonPopover } from "./calendar/LessonPopover";
import { calendarLessons } from "./calendar/model";
import { LessonPage } from "./lesson";
import { SettingsPage } from "./settings";
import { TodayPage } from "./today/TodayPage";

const NOW = "2026-11-26T09:42:00Z";
const LOST: RecordingFailure = { code: "RECORDING_MICROPHONE_LOST", message: "Il microfono si è staccato.", audioSaved: true };
const EMPTY: RecordingFailure = { code: "RECORDING_NO_SOUND", message: "Dal microfono non è arrivato alcun suono.", audioSaved: false };
const LOST_EN = "The microphone came off or stopped working: reconnect it, then test it from Settings.";

beforeEach(() => {
  vi.stubEnv("TZ", "Europe/Rome");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type Page = "today" | "lesson" | "settings";

async function open(page: Page, failure: RecordingFailure | null, { lang = "it", startedAt = "2026-11-26T07:58:40Z" }: { lang?: Lang; startedAt?: string } = {}) {
  const fixtures = addedLater("FAILED", null, failure);
  const { data } = fixtures["capture.dashboard"] as { data: CaptureDashboard };
  for (const session of data.runtime.sessions ?? []) session.actualStart = session.status === "FAILED" ? startedAt : null;
  const { app, rpc } = mockApp("generate", { now: new Date(NOW), fixtures: { ...fixtures, "job.list": { jobs: [] } } });
  await loadAll(app);
  const call = vi.spyOn(rpc, "call");
  render(
    <StoreProvider value={app}>
      <I18nProvider lang={lang}>
        {page === "today" ? <TodayPage /> : page === "lesson" ? <LessonPage route={{ name: "lesson", id: "STAT-L07" }} /> : <SettingsPage route={{ name: "settings", section: "recording" }} />}
      </I18nProvider>
    </StoreProvider>,
  );
  return {
    app,
    rpc,
    user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }),
    recovered: () => call.mock.calls.filter(([method]) => method === "capture.recover").map(([, params]) => params),
    toasts: () => app.store.getState().ui.toasts.map(({ message, tone }) => ({ message, tone })),
  };
}

describe("the lesson whose recording failed", () => {
  it("says why, over the ways to add an audio, and recovers that recording", async () => {
    const page = await open("lesson", LOST);
    expect(screen.getByText(LOST.message)).toBeTruthy();
    expect(screen.getAllByText("Non riuscita").length).toBeGreaterThan(0);
    await page.user.click(screen.getByRole("button", { name: "Recupera l'audio salvato" }));
    expect(page.recovered()).toEqual([{ session: "s-stat-07" }]);
    await waitFor(() => expect(page.toasts()).toEqual([{ message: "L’audio è recuperato: lo trovi nella Raccolta.", tone: "success" }]));
  });

  it("offers to recover nothing when nothing was saved", async () => {
    await open("lesson", EMPTY);
    expect(screen.getByText(EMPTY.message)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Recupera/ })).toBeNull();
  });

  it("invents no reason for an engine that gives none", async () => {
    await open("lesson", null);
    expect(screen.getAllByText("Non riuscita").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /Recupera/ })).toBeNull();
  });

  it("has the same words in English, also in the calendar", async () => {
    const { app } = await open("lesson", LOST, { lang: "en" });
    expect(screen.getByText(LOST_EN)).toBeTruthy();
    const { capture, library } = app.store.getState();
    const lesson = calendarLessons({ dashboard: capture.dashboard, library: library.library, now: new Date(NOW) }).find((row) => row.lectureId === "STAT-L07");
    if (!lesson) throw new Error("no STAT 7 in the calendar");
    const nothing = () => {};
    const unchanged = () => Promise.resolve(null);
    const { container } = render(
      <StoreProvider value={app}>
        <I18nProvider lang="en">
          <LessonPopover lesson={lesson} rivals={[]} same={[lesson]} makesRule={false} courses={[]} fmt={calendarFormat("en", "Europe/Rome")} zone="Europe/Rome" locale="en" busy={false} now={new Date(NOW)} onClose={nothing} onRestore={unchanged} onEdit={nothing} onToggleRecording={unchanged} onPrefer={unchanged} />
        </I18nProvider>
      </StoreProvider>,
    );
    expect(within(container).getByText(LOST_EN)).toBeTruthy();
  });
});

describe("Today, after a recording that failed", () => {
  it("says why, and leads to the lesson", async () => {
    await open("today", LOST);
    expect(screen.getAllByText(LOST.message)).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Recupera l'audio salvato" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Il microfono si è staccato/ }).getAttribute("href")).toBe("#/lessons/STAT-L07");
  });

  it("sends to the settings when there is nothing to recover", async () => {
    const page = await open("today", EMPTY);
    await page.user.click(screen.getByRole("button", { name: "Apri le impostazioni" }));
    expect(page.app.store.getState().ui.route).toMatchObject({ name: "settings", section: "recording" });
    expect(page.recovered()).toEqual([]);
  });

  it("stops putting it first a day later", async () => {
    await open("today", LOST, { startedAt: "2026-11-25T09:00:00Z" });
    expect(screen.queryByRole("button", { name: "Recupera l'audio salvato" })).toBeNull();
  });
});

describe("«Recupera l'audio salvato»", () => {
  const press = async (recovery: { code: string; message: string } | undefined, lang: Lang = "it") => {
    const page = await open("settings", LOST, { lang });
    const real = page.rpc.call.bind(page.rpc);
    const pending = { exitCode: 0, data: { status: "PENDING", requestID: "mine", message: null } };
    page.rpc.call = ((method, ...rest) => (method === "capture.recover" ? Promise.resolve(pending) : real(method, ...rest))) as typeof page.rpc.call;
    const heard: Array<(params: unknown) => void> = [];
    vi.spyOn(page.rpc, "on").mockImplementation(((_: string, handler: (params: unknown) => void) => {
      heard.push(handler);
      return () => heard.splice(heard.indexOf(handler), 1);
    }) as unknown as typeof page.rpc.on);
    const button = screen.getByRole("button", { name: lang === "it" ? "Recupera l'audio salvato" : "Recover saved audio" });
    await page.user.click(button);
    const answer = (requestId: string, said = recovery) => heard.forEach((handler) => handler({ requestId, response: null, expired: false, recovery: said }));
    return { ...page, answer, heard, button };
  };

  it("waits for the answer to its own request before it says anything", async () => {
    const page = await press({ code: "AUDIO_NOTHING_THERE", message: "Non c’è altro audio da recuperare." });
    page.answer("another", { code: "AUDIO_RECOVERED", message: "L’audio è recuperato." });
    expect(page.toasts()).toEqual([]);
    expect(page.button.getAttribute("aria-busy")).toBe("true");
    page.answer("mine");
    await waitFor(() => expect(page.toasts()).toEqual([{ message: "Non c’è altro audio da recuperare.", tone: "neutral" }]));
    expect(page.heard).toEqual([]);
  });

  it("says in the language of the app that it could not, and stays", async () => {
    const page = await press({ code: "AUDIO_NOT_RECOVERED", message: "L’audio non si è potuto recuperare." }, "en");
    page.answer("mine");
    expect((await screen.findByRole("alert")).textContent).toBe("The audio couldn't be recovered. It is still on this computer: you can try again.");
    expect(page.toasts()).toEqual([]);
  });

  it("says only that it began, for an engine that does not tell how it ended", async () => {
    const page = await press(undefined);
    page.answer("mine");
    await waitFor(() => expect(page.toasts()).toEqual([{ message: "Recupero in corso. L'audio comparirà nella Raccolta.", tone: "neutral" }]));
  });
});
