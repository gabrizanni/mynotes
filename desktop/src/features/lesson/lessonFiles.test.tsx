/** The files of a lesson, changed at any time: which text, which parts, which audio. */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { audioOverText, laterParts, libraryWith, loadAll, mockApp, type LibraryEdit, type MockAppOptions } from "../../../tests/unit/helpers";
import { I18nProvider } from "../../i18n";
import type { LibraryRecording, LibraryTranscript } from "../../rpc";
import { StoreProvider } from "../../state";
import { LessonPage } from "./index";
import { usedTranscript } from "./model";

const text = (id: string, name: string, more: Partial<LibraryTranscript> = {}): LibraryTranscript => ({ id, path: `/srv/Trascrizioni/STAT/${name}.txt`, title: name, status: "COMPLETED", course_code: "STAT", recording_id: null, created_at: "2026-11-26T10:00:00Z", ...more });

async function open(id: string, edit: (library: LibraryEdit) => void, options: MockAppOptions = {}) {
  const { app, rpc } = mockApp("generate", { ...options, fixtures: libraryWith("generate", edit) });
  await loadAll(app);
  const call = vi.spyOn(rpc, "call");
  const user = userEvent.setup();
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <LessonPage route={{ name: "lesson", id }} />
      </I18nProvider>
    </StoreProvider>,
  );
  const edits = () => call.mock.calls.filter(([method]) => method === "library.editLesson").map(([, params]) => (params as { edit: Record<string, unknown> }).edit);
  const menu = async (item: string) => {
    await user.click(screen.getByRole("button", { name: "Lesson actions" }));
    await user.click(screen.getByRole("menuitem", { name: item }));
    return screen.getByRole("dialog");
  };
  const row = (course: string, number: number) => app.store.getState().library.library?.lessons?.find((lesson) => lesson.course === course && lesson.number === number);
  const toast = () => app.store.getState().ui.toasts.at(-1)?.message;
  return { app, user, call, edits, menu, row, toast };
}

/** STAT-L07 with two texts of the student's own; `chosen` is the one the notes use. */
const twoTexts = (chosen: string | null) => ({ lesson, transcripts }: LibraryEdit) => {
  transcripts.push(text("part10", "Lecture 10 min"), text("part2", "Lecture 2 min"));
  Object.assign(lesson("STAT", 7), { transcript_ids: ["part10", "part2"], recording_ids: [], preferred_transcript: chosen, revision_required: chosen === null });
};

describe("Lesson transcripts", () => {
  it("shows the text in use, and changes it at any time", async () => {
    const { user, edits, menu, row, toast } = await open("STAT-L07", twoTexts("part2"));
    const dialog = await menu("Lesson transcripts");
    const [first, second] = within(dialog).getAllByRole("listitem");
    expect([first?.textContent, second?.textContent]).toEqual([expect.not.stringContaining("used for the notes"), expect.stringContaining("used for the notes")]);
    await user.click(within(dialog).getByRole("button", { name: "Use this one Lecture 10 min.txt" }));
    await waitFor(() => expect(toast()).toBe("The notes will be written from Lecture 10 min.txt."));
    expect(edits()).toEqual([{ action: "prefer-transcript", id: row("STAT", 7)?.id, transcript: "part10" }]);
    expect(within(dialog).getAllByRole("listitem")[0]?.textContent).toContain("used for the notes");
  });

  it("joins the parts in the order the student gives", async () => {
    const { user, edits, row, toast } = await open("STAT-L07", twoTexts(null));
    const card = screen.getByRole("region", { name: "Choose the transcript" });
    await user.click(within(card).getByRole("button", { name: "They are parts of one lesson" }));
    const dialog = screen.getByRole("dialog", { name: "Join them into one text" });
    const names = () => within(dialog).getAllByRole("listitem").map((item) => item.textContent);
    expect(names()).toEqual(["1. Lecture 2 min.txt", "2. Lecture 10 min.txt"]);
    await user.click(within(dialog).getByRole("button", { name: "Move Lecture 10 min.txt up" }));
    expect(names()).toEqual(["1. Lecture 10 min.txt", "2. Lecture 2 min.txt"]);
    await user.click(within(dialog).getByRole("button", { name: "Join in this order" }));
    await waitFor(() => expect(toast()).toMatch(/joined in this order: “Lecture 10 min”, “Lecture 2 min”/));
    expect(edits()).toEqual([{ action: "join-transcripts", id: row("STAT", 7)?.id, transcripts: ["part10", "part2"] }]);
    expect(screen.queryByRole("region", { name: "Choose the transcript" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("gives a text to the lesson it belongs to, not one that follows its audio", async () => {
    const { user, edits, menu, row, toast } = await open("STAT-L07", (library) => {
      twoTexts("part2")(library);
      library.transcripts.push(text("heard", "Recorder", { recording_id: "r-elsewhere" }));
      library.lesson("STAT", 7).transcript_ids.push("heard");
    });
    const target = row("STAT", 6)?.id ?? "";
    const dialog = await menu("Lesson transcripts");
    const [first, , heard] = within(dialog).getAllByRole("listitem");
    if (!first || !heard) throw new Error("three texts expected");
    expect(heard.textContent).toContain("goes with its audio");
    expect(within(heard).queryByRole("button", { name: /^Move…/ })).toBeNull();
    await user.click(within(first).getByRole("button", { name: "Move… Lecture 10 min.txt" }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Move it" }).disabled).toBe(true);
    await user.selectOptions(screen.getByRole("combobox", { name: "The lesson it belongs to" }), target);
    await user.click(screen.getByRole("button", { name: "Move it" }));
    await waitFor(() => expect(toast()).toMatch(/^Lecture 10 min\.txt is now in Statistics · Lesson 6/));
    expect(edits()).toEqual([{ action: "move-transcript", id: row("STAT", 7)?.id, transcript: "part10", target }]);
  });

  it("knows the text in use by the student's choice, or by the audio chosen", () => {
    const [first, second] = [text("a", "A", { recording_id: "r1" }), text("b", "B", { recording_id: "r2" })];
    const lesson = { transcript_ids: ["a", "b"] };
    const recordings = [{ id: "r2", source_selected: true } as LibraryRecording];
    expect(usedTranscript({ ...lesson, preferred_transcript: "b" }, [], [first, second])).toBe("b");
    expect(usedTranscript(lesson, recordings, [first, second])).toBe("b");
    expect(usedTranscript(lesson, [], [first, second])).toBeNull();
    expect(usedTranscript({ transcript_ids: ["a"], preferred_transcript: "gone" }, [], [first])).toBe("a");
  });
});

/** STAT-L07 with two recordings and no transcript; `more` tells one from the other. */
const twoRecordings = (more: readonly [Partial<LibraryRecording>, Partial<LibraryRecording>] = [{}, {}]) => ({ lesson, recording, recordings }: LibraryEdit) => {
  const first = recording("rstat07aa71c2");
  const second = { ...first, id: "rsecond", path: "/srv/Recordings/after the break.m4a", original_name: "after the break.m4a", title: "after the break" };
  recordings.push(second);
  Object.assign(lesson("STAT", 7), { transcript_ids: [], recording_ids: [first.id, second.id] });
  for (const [index, row] of [first, second].entries()) Object.assign(row, { transcription_status: "NOT_STARTED", can_transcribe: true, audio_available: true }, more[index]);
};

describe("Lesson audio", () => {
  it("transcribes every part of a lesson recorded in several files", async () => {
    const { user, call, toast } = await open("STAT-L07", twoRecordings());
    await user.click(screen.getByRole("button", { name: "They are parts: transcribe all" }));
    await waitFor(() => expect(toast()).toMatch(/2/));
    expect(call.mock.calls.filter(([method]) => method === "queue.enqueue").map(([, params]) => params)).toEqual([{ readyRecordings: ["rstat07aa71c2", "rsecond"] }]);
  });

  it("does not ask again which recording, once one was chosen or the other left out", async () => {
    for (const more of [[{ source_selected: false }, { source_selected: true }], [{ source_excluded: true }, {}]] as const) {
      const { user } = await open("STAT-L07", twoRecordings(more));
      expect(screen.queryByRole("region", { name: "Choose which recording to transcribe" })).toBeNull();
      expect(screen.getByRole("button", { name: "Transcribe only" })).toBeTruthy();
      expect(user).toBeTruthy();
      cleanup();
    }
  });

  it("leaves a recording out and takes it back, from the panel or from the page", async () => {
    const { user, call, menu, toast } = await open("STAT-L07", ({ lesson, recording }) => {
      lesson("STAT", 7).transcript_ids = [];
      Object.assign(recording("rstat07aa71c2"), { transcription_status: "NOT_STARTED", can_transcribe: true, audio_available: true });
    });
    const dialog = await menu("Lesson audio");
    await user.click(within(dialog).getByRole("button", { name: "Leave out STAT-L07.m4a" }));
    await waitFor(() => expect(toast()).toMatch(/is left out of this lesson\. The file stays where it is\.$/));
    expect(within(dialog).getByRole("listitem").textContent).toContain("left out");
    await user.click(within(dialog).getAllByRole("button", { name: "Close" }).at(-1) as HTMLElement);

    const card = screen.getByRole("region", { name: "This lesson's audio is left out" });
    expect(screen.queryByRole("button", { name: /^Transcribe/ })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Use again" }));
    expect(await screen.findByRole("button", { name: "Transcribe only" })).toBeTruthy();
    expect(call.mock.calls.map(([method]) => method).filter((method) => /exclude|restore/.test(method))).toEqual(["library.excludeAudio", "library.restoreAudio"]);
  });

  it("does not say that the lesson uses an audio nobody has heard", async () => {
    const { menu } = await open("STAT-L07", audioOverText());
    const alone = await menu("Lesson audio");
    expect(alone.textContent).not.toContain("MyNotes uses this audio");
    expect(within(alone).getByRole("listitem").textContent).toContain("not transcribed yet: the notes don't use it");
    cleanup();
    const { menu: again } = await open("STAT-L07", laterParts({ id: "later" }));
    const states = within(await again("Lesson audio")).getAllByRole("listitem").map((item) => /not transcribed yet/.test(item.textContent ?? ""));
    expect(states).toEqual([false, true]);
  });

  it("shows what follows an audio before it moves it", async () => {
    const { user, edits, menu, row, toast } = await open("STAT-L07", ({ transcripts }) => {
      for (const transcript of transcripts) if (transcript.id === "tstat07") transcript.recording_id = "rstat07aa71c2";
    });
    const target = row("STAT", 6)?.id ?? "";
    const dialog = await menu("Lesson audio");
    await user.click(within(dialog).getByRole("button", { name: "Move… STAT-L07.m4a" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "The lesson it belongs to" }), target);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    const question = await screen.findByRole("dialog", { name: "Move the audio?" });
    expect(question.textContent).toMatch(/goes to Statistics · Lesson 6.*Its transcript goes with it: “/);
    expect(row("STAT", 6)?.recording_ids).not.toContain("rstat07aa71c2");
    await user.click(within(question).getByRole("button", { name: "Move it" }));
    await waitFor(() => expect(toast()).toMatch(/is now in Statistics · Lesson 6/));
    expect(edits()).toEqual([
      { action: "move-audio", recording: "rstat07aa71c2", target, preview: true },
      { action: "move-audio", recording: "rstat07aa71c2", target, token: `mock-rstat07aa71c2-${target}` },
    ]);
    expect(row("STAT", 6)?.recording_ids).toContain("rstat07aa71c2");
  });

  it("adds a recording the collection has already, and says which lesson loses it", async () => {
    const { user, menu, row } = await open("STAT-L07", () => undefined);
    const other = row("STAT", 6)?.recording_ids[0] ?? "";
    expect(other).not.toBe("");
    const dialog = await menu("Lesson audio");
    await user.selectOptions(within(dialog).getByRole("combobox", { name: "Add one from the collection" }), other);
    await user.click(within(dialog).getByRole("button", { name: "Add to this lesson" }));
    expect((await screen.findByRole("dialog", { name: "Move the audio?" })).textContent).toMatch(/goes to Statistics · Lesson 7.*It leaves Statistics · Lesson 6/);
    await user.click(screen.getByRole("button", { name: "Move it" }));
    await waitFor(() => expect(row("STAT", 7)?.recording_ids).toContain(other));
  });

  it("takes an audio out of the lesson, back among the files to sort", async () => {
    const { user, menu, row, toast } = await open("STAT-L07", () => undefined);
    const dialog = await menu("Lesson audio");
    await user.click(within(dialog).getByRole("button", { name: "Move… STAT-L07.m4a" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "The lesson it belongs to" }), "none");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(await screen.findByRole("button", { name: "Take it out" }));
    await waitFor(() => expect(toast()).toMatch(/is in Library, among the files without a course\.$/));
    expect(row("STAT", 7)?.recording_ids).toEqual([]);
  });
});
