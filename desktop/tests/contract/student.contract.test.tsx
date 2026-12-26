// @vitest-environment jsdom
/**
 * What a student does, from the first page to the course Word, in the real app over a real `mynotes serve`:
 * the pages are clicked, the settings and the Word are read back. In order: each test goes on from the one before.
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { runJob } from "../../src/rpc/jobs";
import type { MethodParams } from "../../src/rpc";
import { refusalCode } from "../../src/rpc/errors";
import { refusalOf } from "../../src/rpc/outcome";
import { buildEnvironment, serveCheckout, writeRecording, type Fixture } from "./engine";
import { equip, readWord, writeWord } from "./machine";
import { dialog, openWindow, shell, type Window } from "./window";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (options: Record<string, unknown>) => dialog(options) }));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<object>()), invoke: (command: string, args?: Record<string, unknown>) => shell(command, args) }));

const STUDIES = "Economia, 2º anno.\nParto da zero in \"statistica\" — l'obiettivo è capire. 🎓";
const COURSE = "Esami scritti -- con esercizi; <il docente> dice \"non a memoria\"\n\n- capitolo 3\n--profondità";
const STYLE = "- Frasi corte, come a un amico.\n- Mai «in conclusione».  Due  spazi.\n\nEsempi con l'IVA al 22% & numeri.";
const WAIT = { timeout: 15_000 };

let fixture: Fixture;
let app: Window;
let home: string;
let word: string;

const paste = async (field: HTMLElement, text: string) => {
  await app.user.click(field);
  await app.user.paste(text);
};
const course = async (name: string) => (await app.rpc.call("config.get")).data.courses?.find((one) => one.name === name);
const jobs = () => Object.values(app.app.store.getState().jobs.byId);
const requests = () => readFileSync(join(fixture.root, "agent-requests"), "utf8").split("\n=====\n").length;
/** The engine has looked at what is on the files page, and the page has said it. */
const checked = async (path: string) => {
  await waitFor(() => expect(app.sent.findLast((call) => call.method === "course.link" && call.params?.path === path && (call.answer ?? call.error))).toBeTruthy(), WAIT);
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
};
const choose = async (path: string) => {
  dialog.mockResolvedValueOnce(path);
  await app.press("Scegli cartella");
  await checked(path);
};
/** To the files of a new course, with the name alone. */
const files = async (name: string) => {
  act(() => app.app.actions.ui.navigate({ name: "courses" }));
  await app.press("Aggiungi corso");
  await app.heading("Aggiungi un corso");
  await paste(screen.getByRole("textbox", { name: /Nome del corso/ }), name);
  await app.press("Continua");
  await app.press(/Usa questo stile/);
  await screen.findByRole("button", { name: "Scegli cartella" }, WAIT);
};

beforeAll(async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", { transformCallback: () => 0, invoke: () => Promise.resolve(0) });
  shell.mockResolvedValue(0);
  fixture = buildEnvironment(serveCheckout());
  equip(fixture);
  home = join(fixture.root, "user-home");
  word = writeWord(fixture, join(home, "Università", "Statistica", "Appunti di Statistica.docx"), "Media e varianza, scritte da me.", "àèìòù “virgolette” 🎓");
  mkdirSync(join(home, "Registrazioni"), { recursive: true });
  ["Statistica - Lezione 03", "Statistica lezione 4", "Microeconomia L02", "registrazione 12"].forEach((name, index) => writeRecording(join(home, "Registrazioni", `${name}.wav`), index + 1));
  app = await openWindow(fixture);
}, 120_000);

afterAll(async () => {
  await app?.close();
});

describe("a student and the real engine", () => {
  it("saves the first setup word for word, with the language chosen before the assistant", async () => {
    await app.user.click(await screen.findByRole("radio", { name: "Italiano" }, WAIT));
    await app.press(/Inizia/);
    await app.heading("Scegli il tuo assistente AI");
    // MyNotes was installed already: the language goes out before there is an assistant.
    await waitFor(() => expect(app.sent.find((call) => call.method === "preferences.saveModels")?.answer).toBeTruthy(), WAIT);
    await app.user.click(screen.getByRole("radio", { name: /^Claude/ }));
    await app.press("Continua");
    await app.heading(/Accedi/);
    await app.press(/Continua|Lo faccio dopo/);
    await app.press(/Continua|Ho capito/);
    await paste(await screen.findByRole("textbox", {}, WAIT), STUDIES);
    await app.press("Continua");
    await paste(await screen.findByRole("textbox", { name: /Nome del corso/ }, WAIT), "Statistica");
    await paste(screen.getByRole("textbox", { name: /Com.è il corso/ }), COURSE);
    await app.press("Continua");
    await screen.findByRole("button", { name: /Usa questo stile/ }, WAIT);
    await paste(screen.getAllByRole("textbox").find((field) => field.tagName === "TEXTAREA")!, STYLE);
    await app.press(/Usa questo stile/);
    await screen.findByRole("button", { name: "Scegli cartella" }, WAIT);
    dialog.mockResolvedValueOnce(join(home, "Registrazioni"));
    await app.user.click(screen.getByRole("radio", { name: /già/ }));
    await app.press(/Scegli la cartella/);
    await screen.findByText("2 da assegnare", {}, WAIT);
    await choose(join(word, ".."));
    await app.press("Continua");
    await app.user.click(await screen.findByRole("radio", { name: /Un Word che ho già/ }, WAIT));
    await app.press("Continua");
    await waitFor(async () => expect((await course("Statistica"))?.files?.handout).toBe(word), WAIT);

    const { data } = await app.rpc.call("config.get");
    const saved = await course("Statistica");
    expect(data.personal?.background).toBe(STUDIES);
    expect(saved?.context).toBe(COURSE);
    expect(saved?.preferences).toMatchObject({ note_instructions: { "style-in-my-words": STYLE } });
    expect(app.sent.filter((call) => call.error)).toEqual([]);
    // The calendar, the microphone, recording by itself: later. Then the last two pages.
    for (const button of [/Salta|dopo|Non ora/, /Salta|dopo|Non ora/, /Salta|dopo|Non ora/, /Fine|Continua/, /Apri/]) {
      const page = window.location.hash;
      await app.press(button);
      await waitFor(() => expect(window.location.hash).not.toBe(page), WAIT);
    }
    await waitFor(() => expect(app.app.store.getState().ui.route.name).toBe("today"), WAIT);
    // Nothing is written in the student's Word before a lesson.
    expect(readWord(fixture, word)).toContain("Media e varianza, scritte da me.");
  }, 90_000);

  it("goes on once a folder that could not be read is put right", async () => {
    const closed = join(home, "Università", "Chiusa");
    mkdirSync(closed);
    await files("Diritto privato");
    chmodSync(closed, 0o000);
    await choose(closed);
    await app.press("Continua");
    await waitFor(() => expect(app.text()).toContain("controlla i permessi della cartella"), WAIT);
    chmodSync(closed, 0o700);
    const asked = app.sent.length;
    await app.press("Continua");
    await waitFor(() => expect(app.sent.slice(asked).some((call) => call.method === "course.link" && call.answer)).toBe(true), WAIT);
    await waitFor(() => expect(app.text()).not.toContain("controlla i permessi della cartella"), WAIT);
    await app.press("Continua");
    await screen.findByRole("radio", { name: /Un Word nuovo/ }, WAIT);
  }, 60_000);

  it("never starts an empty Word where the chosen one was", async () => {
    const mine = writeWord(fixture, join(home, "Università", "Diritto.docx"), "Appunti di diritto.");
    await app.user.click(screen.getByRole("radio", { name: /Un Word che ho già/ }));
    dialog.mockResolvedValueOnce(mine);
    await app.press(/Scegli/);
    await waitFor(() => expect(app.sent.some((call) => call.params?.handoutFile === mine && call.answer)).toBe(true), WAIT);
    rmSync(mine);
    await app.press("Fine");
    expect(await screen.findByText(/«Diritto\.docx» non è più dov'era/, {}, WAIT)).toBeTruthy();
    expect((await course("Diritto privato"))?.files?.handout ?? "").not.toBe(mine);
    writeWord(fixture, mine, "Appunti di diritto.");
    await app.press("Fine");
    await waitFor(async () => expect((await course("Diritto privato"))?.files?.handout).toBe(mine), WAIT);
    await waitFor(() => expect(app.app.store.getState().ui.route.name).toBe("course"), WAIT);
  }, 60_000);

  // The speech engine that `equip` stands in for is the one of the Mac.
  it.skipIf(process.platform !== "darwin")("adds a lesson to the student's Word, and takes it out leaving the file as it was", async () => {
    const before = readFileSync(word);
    act(() => app.app.actions.ui.navigate({ name: "lesson", id: "STATISTICA-L04" }));
    await app.press(/Trascrivi e crea gli appunti/);
    const sheet = await screen.findByRole("dialog", { name: /Appunti per/ }, WAIT);
    await waitFor(() => expect(within(sheet).getByRole<HTMLButtonElement>("button", { name: /crea gli appunti/i }).disabled).toBe(false), WAIT);
    await app.user.click(within(sheet).getByRole("button", { name: /crea gli appunti/i }));
    await waitFor(() => expect(jobs().map((job) => [job.state, job.stop?.message ?? job.refusal])).toEqual([["succeeded", null]]), { timeout: 20_000 });
    const text = readWord(fixture, word);
    expect(text).toContain("àèìòù “virgolette” 🎓\nMYNOTES START STATISTICA-L04");
    expect(text).toContain("La media del campione stima quella della popolazione VOCE2.");

    act(() => app.app.actions.ui.navigate({ name: "course", code: "STATISTICA", tab: "notes" }));
    await app.press(/Annulla l.ultimo aggiornamento/);
    await app.user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: /Ripristina la versione/ }));
    await waitFor(() => expect(app.toasts()).toContain("Aggiornamento annullato. C'è una copia di sicurezza."), WAIT);
    expect(readFileSync(word).equals(before)).toBe(true);
  }, 90_000);

  it("prepares again, at no cost, a preview that the Word outgrew", async () => {
    const saved = (await course("Statistica"))!;
    await app.rpc.call("course.edit", { code: "STATISTICA", course: { ...saved, publication: { ...(saved.publication as object), mode: "review" } } });
    /** The Word that a run left waiting for approval. */
    const candidate = async ({ jobId }: { jobId: string }) => {
      await waitFor(() => expect(jobs().find((job) => job.jobId === jobId)?.candidate).toBeTruthy(), { timeout: 20_000 });
      return jobs().find((job) => job.jobId === jobId)!;
    };
    const written = (lesson: number) => {
      const transcript = join(home, `lezione ${lesson}.txt`);
      writeFileSync(transcript, `La media del campione stima la media della popolazione VOCE${lesson}.\n`);
      return app.rpc.call("lesson.process", { lectureId: `STATISTICA-L0${lesson}`, transcript });
    };
    const first = await candidate(await written(5));
    const second = await candidate(await written(6));
    const publish = (lecture: string, candidate: string) => runJob(app.rpc, "notes.publish", { lecture, candidate });
    await publish("STATISTICA-L05", first.candidate!);
    const refused = await publish("STATISTICA-L06", second.candidate!).catch((error: unknown) => error);
    expect(refusalCode(refused)).toBe("PREVIEW_OUTDATED");

    const asked = requests();
    const again = await candidate(await app.rpc.call("notes.run", { course: "STATISTICA", lessons: "6", resume: second.batchId! }));
    await publish("STATISTICA-L06", again.candidate!);
    expect(requests()).toBe(asked);
    expect(readWord(fixture, word).match(/MYNOTES START \S+/g)).toEqual(["MYNOTES START STATISTICA-L05", "MYNOTES START STATISTICA-L06"]);
  }, 90_000);

  it("keeps out of the Word the notes the student says no to, and gives them back for nothing", async () => {
    const transcript = join(home, "lezione 7.txt");
    writeFileSync(transcript, "La varianza del campione stima la varianza della popolazione VOCE7.\n");
    const { jobId } = await app.rpc.call("lesson.process", { lectureId: "STATISTICA-L07", transcript });
    await waitFor(() => expect(jobs().find((job) => job.jobId === jobId)?.candidate).toBeTruthy(), { timeout: 20_000 });
    const [before, asked] = [readFileSync(word), requests()];
    act(() => app.app.actions.ui.navigate({ name: "lesson", id: "STATISTICA-L07" }));
    await app.user.click(await screen.findByRole("button", { name: "Rivedi gli appunti" }, WAIT));
    await app.user.click(await screen.findByRole("button", { name: "Non aggiungerli" }, WAIT));
    expect(await screen.findByText("Gli appunti sono pronti ma non li hai aggiunti al Word.", undefined, WAIT)).toBeTruthy();
    expect(readFileSync(word).equals(before)).toBe(true);
    // The way back when the app no longer remembers the run: what is saved is not paid again.
    const plan = await app.rpc.call("notes.plan", { course: "STATISTICA", lessons: "7" });
    expect(plan.data.saved_work).toMatchObject([{ lectures: ["STATISTICA-L07"] }]);

    await app.user.click(screen.getByRole("button", { name: "Rileggili" }));
    await app.user.click(await screen.findByRole("button", { name: "Apri l'anteprima" }, WAIT));
    await app.user.click(await screen.findByRole("button", { name: "Approva e aggiorna il Word" }, WAIT));
    await waitFor(() => expect(readWord(fixture, word)).toContain("MYNOTES START STATISTICA-L07"), { timeout: 30_000 });
    expect(requests()).toBe(asked);
  }, 90_000);

  it("asks for a calendar as the engine takes it, from Settings", async () => {
    act(() => app.app.actions.ui.navigate({ name: "settings", section: "calendars" }));
    // Nothing answers there, on this computer: only the download can fail.
    await paste(await screen.findByRole("textbox", { name: /Link del calendario/ }, WAIT), "https://127.0.0.1:9/lezioni.ics");
    await app.press("Collega");
    const call = await waitFor(() => {
      const last = app.sent.findLast(({ method, answer }) => method === "capture.connect" && answer);
      if (!last) throw new Error("not asked yet");
      return last;
    }, WAIT);
    const { source } = call.params as { source: MethodParams<"capture.connect">["source"] };
    const refused = await runJob(app.rpc, "capture.connect", { source }).catch(refusalOf);
    expect(refused).toMatchObject({ status: "FAILED", code: expect.stringMatching(/^(NETWORK_ERROR|RECORDER_INCOMPATIBLE)$/) as string });
  }, 90_000);
});
