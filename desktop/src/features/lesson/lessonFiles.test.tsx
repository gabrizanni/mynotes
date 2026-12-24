/** The files of a lesson, changed at any time: which text, which parts, which audio. */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { libraryWith, loadAll, mockApp, type LibraryEdit, type MockAppOptions } from "../../../tests/unit/helpers";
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
    await user.click(within(dialog).getByRole("button", { name: "Use this one" }));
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
    expect(within(heard).queryByRole("button", { name: "Move…" })).toBeNull();
    await user.click(within(first).getByRole("button", { name: "Move…" }));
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
