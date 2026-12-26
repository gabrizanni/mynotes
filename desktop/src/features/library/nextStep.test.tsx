/** The details of a lesson in Library: one button, the right one for how far it has come. */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { audioOverText, laterParts, libraryWith, loadAll, mockApp, textMoved, writtenFromText, type LibraryEdit, type MockAppOptions } from "../../../tests/unit/helpers";
import { I18nProvider, type Lang } from "../../i18n";
import { startSync, StoreProvider } from "../../state";
import { LibraryPage } from "./index";

const NOW = "2026-11-26T09:42:00Z";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The library after `edit`, in an app that has written no notes itself, with the details of `row` open. */
async function openRow(row: RegExp, edit: (library: LibraryEdit) => void = () => undefined, { scenario = "workspace", lang = "en", ...options }: Omit<MockAppOptions, "fixtures"> & { scenario?: string; lang?: Lang } = {}) {
  const fixtures = { ...libraryWith(scenario, edit), "job.list": { jobs: [] }, [`job.list@${scenario}`]: { jobs: [] } };
  const { app, rpc } = mockApp(scenario, { now: new Date(NOW), ...options, fixtures });
  await loadAll(app);
  startSync(app);
  const call = vi.spyOn(rpc, "call");
  render(
    <StoreProvider value={app}>
      <I18nProvider lang={lang}>
        <LibraryPage route={{ name: "library", course: null, q: "", unassigned: false }} />
      </I18nProvider>
    </StoreProvider>,
  );
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await user.click(screen.getByRole("button", { name: row }));
  return { app, user, sent: (method: string) => call.mock.calls.filter(([name]) => name === method).map(([, params]) => params) };
}

const details = () => within(screen.getByRole("article"));
const primary = () => screen.getAllByRole("button").filter((button) => button.className.includes("primary")).map((button) => button.textContent);

describe("one button for what comes next", () => {
  it("goes from the recording to the notes in one job, with the sheet of the lesson's page", async () => {
    const { user, sent } = await openRow(/Microeconomics · Lesson 3/, undefined, { simulate: true, stageMs: 60_000 });
    expect(primary()).toEqual(["Transcribe and create the notes"]);
    expect(details().getByRole("link", { name: "Open lesson" })).toBeTruthy();
    await user.click(details().getByRole("button", { name: "Transcribe and create the notes" }));
    const sheet = within(await screen.findByRole("dialog", { name: /Lesson 3.*Microeconomics/ }));
    // What it sends and what it costs, before anything starts.
    expect(await sheet.findByText(/^The audio is transcribed first, and stays on this computer\./)).toBeTruthy();
    expect(sent("lesson.process")).toEqual([]);
    await user.click(sheet.getByRole("button", { name: "Transcribe and create the notes" }));
    await waitFor(() => expect(sent("lesson.process")).toEqual([expect.objectContaining({ lectureId: "MICRO-L03" })]));
    await user.click(sheet.getByRole("button", { name: "Keep working" }));
    expect(primary()).toEqual([]);
    expect(details().getByRole("button", { name: "Show progress" })).toBeTruthy();
  });

  it("only transcribes it, when that is what the student wants", async () => {
    const { user, sent } = await openRow(/Microeconomics · Lesson 3/, undefined, { simulate: true, stageMs: 60_000 });
    await user.click(details().getByRole("button", { name: "Transcribe only" }));
    await waitFor(() => expect(sent("transcription.run")).toEqual([{ lectureId: "MICRO-L03" }]));
    expect(sent("lesson.process")).toEqual([]);
    expect(await details().findByText("MyNotes is transcribing it: then you can create the notes.")).toBeTruthy();
  });

  it("offers the same after an attempt that was only stopped", async () => {
    await openRow(/Microeconomics · Lesson 3/, ({ recording }) => Object.assign(recording("rmicro03c41d"), { transcription_status: "INTERRUPTED" }));
    expect(primary()).toEqual(["Transcribe and create the notes"]);
    expect(details().getByRole("button", { name: "Transcribe again" })).toBeTruthy();
  });

  it("creates the notes of a lesson with its transcript, right here", async () => {
    const { user } = await openRow(/Statistics · Lesson 5/);
    expect(primary()).toEqual(["Generate notes"]);
    await user.click(details().getByRole("button", { name: "Generate notes" }));
    expect(await screen.findByRole("dialog", { name: /Lesson 5.*Statistics/ })).toBeTruthy();
  });

  it("opens the Word of a lesson with its notes", async () => {
    await openRow(/Statistics · Lesson 12/, ({ lessons }) => lessons.push(writtenFromText("STAT", 12)));
    expect(primary()).toEqual(["Open in Word"]);
  });

  it("writes them again when the files changed since", async () => {
    await openRow(/Statistics · Lesson 5/, ({ lesson }) => Object.assign(lesson("STAT", 5), { in_course_word: true, notes_updated_at: "2026-11-25T09:30:12Z", course_word: "/srv/Words/STAT.docx", notes_outdated: { reason: "Cambiata", files: [{ role: "transcript", name: "a.txt", change: "changed" }] } }));
    expect(primary()).toEqual(["Update the notes…"]);
    expect(details().getByText("The notes in the Word were written before the files of this lesson changed (a.txt).")).toBeTruthy();
  });

  it("puts back a Word that is gone", async () => {
    await openRow(/Statistics · Lesson 5/, ({ lesson }) => Object.assign(lesson("STAT", 5), { in_course_word: true, notes_updated_at: "2026-11-25T09:30:12Z", course_word: null, can_restore_word: true }));
    expect(primary()).toHaveLength(1);
    expect(details().getByRole("button", { name: /Word/ }).className).toContain("primary");
  });

  it("gives a number to a lesson that has none, which the notes need", async () => {
    const { user } = await openRow(/^Extra session/, ({ lesson }) => Object.assign(lesson("STAT", 6), { number: null, title: "Extra session" }));
    expect(primary()).toEqual(["Give the lesson a number"]);
    await user.click(details().getByRole("button", { name: "Give the lesson a number" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("adds the recording of a past lesson that has none", async () => {
    const { user } = await openRow(/Statistics · Lesson 5/, ({ lesson }) => Object.assign(lesson("STAT", 5), { transcript_ids: [] }));
    expect(primary()).toEqual(["Add the recording"]);
    await user.click(details().getByRole("button", { name: "Add the recording" }));
    expect(screen.getByRole("dialog", { name: "Add audio or a transcript" })).toBeTruthy();
  });

  it("sends to the lesson's page only for what needs it, and says why", async () => {
    const { app, user } = await openRow(/Microeconomics · Lesson 3/, ({ recording }) => Object.assign(recording("rmicro03c41d"), { audio_available: false, can_transcribe: false, actions: ["download"] }));
    expect(details().getByText("The audio is only in the cloud: download it to transcribe it.")).toBeTruthy();
    expect(primary()).toEqual(["Open lesson"]);
    expect(details().queryByRole("link")).toBeNull();
    await user.click(details().getByRole("button", { name: "Open lesson" }));
    expect(app.store.getState().ui.route).toMatchObject({ name: "lesson" });
  });

  it("says that a file just copied is still being saved, not that the student has to do something", async () => {
    await openRow(/Microeconomics · Lesson 3/, ({ recording }) => Object.assign(recording("rmicro03c41d"), { transcription_status: "WAITING", can_transcribe: false, blocking_reasons: [{ code: "AUDIO_NOT_FINAL", message: "…" }] }));
    expect(details().getByText("The audio is still being saved: wait for it to finish.")).toBeTruthy();
    expect(details().queryByText(/needs you/)).toBeNull();
  });

  it("says that the notes do not use an audio added since, and has it transcribed right here", async () => {
    const { user, sent } = await openRow(/Statistics · Lesson 7/, audioOverText(), { scenario: "generate" });
    expect(details().getByText(/^The notes don't use “Lecture\.m4a”: it isn't transcribed yet\./)).toBeTruthy();
    // The notes are still there to open.
    expect(primary()).toEqual(["Open in Word"]);
    await user.click(details().getByRole("button", { name: "Transcribe" }));
    await waitFor(() => expect(sent("queue.enqueue")).toEqual([{ readyRecordings: ["rnew07"] }]));
  });

  it("says the same of a part added later, and of one that is only in the cloud", async () => {
    await openRow(/Statistics · Lesson 7/, laterParts({ id: "part 2" }, { id: "part 3", audio_available: false, can_transcribe: false, actions: ["download"] }), { scenario: "generate" });
    expect(details().getByText(/^The notes don't use “part 2\.m4a”: it isn't transcribed yet\./)).toBeTruthy();
    expect(details().getByText("The notes don't use “part 3.m4a”: the audio is only in the cloud. Open the lesson and download it to transcribe it.")).toBeTruthy();
  });

  it("says why notes without their text are to be written again, and adds the right one", async () => {
    const { user } = await openRow(/Statistics · Lezione 7.*Da aggiornare/, textMoved, { scenario: "generate", lang: "it" });
    expect(details().getByText(/^Gli appunti nel Word sono scritti da un testo che ora è della lezione 2 di MICRO\./)).toBeTruthy();
    expect(details().getByRole("button", { name: "Apri in Word" })).toBeTruthy();
    expect(primary()).toEqual(["Aggiungi audio o trascrizione"]);
    await user.click(details().getByRole("button", { name: "Aggiungi audio o trascrizione" }));
    expect(screen.getByRole("dialog", { name: "Aggiungi audio o trascrizione" })).toBeTruthy();
  });

  it("asks for nothing while MyNotes is at work", async () => {
    await openRow(/Statistics · Lesson 7/);
    expect(primary()).toEqual([]);
    expect(details().getByText("MyNotes is transcribing it: then you can create the notes.")).toBeTruthy();
  });
});
