import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import config from "../../../tests/fixtures/rpc/config.get.json";
import { dashboardWith, loadAll, mockApp, type MockAppOptions } from "../../../tests/unit/helpers";
import { I18nProvider } from "../../i18n";
import { RpcCode, RpcError, type CaptureDashboard } from "../../rpc";
import { StoreProvider } from "../../state";
import { CalendarPage } from "./CalendarPage";

const NOW = "2026-11-26T09:42:00Z";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
});

async function open(scenario: string, { lang = "it", ...options }: MockAppOptions & { lang?: "it" | "en" } = {}) {
  const { app, rpc } = mockApp(scenario, { now: new Date(NOW), ...options });
  await loadAll(app);
  const call = vi.spyOn(rpc, "call");
  render(
    <StoreProvider value={app}>
      <I18nProvider lang={lang}>
        <CalendarPage route={{ name: "calendar", view: "week", date: null }} zone="Europe/Rome" />
      </I18nProvider>
    </StoreProvider>,
  );
  const said = () => app.store.getState().ui.toasts.map((toast) => toast.message);
  const asked = (method: string) => call.mock.calls.filter(([name]) => name === method).map(([, params]) => params);
  return { app, said, asked, user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }) };
}

const SEMINAR = "5e3f1c0a9b7d4e2f8a6c1b3d5f7e9a01";
const NEXT_SEMINAR = "5e3f1c0a9b7d4e2f8a6c1b3d5f7e9a02";
const seminar = () => screen.getByRole("button", { name: /^Research methods seminar/ });
const panel = () => screen.getByRole("dialog", { name: /dettagli$/ });

describe("a lesson without its course", () => {
  it("goes to a course with every lesson of its name, also those to come", async () => {
    const page = await open("workspace");
    await page.user.click(seminar());
    expect(within(panel()).getByText("Si registra da sola.")).toBeTruthy();
    await page.user.selectOptions(within(panel()).getByRole("combobox", { name: "Corso" }), "STAT");
    expect(within(panel()).getByRole("switch", { name: "Vale per tutte le 2 con questo nome" }).getAttribute("aria-checked")).toBe("true");
    await page.user.click(within(panel()).getByRole("button", { name: "Assegna il corso" }));
    await waitFor(() => expect(page.said()).toEqual(["2 lezioni assegnate a Statistics."]));
    const rule = { match: "Research methods seminar" };
    expect(page.asked("capture.assign")).toEqual([
      { assignments: { assignments: [SEMINAR, NEXT_SEMINAR].map((recordingID) => ({ recordingID, courseCode: "STAT", lessonNumber: null, rule })) } },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Research methods seminar/ })).toBeNull();
  });

  it("is not recorded where only lessons are, until it has its course", async () => {
    const page = await open("workspace");
    await act(() => page.app.actions.capture.setImportMode("google-seminars", "courses"));
    await page.user.click(seminar());
    expect(within(panel()).getByText("Non si registra: non è una lezione dei tuoi corsi.")).toBeTruthy();
    expect(within(panel()).getByText("È una lezione? Scegli il corso e si registra.")).toBeTruthy();
    await page.user.selectOptions(within(panel()).getByRole("combobox", { name: "Corso" }), "STAT");
    await page.user.click(within(panel()).getByRole("button", { name: "Assegna il corso" }));
    await waitFor(() => expect(page.said()).toEqual(["2 lezioni assegnate a Statistics."]));
    expect(page.app.store.getState().capture.dashboard?.events.filter((event) => event.recordingID === SEMINAR || event.recordingID === NEXT_SEMINAR).map((event) => event.eligibility)).toEqual(["SCHEDULED", "SCHEDULED"]);
  });

  it("can be recorded just once where only lessons are", async () => {
    const page = await open("workspace");
    await act(() => page.app.actions.capture.setImportMode("google-seminars", "courses"));
    await page.user.click(seminar());
    await page.user.click(within(panel()).getByRole("button", { name: "Registra solo questa volta" }));
    await waitFor(() => expect(page.said()).toEqual(["Questa lezione verrà registrata."]));
    expect(page.asked("capture.editLesson")).toEqual([{ event: "google-seminars:methods:2026-11-27T13:00:00Z", patch: { recordingEnabled: true } }]);
  });

  it("is asked about over the grid, when its calendar has always recorded everything", async () => {
    const page = await open("workspace");
    expect(screen.queryByText(/vengono registrati col microfono/)).toBeNull();
    const { dashboard } = page.app.store.getState().capture;
    if (!dashboard) throw new Error("no dashboard");
    act(() => page.app.actions.capture.apply({ ...dashboard, sources: dashboard.sources.map((source) => ({ ...source, modeChosen: false })) }));
    expect(screen.getByText("2 eventi di «Seminars» non hanno un corso, ma vengono registrati col microfono: sono lezioni?")).toBeTruthy();
    await page.user.click(screen.getByRole("button", { name: "No, solo le lezioni dei corsi" }));
    await waitFor(() => expect(page.asked("capture.setImportMode")).toEqual([{ source: "google-seminars", mode: "courses" }]));
    await waitFor(() => expect(screen.queryByText(/vengono registrati col microfono/)).toBeNull());
  });

  it("goes alone when the student says so, with the number of its own name", async () => {
    const page = await open("workspace");
    await page.user.click(seminar());
    await page.user.selectOptions(within(panel()).getByRole("combobox", { name: "Corso" }), "STAT");
    await page.user.click(within(panel()).getByRole("switch", { name: /^Vale per tutte/ }));
    await page.user.click(within(panel()).getByRole("button", { name: "Assegna il corso" }));
    await waitFor(() => expect(page.said()).toEqual(["Lezione assegnata a Statistics."]));
    expect(page.asked("capture.assign")).toEqual([{ assignments: { assignments: [{ recordingID: SEMINAR, courseCode: "STAT" }] } }]);
  });

  it("still gets its course when that number is taken", async () => {
    let first = true;
    const page = await open("workspace", {
      answers: {
        "capture.assign": () => {
          if (!first) return { exitCode: 0, data: { status: "ASSIGNED", recordingIDs: [SEMINAR] } };
          first = false;
          throw new RpcError("capture.assign", RpcCode.CliError, "La lezione 2 di STAT esiste già.");
        },
      },
    });
    await page.user.click(seminar());
    await page.user.selectOptions(within(panel()).getByRole("combobox", { name: "Corso" }), "STAT");
    await page.user.click(within(panel()).getByRole("switch", { name: /^Vale per tutte/ }));
    await page.user.click(within(panel()).getByRole("button", { name: "Assegna il corso" }));
    await waitFor(() => expect(page.said()).toEqual(["Lezione assegnata a Statistics."]));
    expect(page.asked("capture.assign")[1]).toEqual({ assignments: { assignments: [{ recordingID: SEMINAR, courseCode: "STAT", lessonNumber: null }] } });
  });

  it("asks for the course before anything is saved", async () => {
    const page = await open("workspace");
    await page.user.click(seminar());
    await page.user.click(within(panel()).getByRole("button", { name: "Assegna il corso" }));
    expect(within(panel()).getByText("Scegli un corso.")).toBeTruthy();
    expect(page.asked("capture.assign")).toEqual([]);
  });

  it("only offers to add a course while there is none", async () => {
    const none = { exitCode: 0, data: { ...config.data, courses: [] } };
    const page = await open("workspace", { fixtures: { "config.get": none, ...dashboardWith((dashboard) => (dashboard.courses = [])) } });
    await page.user.click(seminar());
    expect(within(panel()).queryByRole("combobox")).toBeNull();
    expect(within(panel()).queryByRole("button", { name: "Assegna il corso" })).toBeNull();
    await page.user.click(within(panel()).getByRole("button", { name: "Aggiungi corso" }));
    expect(page.app.store.getState().ui.route).toEqual({ name: "new-course", step: "course" });
  });

  it("waits for a recording that is going on", async () => {
    const page = await open("workspace", { answers: { "capture.assign": () => ({ exitCode: 2, data: { status: "DEFERRED", message: "Termina e salva" } }) } });
    await page.user.click(seminar());
    await page.user.selectOptions(within(panel()).getByRole("combobox", { name: "Corso" }), "STAT");
    await page.user.click(within(panel()).getByRole("button", { name: "Assegna il corso" }));
    expect((await within(panel()).findByRole("alert")).textContent).toBe("Una di queste lezioni si sta registrando: riprova quando finisce.");
    expect(page.said()).toEqual([]);
  });
});

describe("what is not recorded, and why", () => {
  it("lets the student choose one of two lessons at the same time", async () => {
    const page = await open("workspace");
    await page.user.click(screen.getByRole("button", { name: /^Diritto commerciale, Lezione 3, .*Sovrapposizione/ }));
    expect(within(panel()).getByText(/^Per ora non si registra né questa né l'altra/)).toBeTruthy();
    await page.user.click(within(panel()).getByRole("button", { name: "Registra questa" }));
    await waitFor(() => expect(page.asked("capture.editLesson")).toEqual([{ event: "special:corpfin-guest", patch: { recordingEnabled: false } }]));
    expect(page.said()).toEqual(["Questa lezione verrà registrata."]);
    await page.user.click(screen.getByRole("button", { name: /^Diritto commerciale, Lezione 3, / }));
    await page.user.click(within(panel()).getByRole("button", { name: "Non registrare" }));
    await waitFor(() => expect(page.asked("capture.editLesson")[1]).toEqual({ event: "uni-timetable:DIRCOM-L03", patch: { recordingEnabled: false } }));
  });

  it("decides for that time only when every week has the same number", async () => {
    const weekly = dashboardWith(({ events }) => {
      const [first, other] = [events.find((event) => event.id === "uni-timetable:MICRO-L05"), events.find((event) => event.courseCode === "STAT")];
      if (!first || !other) throw new Error("not in the fixture");
      for (const event of events) if (event.courseCode === "MICRO" && event.startsAt >= first.startsAt) Object.assign(event, { eligibility: "CONFLICT", lessonNumber: 2 });
      events.push({ ...other, id: "uni-timetable:guest", title: "Guest", eligibility: "CONFLICT", startsAt: first.startsAt, endsAt: first.endsAt });
    });
    const page = await open("default", { fixtures: weekly });
    await page.user.click(screen.getByRole("button", { name: /^Microeconomics, Lezione 2, Giovedì.*Sovrapposizione/ }));
    await page.user.click(within(panel()).getByRole("button", { name: "Registra questa" }));
    await waitFor(() => expect(page.said()).toHaveLength(1));
    expect(page.asked("capture.editLesson")).toEqual([{ event: "uni-timetable:guest", patch: { recordingEnabled: false } }]);
  });

  const REFUSED = "Impossibile modificare la lezione. Ferma la registrazione e riprova.";
  const refuse = () => {
    throw new RpcError("capture", RpcCode.CliError, "");
  };

  it.each(["Registra questa", "Non registrare"])("keeps the panel open, with the reason in it, when «%s» does not work", async (button) => {
    const page = await open("workspace", { answers: { "capture.editLesson": refuse } });
    await page.user.click(screen.getByRole("button", { name: /^Diritto commerciale, Lezione 3, .*Sovrapposizione/ }));
    await page.user.click(within(panel()).getByRole("button", { name: button }));
    expect((await within(panel()).findByRole("alert")).textContent).toBe(REFUSED);
    expect(page.said()).toEqual([]);
  });

  it("says it with a notice once the student is on another lesson, whose panel stays", async () => {
    let answer = () => {};
    const waits = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const page = await open("workspace", { answers: { "capture.editLesson": () => waits.then(refuse) } });
    await page.user.click(screen.getByRole("button", { name: /^Diritto commerciale, Lezione 3, .*Sovrapposizione/ }));
    await page.user.click(within(panel()).getByRole("button", { name: "Non registrare" }));
    await page.user.click(seminar());
    answer();
    await waitFor(() => expect(page.said()).toEqual([REFUSED]));
    expect(within(panel()).getByRole("heading", { name: "Research methods seminar" })).toBeTruthy();
    expect(within(panel()).queryByRole("alert")).toBeNull();
  });

  const change = (edit: (dashboard: CaptureDashboard) => void) => ({ fixtures: dashboardWith(edit) });

  it("says under the notice that the recorder did not start again", async () => {
    const page = await open("default", { ...change((dashboard) => (dashboard.paused = true)), answers: { "capture.resume": refuse } });
    await page.user.click(screen.getByRole("button", { name: "Riprendi" }));
    expect((await screen.findByRole("alert")).textContent).toBe("La registrazione non è ripartita. Riprova, oppure riavvia il computer.");
    expect(page.said()).toEqual([]);
  });

  it.each<[string, (dashboard: CaptureDashboard) => void, string, string, string]>([
    ["off", (dashboard) => (dashboard.enabled = false), "La registrazione è spenta: nessuna lezione si registra da sola.", "Accendi", "capture.enable"],
    ["stopped", (dashboard) => (dashboard.running = false), "Il registratore si è fermato: nessuna lezione si registra da sola.", "Riavvia", "capture.enable"],
    ["paused", (dashboard) => (dashboard.paused = true), "La registrazione automatica è in pausa: nessuna lezione si registra da sola.", "Riprendi", "capture.resume"],
  ])("starts the recorder again from here when it is %s", async (_name, edit, sentence, action, method) => {
    const page = await open("default", change(edit));
    expect(screen.getByText(sentence)).toBeTruthy();
    expect(screen.queryByText(/^Le lezioni in programma si registrano/)).toBeNull();
    await page.user.click(screen.getByRole("button", { name: action }));
    await waitFor(() => expect(page.said()).toEqual(["Le lezioni in programma si registrano da sole."]));
    expect(page.asked(method)).toHaveLength(1);
  });

  it("says that they are recorded, and nothing more when all is well", async () => {
    await open("default");
    expect(screen.getByText("Le lezioni in programma si registrano da sole.")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("names the flags of the exceptions", async () => {
    await open("workspace");
    expect(screen.getByText("Le lezioni in programma si registrano da sole, tranne quelle con «Sovrapposizione».")).toBeTruthy();
  });

  it("leads to the lesson, to change a number used twice", async () => {
    const page = await open(
      "default",
      change(({ events }) => {
        for (const event of events) if (event.id === "uni-timetable:MICRO-L05" || event.id === "uni-timetable:MICRO-L06") Object.assign(event, { eligibility: "CONFLICT", reasonCode: "SCHEDULE_CONFLICT", lessonNumber: 5 });
      }),
    );
    await page.user.click(screen.getByRole("button", { name: /^Microeconomics, Lezione 5, Giovedì/ }));
    expect(within(panel()).getByText("Per ora non si registra: un'altra lezione del corso ha lo stesso numero.")).toBeTruthy();
    expect(within(panel()).getByText("Microeconomics, Lunedì 30 novembre")).toBeTruthy();
    expect(within(panel()).getByRole("link", { name: "Cambia il numero" }).getAttribute("href")).toMatch(/^#\/lessons\//);
    expect(within(panel()).queryByRole("button", { name: "Registra questa" })).toBeNull();
  });

  it("says why a lesson in a clash was missed", async () => {
    const page = await open(
      "default",
      change(({ events }) => {
        for (const event of events) if (event.id === "uni-timetable:MICRO-L05") Object.assign(event, { eligibility: "CONFLICT", reasonCode: "SCHEDULE_CONFLICT", startsAt: "2026-11-26T07:00:00Z", endsAt: "2026-11-26T08:00:00Z" });
      }),
    );
    await page.user.click(screen.getByRole("button", { name: /^Microeconomics, Lezione 5, / }));
    expect(within(panel()).getByText(/^Non è stata registrata perché un'altra lezione era alla stessa ora/)).toBeTruthy();
    expect(within(panel()).queryByRole("button", { name: "Registra questa" })).toBeNull();
  });

  it("offers no switch for a lesson its calendar cancelled", async () => {
    const page = await open(
      "default",
      change(({ events }) => {
        for (const event of events) if (event.id === "uni-timetable:MICRO-L05") Object.assign(event, { eligibility: "CANCELLED", reasonCode: "CALENDAR_CANCELLED" });
      }),
    );
    await page.user.click(screen.getByRole("button", { name: /^Microeconomics, Lezione 5, .*Non si registra$/ }));
    expect(within(panel()).getByText("Non si registra: è annullata nel suo calendario.")).toBeTruthy();
    expect(within(panel()).queryByRole("button", { name: /registra/i })).toBeNull();
  });
});

describe("changing a lesson", () => {
  const edit = async (change: (user: Awaited<ReturnType<typeof open>>["user"], dialog: HTMLElement) => Promise<void>) => {
    const page = await open("default");
    await page.user.click(screen.getByRole("button", { name: /^Microeconomics, Lezione 5, / }));
    await page.user.click(within(panel()).getByRole("button", { name: "Modifica orario" }));
    const dialog = screen.getByRole("dialog", { name: "Modifica l'orario" });
    await change(page.user, dialog);
    await page.user.click(within(dialog).getByRole("button", { name: "Salva l'orario" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Modifica l'orario" })).toBeNull());
    return page.asked("capture.editLesson");
  };

  it("sends the new name alone, so that its time still follows the calendar", async () => {
    const sent = await edit(async (user, dialog) => {
      const title = within(dialog).getByRole("textbox", { name: /Titolo/ });
      await user.clear(title);
      await user.type(title, "Elasticità");
    });
    expect(sent).toEqual([{ event: "uni-timetable:MICRO-L05", patch: { title: "Elasticità" } }]);
  });

  it("sends the new time alone, start and end together", async () => {
    const sent = await edit((_user, dialog) => Promise.resolve(void fireEvent.change(within(dialog).getByLabelText(/^Fine/), { target: { value: "23:30" } })));
    expect(sent).toEqual([{ event: "uni-timetable:MICRO-L05", patch: { startsAt: "2026-11-26T10:00:00Z", endsAt: "2026-11-26T22:30:00Z", timezone: "Europe/Rome" } }]);
  });

  it("sends nothing when nothing changed", async () => {
    expect(await edit(() => Promise.resolve())).toEqual([]);
  });
});

describe("the calendars themselves", () => {
  it("names the one that no longer refreshes and leads to its settings", async () => {
    const page = await open("workspace");
    expect(screen.getByText("«Seminars» non si aggiorna da venerdì 20 novembre: qui possono mancare lezioni o cambi di orario.")).toBeTruthy();
    await page.user.click(screen.getByRole("button", { name: "Vedi perché" }));
    expect(page.app.store.getState().ui.route).toEqual({ name: "settings", section: "calendars" });
  });

  it("asks for the first one", async () => {
    const page = await open(
      "default",
      { fixtures: dashboardWith((dashboard) => Object.assign(dashboard, { sources: [], events: [] })) },
    );
    expect(screen.getByText("Nessun calendario collegato.")).toBeTruthy();
    // Nothing to move through, and nothing to refresh.
    expect(screen.queryByRole("button", { name: /^(Oggi|Aggiorna|Settimana successiva)$/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Programma una lezione" })).toBeTruthy();
    await page.user.click(screen.getByRole("button", { name: "Collega un calendario" }));
    expect(page.app.store.getState().ui.route).toEqual({ name: "settings", section: "calendars" });
  });

  it("names a time zone only where a lesson has another", async () => {
    await open("default");
    expect(screen.queryByText(/Europe\/Rome/)).toBeNull();
  });
});
