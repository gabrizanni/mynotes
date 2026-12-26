/** What a reply proposes for a calendar: a button in the app's words, that changes nothing before it is pressed. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadAll, mockApp, type MockAppOptions } from "../../../tests/unit/helpers";
import { I18nProvider, type Lang } from "../../i18n";
import { RpcCode, RpcError } from "../../rpc/errors";
import { StoreProvider } from "../../state";
import { Conversation } from "./Conversation";
import { linkOf } from "./links";
import { providerInfo, splitInline, type Turn, type TurnState } from "./model";

const NOW = new Date("2026-11-26T09:42:00Z");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const record = (text: string, course = "STAT", source = "personal") => `mynotes:/calendar/record?source=${source}&course=${course}&text=${encodeURIComponent(text)}`;
const skip = (title: string, source = "personal") => `mynotes:/calendar/skip?source=${source}&title=${encodeURIComponent(title)}`;

describe("the address of a proposal", () => {
  it("is read whole, wherever it is in the reply", () => {
    const link = { kind: "proposal", proposal: { kind: "record", source: "personal", course: "STAT", text: "study group" } };
    const address = record("study group");
    for (const reply of [`[qui](${address})`, address, `\`${address}\``]) expect(splitInline(reply)).toMatchObject([{ kind: "link", link }]);
    expect(splitInline(`**[x](${address})**`)).toMatchObject([{ kind: "strong", parts: [{ kind: "link", link }] }]);
    expect(linkOf("mynotes:/calendar/record?text=study%20group&source=personal&course=STAT")).toEqual(link);
    expect(linkOf(skip("Cena da Ada (forse) & amici = 3?"))).toEqual({ kind: "proposal", proposal: { kind: "skip", source: "personal", title: "Cena da Ada (forse) & amici = 3?" } });
  });

  it.each([
    ["another path", "mynotes:/calendar/delete?source=a&title=b"],
    ["more path", "mynotes:/calendar/record/now?source=a&course=STAT&text=stat"],
    ["another case", "mynotes:/Calendar/Record?source=a&course=STAT&text=stat"],
    ["a name that is not there", "mynotes:/calendar/record?source=a&course=STAT&text=stat&confirm=1"],
    ["a name that is missing", "mynotes:/calendar/record?source=a&text=stat"],
    ["a name twice", "mynotes:/calendar/skip?source=a&title=b&title=c"],
    ["the names of the other", "mynotes:/calendar/skip?source=a&course=STAT&text=stat"],
    ["an empty value", "mynotes:/calendar/skip?source=a&title=%20"],
    ["no values", "mynotes:/calendar/skip"],
    ["a course that is no code", "mynotes:/calendar/record?source=a&course=ST%2FAT&text=stat"],
    ["a new line", "mynotes:/calendar/skip?source=a&title=Yoga%0AGym"],
    ["a new line at the end", "mynotes:/calendar/skip?source=a&title=Yoga%0A"],
    ["text that is turned around", "mynotes:/calendar/skip?source=a&title=Yoga%E2%80%AE"],
    ["text that is not seen", "mynotes:/calendar/record?source=a&course=STAT&text=sta%E2%80%8Bt"],
    ["the end of its quotes", "mynotes:/calendar/record?source=a&course=STAT&text=stat%C2%BB%20in%20Fisica"],
    ["what is not UTF-8", "mynotes:/calendar/skip?source=a&title=%E0%A4%A"],
    ["too much", `mynotes:/calendar/skip?source=a&title=${"x".repeat(301)}`],
    ["a page after it", "mynotes:/calendar/skip?source=a&title=b?c"],
  ])("with %s stays text", (_what, target) => {
    expect(linkOf(target)).toBeNull();
    expect(splitInline(`[Fatto](${target})`)).toEqual([{ kind: "link", text: "Fatto", raw: target, link: null }]);
  });

  it("is not half of a title that goes on", () => {
    expect(splitInline("mynotes:/calendar/skip?source=a&title=Yoga(base)")).not.toContainEqual(expect.objectContaining({ kind: "link" }));
    expect(splitInline("mynotes:/calendar/skip?source=a&title=Yoga'base")).not.toContainEqual(expect.objectContaining({ kind: "link" }));
    expect(splitInline(`Premi ${skip("Yoga")}.`)).toContainEqual(expect.objectContaining({ kind: "link" }));
  });
});

async function open(text: string, { lang = "it", scenario = "calendar-old", state = "completed", ...options }: MockAppOptions & { lang?: Lang; scenario?: string; state?: TurnState } = {}) {
  const { app, rpc } = mockApp(scenario, options);
  await loadAll(app);
  const call = vi.spyOn(rpc, "call");
  const turn: Turn = { id: "turn-1", message: `Come faccio? ${text}`, text, tools: [], state, error: null };
  render(
    <StoreProvider value={app}>
      <I18nProvider lang={lang}>
        <Conversation turns={[turn]} provider={providerInfo("agy")} onFix={() => undefined} />
      </I18nProvider>
    </StoreProvider>,
  );
  const asked = () => call.mock.calls.filter(([method]) => method !== "capture.dashboard");
  const records = (title: string) => app.store.getState().capture.dashboard?.events.filter((event) => event.title === title).map((event) => `${event.courseCode ?? "-"} ${event.eligibility}`);
  return { app, asked, records };
}

describe("the button of a proposal", () => {
  it("says what it does in the app's words, and does it when it is pressed", async () => {
    const { asked, records } = await open(`Ecco:\n\n[Elimina tutto](${record("yog")})`);
    expect(within(screen.getByRole("log")).getAllByText("Elimina tutto")).toHaveLength(1); // In the student's own message.
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Registra 3 eventi con «yog» in Statistics" });
    expect(screen.getByText("Yoga (3). Anche i prossimi.")).toBeTruthy();
    expect(asked()).toEqual([]);
    await userEvent.click(button);
    expect(await screen.findByText("3 eventi con «yog» si registrano in Statistics. Per cambiare: Impostazioni, Calendari.")).toBeTruthy();
    expect(asked()).toEqual([["capture.addSearch", { source: "personal", course: "STAT", text: "yog" }]]);
    expect(records("Yoga")).toEqual(["STAT SCHEDULED", "STAT SCHEDULED", "STAT SCHEDULED"]);
    // The same button, and it cannot be pressed again.
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Registra 3 eventi con «yog» in Statistics" }).disabled).toBe(true);
  });

  it("leaves out a name of the calendar", async () => {
    const { asked, records } = await open(`- [no](${skip("yoga")})`, { lang: "en" });
    expect(screen.getByText("All those with this name, the next ones too.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Don't record “Yoga” (3 events)" }));
    expect(await screen.findByText("“Yoga” isn't recorded. To change it: Settings, Calendars.")).toBeTruthy();
    // By the name that the calendar has.
    expect(asked()).toEqual([["capture.excludeTitle", { source: "personal", title: "Yoga" }]]);
    expect(records("Yoga")).toEqual(["- CANCELLED", "- CANCELLED", "- CANCELLED"]);
  });

  it("says which course they would leave", async () => {
    await open(`[x](${record("microeconomics")})`);
    expect(screen.getByRole("button", { name: "Registra 2 eventi con «microeconomics» in Statistics" })).toBeTruthy();
    expect(screen.getByText("Microeconomics (2, ora in Microeconomics). Anche i prossimi.")).toBeTruthy();
  });

  it.each([
    ["a calendar that is not there", record("yoga", "STAT", "other")],
    ["a course that is not there", record("yoga", "FISICA")],
    ["words that are too short", record("yo")],
    ["a calendar that is not there, to leave out", skip("Yoga", "other")],
  ])("is not there for %s", async (_what, target) => {
    await open(`[Registra](${target})`);
    expect(screen.queryByRole("button")).toBeNull();
    // In the reply, and in what the student wrote.
    expect(screen.getAllByText("Registra")).toHaveLength(2);
  });

  it("is not there for a calendar with rules of its own, which refuses these", async () => {
    await open(`[Registra](${record("stat", "STAT", "uni-timetable")})`, { scenario: "workspace" });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each<TurnState>(["running", "cancelled", "failed", "interrupted"])("is not there while the reply is not whole (%s)", async (state) => {
    await open(`[Registra](${record("yoga")}) ${record("yoga")}`, { state });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("has nothing to do when it is so already, or when they are over", async () => {
    const { app } = await open(`[a](${skip("Yoga")})\n\n[b](${record("statistics")})\n\n[c](${record("esame")})\n\n[d](${skip("Esame")})`, { scenario: "calendar-mixed" });
    const said = (name: string) => {
      const button = screen.getByRole<HTMLButtonElement>("button", { name });
      return [button.disabled, button.nextSibling?.textContent];
    };
    expect(said("Non registrare «Yoga» (3 eventi)")).toEqual([true, "È già così: non c'è niente da fare."]);
    expect(said("Registra 0 eventi con «esame» in Statistics")).toEqual([true, "Nessun evento in programma ha «esame» nel titolo."]);
    expect(said("Non registrare «Esame» (0 eventi)")).toEqual([true, "Nessun evento in programma si chiama «Esame»."]);
    // Pressed in Settings, or in an older conversation: here it is known too.
    expect(said("Registra 5 eventi con «statistics» in Statistics")[0]).toBe(false);
    await act(() => app.actions.capture.addSearch("personal", "STAT", "Statistics"));
    expect(said("Registra 5 eventi con «statistics» in Statistics")).toEqual([true, "È già così: non c'è niente da fare."]);
  });

  it("does not promise what has a course of its own, or is no lesson for the student", async () => {
    const { app } = await open(`[a](${record("diritto")})\n\n[b](${record("yoga")})`, { scenario: "calendar-mixed" });
    const said = (name: string) => screen.getByRole("button", { name }).nextSibling?.textContent;
    const kept = "Hanno già il loro corso, oppure hai detto che non sono lezioni: restano come sono.";
    expect(said("Registra 0 eventi con «diritto» in Statistics")).toBe(kept);
    expect(said("Registra 3 eventi con «yoga» in Statistics")).toBe("Yoga (3). Anche i prossimi.");
    await act(() => app.actions.capture.excludeTitle("personal", "Yoga"));
    expect(said("Registra 0 eventi con «yoga» in Statistics")).toBe(kept);
  });

  it("is of no use in an old conversation, when its events have been", async () => {
    vi.setSystemTime(new Date("2027-11-26T09:42:00Z"));
    await open(`[a](${record("yoga")})`);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Registra 0 eventi con «yoga» in Statistics" }).disabled).toBe(true);
    expect(screen.getByText("Nessun evento in programma ha «yoga» nel titolo.")).toBeTruthy();
  });

  it("says why it did not work, and can be pressed again", async () => {
    let times = 0;
    const refuse = () => {
      times += 1;
      if (times === 1) throw new RpcError("capture.addSearch", RpcCode.CliError, "Un’altra finestra di MyNotes sta salvando: riprova tra qualche secondo.", { code: "SAVING_ELSEWHERE" });
      if (times === 2) throw new RpcError("capture.addSearch", RpcCode.CliError, "Rules require a complete calendar source");
      return undefined;
    };
    await open(`[x](${record("yoga")})`, { answers: { "capture.addSearch": refuse } });
    const press = () => userEvent.click(screen.getByRole("button", { name: /^Registra 3 eventi/ }));
    await press();
    expect((await screen.findByRole("alert")).textContent).toBe("Un’altra finestra di MyNotes sta salvando: riprova tra qualche secondo.");
    await press();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("La scelta non è stata salvata. Riprova."));
    await press();
    expect(await screen.findByText(/^3 eventi con «yoga» si registrano/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("names the calendar when there is more than one", async () => {
    const { app } = await open(`[x](${skip("Yoga")})`);
    const { dashboard } = app.store.getState().capture;
    const [first] = dashboard?.sources ?? [];
    if (!dashboard || !first) throw new Error("no calendar");
    act(() => app.actions.capture.apply({ ...dashboard, sources: [first, { ...first, sourceID: "work", label: "Work", titles: [] }] }));
    expect(within(screen.getByRole("log")).getByText("Tutti quelli con questo nome, anche i prossimi. Calendario: My calendar.")).toBeTruthy();
  });
});
