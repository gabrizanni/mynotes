/** Library: what a form acts on, where a row leads, and what "Added to" really means. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import dashboard from "../../../tests/fixtures/rpc/capture.dashboard.json";
import config from "../../../tests/fixtures/rpc/config.get.json";
import { libraryWith, loadAll, mockApp, writtenFromText, type MockAppOptions } from "../../../tests/unit/helpers";
import { I18nProvider } from "../../i18n";
import { StoreProvider } from "../../state";
import { LibraryPage } from "./index";

const NOW = "2026-11-26T09:42:00Z";
const IMPORTED = "rimp1119b8e2";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function open(options: MockAppOptions = {}, unassigned = true) {
  const { app, rpc } = mockApp("workspace", { now: new Date(NOW), ...options });
  await loadAll(app);
  const call = vi.spyOn(rpc, "call");
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <LibraryPage route={{ name: "library", course: null, q: "", unassigned }} />
      </I18nProvider>
    </StoreProvider>,
  );
  return {
    app,
    user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }),
    sent: (method: string) => call.mock.calls.filter(([name]) => name === method).map(([, params]) => params),
    toasts: () => app.store.getState().ui.toasts.map((toast) => toast.message),
    rowOf: (recording: string) => app.store.getState().library.library?.lessons?.find((lesson) => lesson.recording_ids.includes(recording)),
    title: () => screen.getByRole("article").querySelector("h2")?.textContent,
  };
}

const add = () => screen.getByRole("button", { name: "Add to course" });
const numberField = () => screen.getByRole<HTMLInputElement>("textbox", { name: /Lesson number/ });

describe("without courses", () => {
  const noCourses = { "config.get": { exitCode: 0, data: { ...config.data, courses: [] } } };

  it("asks for the first one, where the student needs it", async () => {
    const capture = { exitCode: 0, data: { ...dashboard.data, courses: [], events: [] } };
    const { app, user } = await open({ fixtures: { ...noCourses, "capture.dashboard": capture, "capture.dashboard@workspace": capture } });
    const form = screen.getByRole("region", { name: "Choose a course" });
    expect(within(form).queryByRole("combobox")).toBeNull();
    await user.click(within(form).getByRole("button", { name: "Add course" }));
    expect(app.store.getState().ui.route).toEqual({ name: "new-course", step: "course" });
  });

  it("invites to add one when there is nothing at all", async () => {
    const empty = { exitCode: 0, data: { lessons: [], recordings: [], transcripts: [], folder: "/srv" } };
    const capture = { exitCode: 0, data: { ...dashboard.data, courses: [], events: [] } };
    const { app, user } = await open({ fixtures: { ...noCourses, "library.list": empty, "library.list@workspace": empty, "capture.dashboard": capture, "capture.dashboard@workspace": capture } }, false);
    expect(screen.getByText(/^Add your first course/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add course" }));
    expect(app.store.getState().ui.route).toEqual({ name: "new-course", step: "course" });
  });
});

describe("Add to course", () => {
  it("says so once the recording is in the course", async () => {
    const { user, sent, toasts, rowOf } = await open();
    await user.type(numberField(), "9");
    await user.click(add());
    await waitFor(() => expect(toasts()).toEqual(["Added to Statistics."]));
    expect(sent("library.associate")).toEqual([{ recordingId: IMPORTED, course: "STAT", lesson: 9 }]);
    expect(rowOf(IMPORTED)).toMatchObject({ course: "STAT", number: 9 });
  });

  it.each([
    ["is still busy with the recording", { status: "DEFERRED", message: "Termina e salva la registrazione" }, "Not added yet: MyNotes is still recording or transcribing it. Wait for that to finish, then try again."],
    // Today's engine, for imported audio: ASSIGNED, and the lesson stays without a course.
    ["says yes and changes nothing", { status: "ASSIGNED", recordingIDs: [IMPORTED] }, "It wasn't added to Statistics. The recording is safe in Library. Try again later."],
  ])("never says it when the engine %s", async (_name, data, message) => {
    const { user, toasts, rowOf } = await open({ answers: { "library.associate": () => ({ exitCode: 0, data }) } });
    await user.click(add());
    await waitFor(() => expect(toasts()).toEqual([message]));
    expect(rowOf(IMPORTED)?.course).toBeNull();
  });

  it("joins the lesson with that number when it has no audio yet", async () => {
    const { app, user, toasts, rowOf } = await open();
    const lesson5 = app.store.getState().library.library?.lessons?.find((row) => row.course === "STAT" && row.number === 5)?.id;
    await user.type(numberField(), "5");
    await user.click(add());
    await waitFor(() => expect(toasts()).toEqual(["Added to Statistics."]));
    expect(rowOf(IMPORTED)?.id).toBe(lesson5);
  });

  it("says what to do when another lesson has the number", async () => {
    const { user, toasts, rowOf } = await open();
    await user.type(numberField(), "7");
    await user.click(add());
    await waitFor(() => expect(toasts()).toEqual(["Not added: Statistics already has a Lesson 7. Choose another number, or open that lesson and link this recording there."]));
    expect(rowOf(IMPORTED)?.course).toBeNull();
  });

  it("says when the course was kept and the number left out", async () => {
    const [name, after] = Object.entries(libraryWith("workspace", ({ lessons }) => lessons.forEach((row) => row.recording_ids.includes(IMPORTED) && (row.course = "STAT"))))[0] ?? [];
    expect(name).toBe("library.list@workspace");
    let kept = false;
    const answers = {
      "library.associate": () => {
        kept = true;
        return { exitCode: 0, data: { status: "ASSIGNED" } };
      },
      "library.list": () => (kept ? { exitCode: 0, ...(after as object) } : undefined),
    };
    const { user, toasts } = await open({ answers });
    await user.type(numberField(), "7");
    await user.click(add());
    await waitFor(() => expect(toasts()).toEqual(["Added to Statistics without a number: Lesson 7 already exists there."]));
  });

  it("stays on the recording shown while newer ones arrive", async () => {
    const { app, user, sent, title } = await open();
    expect(title()).toBe("Recording 19 Nov 14:02");
    await user.type(numberField(), "12");
    act(() => {
      const library = structuredClone(app.store.getState().library.library);
      const lesson = library?.lessons?.find((row) => row.recording_ids.includes(IMPORTED));
      const recording = library?.recordings.find((row) => row.id === IMPORTED);
      if (!library || !lesson || !recording) throw new Error("fixture changed");
      library.lessons?.push({ ...lesson, id: "lesson-new", title: "Just finished", date: "2026-11-26T09:41:00Z", recording_ids: ["rnew"] });
      library.recordings.push({ ...recording, id: "rnew", title: "Just finished", recorded_at: "2026-11-26T09:41:00Z", created_at: "2026-11-26T09:41:00Z" });
      app.actions.library.apply(library);
    });
    expect(screen.getAllByText("Just finished")).toHaveLength(1); // In the list, not in the details.
    expect([title(), numberField().value]).toEqual(["Recording 19 Nov 14:02", "12"]);
    await user.click(add());
    await waitFor(() => expect(sent("library.associate")).toEqual([{ recordingId: IMPORTED, course: "STAT", lesson: 12 }]));
  });
});

describe("an empty collection", () => {
  it("says so whatever the filters, which are not to blame", async () => {
    await open({ fixtures: libraryWith("workspace", (rows) => { rows.lessons.length = 0; rows.recordings.length = 0; rows.transcripts.length = 0; }) });
    expect(screen.getByText("No recordings yet.")).toBeTruthy();
    expect(screen.queryByText("Nothing matches.")).toBeNull();
  });
});

describe("Open lesson", () => {
  it("leads to the lesson shown, even when another has its number", async () => {
    const fixtures = libraryWith("workspace", ({ lessons, lesson }) => {
      lessons.push({ ...lesson("STAT", 5), id: "lesson-twin", title: "Extra session", date: "2026-11-16T08:00:00Z", transcript_ids: [], event_ids: [] });
    });
    const { user } = await open({ fixtures }, false);
    await user.click(screen.getByRole("button", { name: /16 Nov|Nov 16/ }));
    expect(screen.getByRole("link", { name: "Open lesson" }).getAttribute("href")).toBe("#/lessons/lesson-twin");
  });
});

describe("what a row says and what its details say", () => {
  /** The library after `edit`, in an app that has written no notes itself. */
  const without = (edit: Parameters<typeof libraryWith>[1]) => ({ ...libraryWith("workspace", edit), "job.list": { jobs: [] } });
  const details = () => within(screen.getByRole("article"));

  it("agree on a transcript that has no file of its own", async () => {
    const fixtures = without((library) => {
      library.transcripts.length = 0;
      for (const lesson of library.lessons) lesson.transcript_ids = [];
    });
    const { user } = await open({ fixtures }, false);
    await user.click(screen.getByRole("button", { name: /Statistics · Lesson 6.*Transcribed/ }));
    expect(details().getByText("Transcribed. Open the lesson to read the text.")).toBeTruthy();
    expect(details().queryByText("Not transcribed yet.")).toBeNull();
  });

  it("agree that a lesson written from a text file has its notes, and misses nothing", async () => {
    const { user } = await open({ fixtures: without(({ lessons }) => lessons.push(writtenFromText("STAT", 12))) }, false);
    await user.click(screen.getByRole("button", { name: /Statistics · Lesson 12.*Notes only.*Notes ready/s }));
    expect(details().getByText(/^In the course Word · updated/)).toBeTruthy();
    expect(details().getByRole("button", { name: "Open in Word" })).toBeTruthy();
    expect(screen.getByRole("article").textContent).not.toMatch(/No audio|transcribed|Scheduled|Recordings|Transcripts/i);
  });

  it("agree on notes written in another app, and open their Word", async () => {
    const fixtures = without(({ lesson }) => Object.assign(lesson("STAT", 5), { in_course_word: true, notes_updated_at: "2026-11-26T09:30:12Z", course_word: "/srv/Words/Statistics.docx" }));
    const { user, toasts } = await open({ fixtures }, false);
    await user.click(screen.getByRole("button", { name: /Statistics · Lesson 5.*Notes ready/ }));
    expect(details().getByText(/^In the course Word · updated/)).toBeTruthy();
    await user.click(details().getByRole("button", { name: "Open in Word" }));
    await waitFor(() => expect(toasts()).toEqual([expect.stringContaining("Statistics.docx")]));
  });
});

it("says that a linked folder is on a disk that is not there", async () => {
  const { app } = await open();
  const library = app.store.getState().library.library!;
  act(() => app.actions.library.apply({ ...library, unavailable: [{ folder: "/Volumes/Registratore/Audio", message: "Il disco «Registratore» non è collegato." }] }));
  expect(screen.getByText(/Couldn't open “\/Volumes\/Registratore\/Audio”/)).toBeTruthy();
  act(() => app.actions.library.apply({ ...library, unavailable: [] }));
  expect(screen.queryByText(/Couldn't open/)).toBeNull();
});
