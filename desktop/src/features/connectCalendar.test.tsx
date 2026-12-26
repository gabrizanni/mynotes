/** Connecting a calendar, in the first setup and in Settings: what is asked for, and what is said of the events left out. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadAll, mockApp, type MockAppOptions } from "../../tests/unit/helpers";
import { I18nProvider } from "../i18n";
import { StoreProvider } from "../state";
import { OnboardingProvider } from "./onboarding/controller";
import { ScheduleStep } from "./onboarding/steps/ScheduleStep";
import { SettingsPage } from "./settings";

afterEach(() => localStorage.clear());

type Lang = "en" | "it";

async function open(page: "setup" | "settings", lang: Lang = "en", options: MockAppOptions = {}) {
  const { app, rpc } = mockApp("default", options);
  await loadAll(app);
  const call = vi.spyOn(rpc, "call");
  render(
    <StoreProvider value={app}>
      <I18nProvider lang={lang}>
        {page === "settings" ? (
          <SettingsPage route={{ name: "settings", section: "calendars" }} />
        ) : (
          <OnboardingProvider step="schedule">
            <ScheduleStep />
          </OnboardingProvider>
        )}
      </I18nProvider>
    </StoreProvider>,
  );
  const sent = () => call.mock.calls.filter(([method]) => method === "capture.connect").map(([, params]) => (params as { source: Record<string, unknown> }).source);
  return { app, sent };
}

const LINK = "https://timetable.example.edu/economics.ics";
/** As the engine answers. */
const connected = (excluded: number, issues: unknown[]) => ({
  "capture.connect.result": { exitCode: 0, data: { status: "CONNECTED", sourceID: "timetable", summary: { imported: 34, recognizedCourses: 1, pending: 3, excluded, issues }, message: null } },
});
const allDay = (title: string, startsAt: string) => ({ uid: title, title, code: "ALL_DAY_EVENT", reason: "Dura tutto il giorno: non c’è un’ora in cui cominciare a registrare.", startsAt, repeats: false });
const LEFT_OUT = connected(4, [
  allDay("Holiday", "2026-10-12"),
  allDay("Strike", "2026-12-07"),
  { uid: "x", title: "", code: "MISSING_END", reason: "Nel calendario manca l’ora di fine.", startsAt: null, repeats: false },
  { uid: "y", title: "Physics", code: "INVALID_TIMEZONE", reason: "Il fuso orario non è riconosciuto, oppure quell’ora non esiste per il cambio dell’ora.", startsAt: "2026-10-13T10:00:00Z", repeats: true },
]);

const connect = async (page: "setup" | "settings") => {
  await userEvent.type(screen.getByRole("textbox", { name: /Calendar link|Link del calendario/ }), LINK);
  await userEvent.click(screen.getByRole("button", { name: page === "setup" ? /^(Preview|Anteprima)$/ : /^(Connect|Collega)$/ }));
};
describe("in Settings", () => {
  it("takes every lesson of a calendar, as the first setup does, with nothing to choose about it", async () => {
    const { app, sent } = await open("settings");
    await connect("settings");
    await waitFor(() => expect(app.store.getState().ui.toasts.map((toast) => toast.message)).toEqual(["Calendar connected."]));
    expect(sent()).toMatchObject([{ url: LINK, importMode: "all_timed" }]);
    // The calendar with rules of its own keeps the choice; this one has none to go back to.
    await act(() => app.actions.capture.refresh()); // As `capture.changed` does.
    expect(screen.getByRole("heading", { level: 3, name: "Timetable" })).toBeTruthy();
    expect(screen.getAllByRole("radiogroup", { name: "Record" })).toHaveLength(1);
    expect(screen.queryByText(/left out/)).toBeNull();
  });

  it.each<[Lang, string, string[]]>([
    ["en", "4 events left out", ["All day, without a time: Holiday (Mon Oct 12), Strike (Mon Dec 7)", "No end time: Untitled", "Unknown time zone, or an hour that the clock change skips: Physics (from Tue Oct 13)"]],
    ["it", "4 eventi lasciati fuori", ["Tutto il giorno, senza un orario: Holiday (lun 12 ott), Strike (lun 7 dic)", "Manca l'ora di fine: Senza titolo", "Fuso orario sconosciuto, o un'ora saltata dal cambio dell'ora: Physics (da mar 13 ott)"]],
  ])("says what was left out, and why one click away (%s)", async (lang, line, reasons) => {
    const { app } = await open("settings", lang, { fixtures: LEFT_OUT });
    await connect("settings");
    await waitFor(() => expect(app.store.getState().ui.toasts).toHaveLength(1));
    await act(() => app.actions.capture.refresh());
    const toggle = await screen.findByRole("button", { name: line });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(toggle);
    const region = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(within(region ?? document.body).getAllByRole("listitem").map((item) => item.textContent)).toEqual(reasons);
  });
});

describe("in the first setup", () => {
  it("leaves the courses to their names, and says what was left out", async () => {
    const { sent } = await open("setup", "en", { fixtures: LEFT_OUT });
    await connect("setup");
    expect(await screen.findByRole("button", { name: "4 events left out" })).toBeTruthy();
    expect(sent()).toMatchObject([{ importMode: "all_timed", label: "Statistics" }]);
    // "contains Statistics" would take "Advanced Statistics" too, also from a course with that name.
    expect(sent()[0]?.mappings ?? []).toEqual([]);
  });

  it("says nothing when nothing was left out", async () => {
    await open("setup");
    await connect("setup");
    expect(await screen.findByText("34 lessons")).toBeTruthy();
    expect(screen.queryByText(/left out/)).toBeNull();
  });
});
