/** Connecting a calendar, in the first setup and in Settings: what is asked for, and what is said of the events left out. */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadAll, mockApp, type MockAppOptions } from "../../tests/unit/helpers";
import { I18nProvider } from "../i18n";
import { StoreProvider } from "../state";
import { RpcCode, RpcError, type CaptureDashboard, type CaptureSource } from "../rpc";
import { calendarQuestions } from "./calendar/titles";
import { OnboardingProvider } from "./onboarding/controller";
import { closeNewCourse, consumeWaiting, suggestedName } from "./onboarding/newCourse";
import { ScheduleStep } from "./onboarding/steps/ScheduleStep";
import { SettingsPage } from "./settings";

afterEach(() => localStorage.clear());

type Lang = "en" | "it";

async function open(page: "setup" | "settings", lang: Lang = "en", options: MockAppOptions & { scenario?: string } = {}) {
  const { scenario = "default", ...rest } = options;
  const { app, rpc } = mockApp(scenario, rest);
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
  const asked = (name: string) => call.mock.calls.filter(([method]) => method === name).map(([, params]) => params);
  const event = (title: string) => app.store.getState().capture.dashboard?.events.find((row) => row.title === title);
  return { app, sent, asked, event };
}

/** The names of a group, each with what is said of it. */
const names = (group: string) => within(screen.getByRole("list", { name: group })).getAllByRole("button", { name: "See the dates" }).map((toggle) => toggle.closest("li"));
const row = (group: string, name: string) => {
  const found = names(group).find((item) => item?.textContent?.startsWith(name));
  if (!found) throw new Error(`${name} is not under ${group}`);
  return within(found);
};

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
  await userEvent.click(screen.getByRole("button", { name: page === "setup" ? /^(Connect calendar|Collega il calendario)$/ : /^(Connect|Collega)$/ }));
};
describe("in Settings", () => {
  it("records only the lessons of the courses, as the first setup does, and says so", async () => {
    const { app, sent } = await open("settings");
    await connect("settings");
    await waitFor(() => expect(app.store.getState().ui.toasts.map((toast) => toast.message)).toEqual(["Calendar connected."]));
    expect(sent()).toMatchObject([{ url: LINK, importMode: "courses" }]);
    await act(() => app.actions.capture.refresh()); // As `capture.changed` does.
    expect(screen.getByRole("heading", { level: 3, name: "Timetable" })).toBeTruthy();
    // The one that was there already and the new one: what is recorded is always there to choose.
    const choices = screen.getAllByRole("radiogroup", { name: "What is recorded" });
    expect(choices.map((group) => within(group).getByRole("radio", { checked: true }).textContent)).toEqual(["Only the lessons of your courses", "Only the lessons of your courses"]);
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
    expect(sent()).toMatchObject([{ importMode: "courses", label: "Statistics" }]);
    // "contains Statistics" would take "Advanced Statistics" too, also from a course with that name.
    expect(sent()[0]?.mappings ?? []).toEqual([]);
  });

  it("says nothing when nothing was left out", async () => {
    await open("setup");
    await connect("setup");
    expect(await screen.findByRole("list", { name: "Recorded" })).toBeTruthy();
    expect(screen.queryByText(/left out/)).toBeNull();
  });

  it("shows what is recorded with its dates, and what is not", async () => {
    await open("setup");
    await connect("setup");
    await screen.findByRole("list", { name: "Recorded" });
    expect([names("Recorded").length, names("Not recorded").length]).toEqual([1, 1]);
    const lessons = row("Recorded", "Diritto commerciale");
    expect(lessons.getByText(/^29 lessons, the next on \w+/)).toBeTruthy();
    expect(lessons.getByText("2 more aren't recorded: see the dates.")).toBeTruthy();
    await userEvent.click(lessons.getByRole("button", { name: "See the dates" }));
    expect(lessons.getAllByRole("listitem")).toHaveLength(31);
    expect(lessons.getAllByText(/Time clash$/)).toHaveLength(2);
    expect(row("Not recorded", "Office hours").getByText(/^3 events, the next on/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Looks right" })).toBeTruthy();
  });

  it("makes lessons of a name, and takes them back", async () => {
    const { asked, event } = await open("setup");
    await connect("setup");
    await screen.findByRole("list", { name: "Not recorded" });
    await userEvent.click(row("Not recorded", "Office hours").getByRole("button", { name: "It's a lesson Office hours" }));
    const course = row("Not recorded", "Office hours").getByRole("combobox", { name: /Course/ });
    if (!(course as HTMLSelectElement).value) {
      // Without a course nothing is sent.
      await userEvent.click(screen.getByRole("button", { name: "Record the lessons" }));
      expect(asked("capture.assign")).toEqual([]);
      await userEvent.selectOptions(course, "Statistics");
    }
    await userEvent.click(screen.getByRole("button", { name: "Record the lessons" }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Not recorded" })).toBeNull());
    expect(asked("capture.assign")).toEqual([{ assignments: { assignments: [{ recordingID: event("Office hours")?.recordingID, courseCode: "STAT", rule: { match: "Office hours", exact: true } }] } }]);
    expect(event("Office hours")).toMatchObject({ eligibility: "SCHEDULED", courseCode: "STAT" });

    await userEvent.click(row("Recorded", "StatisticsOffice hours").getByRole("button", { name: /^Not a lesson/ }));
    await screen.findByRole("list", { name: "Not recorded" });
    expect(asked("capture.excludeTitle")).toEqual([{ source: "timetable", title: "Office hours" }]);
    expect(event("Office hours")).toMatchObject({ eligibility: "CANCELLED", reasonCode: "NOT_A_LESSON", courseCode: null });
  });

  it("says when no name is known before the student goes on, and goes to the pages of a new course and back", async () => {
    const { app } = await open("setup");
    await connect("setup");
    await screen.findByRole("list", { name: "Recorded" });
    await userEvent.click(row("Recorded", "Diritto commerciale").getByRole("button", { name: /^Not a lesson/ }));
    expect(await screen.findByText(/No event has the name of one of your courses: nothing is recorded for now/)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Recorded" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Looks right" })).toBeNull();
    expect(screen.getByRole("button", { name: "Go on without recording" })).toBeTruthy();

    await userEvent.click(row("Not recorded", "Office hours").getByRole("button", { name: /^It's a lesson/ }));
    await userEvent.click(screen.getByRole("button", { name: "Add course" }));
    expect(app.store.getState().ui.route).toEqual({ name: "new-course", step: "course" });
    expect(suggestedName()).toBe("Office hours");
    act(() => closeNewCourse(app.actions, "MICRO"));
    expect(consumeWaiting("title")).toEqual({ kind: "title", source: "timetable", title: "Office hours", course: "MICRO" });
  });

  it("asks before it takes the calendar out", async () => {
    const { asked } = await open("setup", "it");
    await connect("setup");
    await userEvent.click(await screen.findByRole("button", { name: "Rimuovi calendario" }));
    const dialog = within(await screen.findByRole("alertdialog", { name: "Rimuovere questo calendario?" }));
    expect(asked("capture.unsubscribe")).toEqual([]);
    await userEvent.click(dialog.getByRole("button", { name: "Rimuovi" }));
    await waitFor(() => expect(asked("capture.unsubscribe")).toEqual([{ source: "timetable" }]));
    expect(await screen.findByRole("textbox", { name: "Link del calendario" })).toBeTruthy();
  });
});

describe("a search in the calendar", () => {
  const NOW = new Date("2026-11-26T09:42:00Z");
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const field = () => screen.getByRole<HTMLInputElement>("searchbox", { name: /^(Find the lessons|Cerca le lezioni)/ });
  const found = (heading: string) => within(screen.getByRole("list", { name: heading })).getAllByRole("listitem").map((item) => item.textContent);

  it("shows the events that have the words, and records them all in the course", async () => {
    const { asked, event } = await open("settings", "it", { scenario: "calendar-nothing" });
    const words = field();
    await userEvent.type(words, "st");
    expect(screen.getByText("Scrivi almeno 3 lettere.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Registra/ })).toBeNull();
    await userEvent.type(words, "atistica");
    expect(found("3 eventi con «statistica»")).toEqual([expect.stringMatching(/^STATISTICA I - AULA 43 eventi, il prossimo .* · Senza corso$/)]);
    // Nothing is chosen for the student, nor saved without a course.
    await userEvent.click(screen.getByRole("button", { name: "Registra 3 eventi" }));
    expect(screen.getByRole("combobox", { name: /Corso/ }).getAttribute("aria-invalid")).toBe("true");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: /Corso/ }), "Statistics");
    expect(asked("capture.addSearch")).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Registra 3 eventi in Statistics" }));
    expect(await screen.findByText("«statistica» in Statistics")).toBeTruthy();
    expect(asked("capture.addSearch")).toEqual([{ source: "personal", course: "STAT", text: "statistica" }]);
    expect(event("STATISTICA I - AULA 4")).toMatchObject({ courseCode: "STAT", eligibility: "SCHEDULED" });
    expect(field().value).toBe("");

    await userEvent.click(screen.getByRole("button", { name: "Togli «statistica» in Statistics" }));
    await waitFor(() => expect(screen.queryByText("«statistica» in Statistics")).toBeNull());
    expect(asked("capture.removeSearch")).toEqual([{ source: "personal", text: "statistica" }]);
    expect(event("STATISTICA I - AULA 4")).toMatchObject({ courseCode: null, reasonCode: "NOT_A_LESSON" });
  });

  it("says how many are recorded as the engine counted them, and which course they were in", async () => {
    const { app } = await open("settings", "en", { scenario: "calendar-mixed", answers: { "capture.addSearch": () => ({ exitCode: 0, data: { status: "SAVED", records: 1 } }) } });
    await userEvent.type(field(), "microeconomics");
    expect(found("3 events with “microeconomics”")).toEqual([expect.stringMatching(/Now in Microeconomics$/)]);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: /Course/ }), "Statistics");
    await userEvent.click(screen.getByRole("button", { name: "Record 3 events in Statistics" }));
    await waitFor(() => expect(app.store.getState().ui.toasts.map((toast) => toast.message)).toEqual(["1 event with “microeconomics” is recorded in Statistics."]));
  });

  it("leaves a course what its name says better", async () => {
    await open("settings", "it", { scenario: "calendar-mixed" });
    await userEvent.type(field(), "diritto");
    expect(found("2 eventi con «diritto»")).toEqual([expect.stringMatching(/Resta in Diritto commerciale$/)]);
    expect(screen.queryByRole("button", { name: /^Registra/ })).toBeNull();
  });

  it("does not take back what is not a lesson for the student", async () => {
    await open("settings", "en", { scenario: "calendar-old" });
    await userEvent.click(row("Recorded", "Yoga").getByRole("button", { name: /^Not a lesson/ }));
    await screen.findByRole("list", { name: "Not recorded" });
    await userEvent.type(field(), "yoga");
    expect(found("3 events with “yoga”")).toEqual([expect.stringMatching(/You said it isn't a lesson: it stays out$/)]);
    expect(screen.queryByRole("button", { name: /^Record / })).toBeNull();
    await userEvent.clear(field());
    await userEvent.type(field(), "exam");
    expect(screen.getByText(/^No upcoming event has “exam” in its title\./)).toBeTruthy();
  });

  it("keeps the words when it was not saved, and says why", async () => {
    const answers = {
      "capture.addSearch": () => {
        throw new RpcError("capture.addSearch", RpcCode.CliError, "Un’altra finestra di MyNotes sta salvando: riprova tra qualche secondo.", { code: "SAVING_ELSEWHERE" });
      },
    };
    await open("settings", "en", { scenario: "calendar-mixed", answers });
    await userEvent.type(field(), "yoga");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: /Course/ }), "Statistics");
    await userEvent.click(screen.getByRole("button", { name: "Record 3 events in Statistics" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Another MyNotes window is saving: try again in a few seconds.");
    expect(field().value).toBe("yoga");
  });

  it("goes to the pages of a new course and back, with its words", async () => {
    const { app } = await open("settings", "en", { scenario: "calendar-mixed" });
    await userEvent.type(field(), "volley");
    await userEvent.click(screen.getByRole("button", { name: "Add course" }));
    expect(suggestedName()).toBe("Volley");
    cleanup();
    act(() => closeNewCourse(app.actions, "MICRO"));
    render(
      <StoreProvider value={app}>
        <SettingsPage route={{ name: "settings", section: "calendars" }} />
      </StoreProvider>,
    );
    expect(field().value).toBe("volley");
    expect(screen.getByRole("button", { name: "Record 2 events in Microeconomics" })).toBeTruthy();
  });

  it("is in the first setup too, and not for a calendar with rules of its own", async () => {
    await open("setup");
    await connect("setup");
    await screen.findByRole("list", { name: "Recorded" });
    await userEvent.type(field(), "office");
    expect(screen.getByRole("list", { name: "3 events with “office”" })).toBeTruthy();
    cleanup();
    await open("settings");
    expect(screen.getByRole("heading", { level: 3, name: "University timetable" })).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
  });
});

describe("a calendar that has always recorded everything", () => {
  /** The workspace of the fixtures, as an earlier MyNotes left it: nobody was asked. */
  const before = async (lang: Lang) => {
    const page = await open("settings", lang, { scenario: "workspace" });
    const { dashboard } = page.app.store.getState().capture;
    if (!dashboard) throw new Error("no dashboard");
    act(() => page.app.actions.capture.apply({ ...dashboard, sources: dashboard.sources.map((source) => ({ ...source, modeChosen: false })) }));
    return page;
  };

  it("goes on as it is, and the student is asked once", async () => {
    const { asked, event } = await before("it");
    const title = "Research methods seminar";
    expect(screen.getByText("2 eventi di «Seminars» non hanno un corso, ma vengono registrati col microfono: sono lezioni?")).toBeTruthy();
    expect(event(title)?.eligibility).toBe("SCHEDULED");
    expect(asked("capture.setImportMode")).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Sì, registra tutto" }));
    await waitFor(() => expect(screen.queryByText(/sono lezioni\?/)).toBeNull());
    expect(asked("capture.setImportMode")).toEqual([{ source: "google-seminars", mode: "all_timed" }]);
    expect(event(title)?.eligibility).toBe("SCHEDULED");
  });

  it("stops at once with the other answer", async () => {
    const { asked, event } = await before("en");
    await userEvent.click(screen.getByRole("button", { name: "No, only the lessons of my courses" }));
    await waitFor(() => expect(event("Research methods seminar")?.reasonCode).toBe("NOT_A_LESSON"));
    expect(asked("capture.setImportMode")).toEqual([{ source: "google-seminars", mode: "courses" }]);
    expect(screen.queryByText(/are they lessons\?/)).toBeNull();
  });
});

describe("what the calendars ask", () => {
  const now = new Date("2026-11-26T09:42:00Z");
  const source = (over: object) => ({ sourceID: "mine", label: "Mine", importMode: "courses", titles: [], ...over }) as unknown as CaptureSource;
  const title = (records: number, courseCode: string | null) => ({ title: "Gym", courseCode, count: 3, records, next: "2026-11-27T08:00:00Z", eventIDs: [] });
  const asks = (sources: CaptureSource[], events: object[] = []) => calendarQuestions({ sources, events } as unknown as CaptureDashboard, now).map((question) => question.kind);

  it("is only what the recorder could be wrong about", () => {
    expect(asks([source({ importMode: "all_timed", titles: [title(3, null), title(2, "STAT")] })], [{ eligibility: "SCHEDULED", endsAt: "2026-11-27T09:00:00Z" }])).toEqual(["everything"]);
    expect(asks([source({ importMode: "all_timed", modeChosen: true, titles: [title(3, null)] })])).toEqual([]);
    expect(asks([source({ importMode: "all_timed", titles: [title(3, "STAT")] })])).toEqual([]);
    expect(asks([source({ titles: [title(0, null)] })], [{ eligibility: "CANCELLED", endsAt: "2026-11-27T09:00:00Z" }])).toEqual(["nothing"]);
    // Another calendar has the lessons, or a lesson was added by hand.
    expect(asks([source({ titles: [title(0, null)] })], [{ eligibility: "SCHEDULED", endsAt: "2026-11-27T09:00:00Z" }])).toEqual([]);
    expect(asks([source({})])).toEqual([]);
    expect(calendarQuestions(null, now)).toEqual([]);
  });
});
