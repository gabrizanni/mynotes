/** The lesson page and its menu, against the ids, dates and requests of the real engine. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadAll, mockApp } from "../../../tests/unit/helpers";
import { I18nProvider } from "../../i18n";
import type { LibraryLesson } from "../../rpc";
import { StoreProvider } from "../../state";
import { LessonPage } from "./index";

const NOW = "2026-11-26T09:42:00Z";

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

type EditAnswer = () => Promise<{ exitCode: number; data: Record<string, unknown> }>;

/** `answerEdit` stands in for `library.editLesson`; every other call reaches the mock. */
async function openLesson(pageId: string | ((lessons: LibraryLesson[]) => string), scenario = "generate", answerEdit?: EditAnswer) {
  const { app, rpc } = mockApp(scenario, { now: new Date(NOW) });
  await loadAll(app);
  const lessons = () => app.store.getState().library.library?.lessons ?? [];
  const id = typeof pageId === "string" ? pageId : pageId(lessons());
  const real = rpc.call.bind(rpc);
  const call = vi.spyOn(rpc, "call").mockImplementation(((method, ...rest) =>
    answerEdit && method === "library.editLesson" ? answerEdit() : real(method, ...rest)));
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <LessonPage route={{ name: "lesson", id }} />
      </I18nProvider>
    </StoreProvider>,
  );
  const find = (course: string, number: number) => {
    const row = lessons().find((lesson) => lesson.course === course && lesson.number === number);
    if (!row) throw new Error(`no ${course} ${number} in the library`);
    return row;
  };
  const sent = (method: string) => call.mock.calls.filter(([name]) => name === method).map(([, params]) => params);
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const menu = async (item: string) => {
    await user.click(screen.getByRole("button", { name: "Lesson actions" }));
    await user.click(screen.getByRole("menuitem", { name: item }));
    return screen.getByRole(item === "Remove lesson" ? "alertdialog" : "dialog");
  };
  return { app, rpc, user, find, sent, menu };
}

const registryIdOf = (course: string, number: number) => (lessons: LibraryLesson[]) => lessons.find((row) => row.course === course && row.number === number)?.id ?? "";

describe("lesson identity", () => {
  it.each([
    ["the lecture id", "STAT-L07"],
    ["the registry id", registryIdOf("STAT", 7)],
  ])("opens the same lesson by %s", async (_name, id) => {
    const { sent } = await openLesson(id);
    expect(screen.getByRole("heading", { level: 1, name: "Lesson 7" })).toBeTruthy();
    expect(screen.getByText(/^Thursday .*26/)).toBeTruthy();
    await waitFor(() => expect(sent("library.transcript")).toEqual([{ lectureId: "STAT-L07" }]));
  });

  it("transcribes the chosen recording with the lecture id alone", async () => {
    const { user, sent } = await openLesson(registryIdOf("CORPFIN", 2), "course");
    await user.click(screen.getByRole("button", { name: "Transcribe this recording" }));
    await waitFor(() => expect(sent("transcription.run")).toEqual([{ lectureId: "CORPFIN-L02" }]));
    expect(sent("library.preferAudio")).toHaveLength(1);
  });
});

describe("Edit lesson", () => {
  it("previews, saves the same patch with the token and shows the new title and day", async () => {
    const { user, find, sent, menu } = await openLesson("STAT-L07");
    const { id, title } = find("STAT", 7);
    const dialog = await menu("Edit lesson");
    const name = within(dialog).getByRole<HTMLInputElement>("textbox", { name: "Title" });
    const day = within(dialog).getByLabelText<HTMLInputElement>("Date");
    expect([name.value, day.value]).toEqual([title, "2026-11-26"]);

    await user.clear(name);
    await user.type(name, "Sampling and estimators");
    await user.clear(day);
    await user.type(day, "2026-11-27");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const patch = { title: "Sampling and estimators", date: "2026-11-27T08:00:00Z", end: "2026-11-27T09:30:00Z" };
    const [preview, save, ...more] = sent("library.editLesson");
    expect(preview).toEqual({ edit: { action: "update", id, patch, preview: true } });
    expect(save).toMatchObject({ edit: { action: "update", id, patch } });
    expect(save).toHaveProperty("edit.token");
    expect(more).toEqual([]);
    expect(find("STAT", 7)).toMatchObject({ title: "Sampling and estimators", date: "2026-11-27T08:00:00Z" });
    expect(screen.getByText("Sampling and estimators")).toBeTruthy();
    expect(screen.getByText(/^Friday .*27/)).toBeTruthy();
  });

  it("asks nothing of the engine when nothing changed", async () => {
    const { user, sent, menu } = await openLesson("STAT-L07");
    await user.click(within(await menu("Edit lesson")).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent("library.editLesson")).toEqual([]);
  });

  it("shows the files it can rename and renames only the chosen ones", async () => {
    const renames = [
      { kind: "audio", path: "/srv/rec/lecture.m4a", target: "/srv/rec/STAT-L07-1.m4a" },
      { kind: "text", path: "/srv/txt/lecture.txt", target: "/srv/txt/STAT-L07-1.txt" },
    ];
    const { user, find, sent, menu } = await openLesson("STAT-L07", "generate", () => Promise.resolve({ exitCode: 0, data: { status: "OK", token: "t1", affected: [], renames } }));
    const { id } = find("STAT", 7);
    const dialog = await menu("Edit lesson");
    const name = within(dialog).getByRole("textbox", { name: "Title" });
    await user.clear(name);
    await user.type(name, "Estimators");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    const transcript = await within(dialog).findByRole("switch", { name: /STAT-L07-1\.txt/ });
    expect(within(dialog).getByRole("switch", { name: /STAT-L07-1\.m4a/ }).getAttribute("aria-checked")).toBe("false");
    expect(sent("library.editLesson")).toHaveLength(1);
    await user.click(transcript);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent("library.editLesson")[1]).toEqual({ edit: { action: "update", id, patch: { title: "Estimators" }, token: "t1", rename_paths: ["/srv/txt/lecture.txt"] } });
  });

  it("saves a new day at once, even when the engine proposes renames", async () => {
    const renames = [{ kind: "audio", path: "/srv/rec/lecture.m4a", target: "/srv/rec/STAT-L07-1.m4a" }];
    const { user, sent, menu } = await openLesson("STAT-L07", "generate", () => Promise.resolve({ exitCode: 0, data: { status: "OK", token: "t1", affected: [], renames } }));
    const dialog = await menu("Edit lesson");
    const day = within(dialog).getByLabelText("Date");
    await user.clear(day);
    await user.type(day, "2026-11-27");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent("library.editLesson")).toHaveLength(2);
    expect(sent("library.editLesson")[1]).not.toHaveProperty("edit.rename_paths");
  });

  it("keeps the dialog and what was typed when the engine refuses", async () => {
    const { user, menu } = await openLesson("STAT-L07", "generate", () => Promise.reject(new Error("Lezione in uso")));
    const dialog = await menu("Edit lesson");
    const name = within(dialog).getByRole<HTMLInputElement>("textbox", { name: "Title" });
    await user.type(name, " II");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(/couldn't be saved/);
    expect(name.value).toMatch(/ II$/);
  });
});

describe("Remove and menu", () => {
  it("hides the registry row", async () => {
    const { user, find, sent, menu } = await openLesson("STAT-L07");
    const { id } = find("STAT", 7);
    const dialog = await menu("Remove lesson");
    await user.click(within(dialog).getByRole("button", { name: "Remove lesson" }));
    await waitFor(() => expect(sent("library.editLesson")).toEqual([{ edit: { action: "hide", id } }]));
    await waitFor(() => expect(find("STAT", 7).hidden).toBe(true));
  });

  it("undoes the removal from the notice", async () => {
    const { app, user, find, sent, menu } = await openLesson("STAT-L07");
    const { id } = find("STAT", 7);
    await user.click(within(await menu("Remove lesson")).getByRole("button", { name: "Remove lesson" }));
    await waitFor(() => expect(app.store.getState().ui.toasts.at(-1)?.action?.label).toBe("Undo"));
    act(() => app.store.getState().ui.toasts.at(-1)?.action?.run());
    await waitFor(() => expect(find("STAT", 7).hidden).toBe(false));
    expect(sent("library.editLesson").at(-1)).toEqual({ edit: { action: "restore", id } });
    await waitFor(() => expect(app.store.getState().ui.toasts.at(-1)?.message).toBe("Lesson restored."));
  });

  it("offers only what works: no TXT, and no edit for a lesson only the calendar knows", async () => {
    const { user } = await openLesson("STAT-L08", "default");
    await user.click(screen.getByRole("button", { name: "Lesson actions" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Link recording"]);
  });
});

describe("a removed lesson", () => {
  /** Opens STAT-L07 after it was removed, by its own registry id. */
  async function openRemoved() {
    const page = await openLesson(registryIdOf("STAT", 7));
    const { id } = page.find("STAT", 7);
    const edit = async (change: Parameters<typeof page.rpc.call<"library.editLesson">>[1]) => {
      await page.rpc.call("library.editLesson", change);
      await act(() => page.app.actions.library.refresh());
    };
    await edit({ edit: { action: "hide", id } });
    return { ...page, id, edit };
  }

  it("says so and offers to restore it, not changes the engine refuses", async () => {
    const { user, find } = await openRemoved();
    expect(screen.getByText("You removed this lesson.")).toBeTruthy();
    for (const name of ["Lesson actions", "Generate notes"]) expect(screen.queryByRole("button", { name })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Restore lesson" }));
    await waitFor(() => expect(screen.queryByText("You removed this lesson.")).toBeNull());
    expect(find("STAT", 7).hidden).toBe(false);
    expect(screen.getByRole("button", { name: "Lesson actions" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Generate notes" })).toBeTruthy();
  });

  it("says what to do when another lesson took its number, and leads there", async () => {
    const { app, rpc, user, find, id, edit } = await openRemoved();
    const other = find("STAT", 6).id;
    const { data } = await rpc.call("library.editLesson", { edit: { action: "update", id: other, patch: { number: 7 }, preview: true } });
    await edit({ edit: { action: "update", id: other, patch: { number: 7 }, token: data.token } });

    await user.click(screen.getByRole("button", { name: "Restore lesson" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Another lesson of this course is number 7 now, so nothing was restored\. Remove that one first/);
    expect(app.store.getState().library.library?.lessons?.find((lesson) => lesson.id === id)?.hidden).toBe(true);
    await user.click(screen.getByRole("button", { name: "Open that lesson" }));
    expect(app.store.getState().ui.route).toEqual({ name: "lesson", id: other });
  });

  it("keeps the offer when the engine refuses for another reason", async () => {
    const { rpc, user } = await openRemoved();
    vi.spyOn(rpc, "call").mockRejectedValueOnce(new Error("Completa l’eliminazione dei file"));
    await user.click(screen.getByRole("button", { name: "Restore lesson" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't be restored\. Its recordings and transcripts are safe/);
    expect(screen.getByRole("button", { name: "Restore lesson" })).toBeTruthy();
  });
});
