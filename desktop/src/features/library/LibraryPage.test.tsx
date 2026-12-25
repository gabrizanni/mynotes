/** Library: what a form acts on, where a row leads, and what "Added to" really means. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import dashboard from "../../../tests/fixtures/rpc/capture.dashboard.json";
import config from "../../../tests/fixtures/rpc/config.get.json";
import { libraryWith, loadAll, mockApp, writtenFromText, type MockAppOptions } from "../../../tests/unit/helpers";
import { I18nProvider } from "../../i18n";
import { it as italian } from "../../i18n/it";
import { RpcCode, RpcError } from "../../rpc";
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

describe("Check files again", () => {
  const verify = async (data: Record<string, unknown>) => {
    const { user, toasts, app } = await open({ answers: { "library.verify": () => ({ exitCode: 0, data: { status: "OK", ...data } }) } }, false);
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: /^Check files again/ }));
    await waitFor(() => expect(toasts()).toHaveLength(1));
    return { user, app, words: toasts()[0] };
  };

  it("says which text put in the folder is not read there, and imports it", async () => {
    const { app, words } = await verify({ not_read: ["Lesson 4.srt"] });
    expect(words).toBe('Files checked. “Lesson 4.srt” isn\'t a TXT: to use it, add it with "Import audio or text".');
    const chosen = vi.spyOn(screen.getByTestId("library-file-input"), "click");
    act(() => app.store.getState().ui.toasts[0]?.action?.run());
    expect(chosen).toHaveBeenCalled();
  });

  it("names one of several", async () => {
    expect((await verify({ not_read: ["Lesson 4.srt", "Lesson 5.docx", "Lesson 6.pdf"] })).words).toBe('Files checked. 3 texts aren\'t TXT, for example “Lesson 4.srt”: to use them, add them with "Import audio or text".');
  });

  it.each([["none", { not_read: [] }], ["an older engine that does not say", {}]])("says only that it is done with %s", async (_name, data) => {
    expect((await verify(data)).words).toBe("Files checked: Library is up to date. No transcription was started.");
  });
});

describe("Add to course", () => {
  const courseField = () => within(screen.getByRole("region", { name: "Choose a course" })).getByRole<HTMLSelectElement>("combobox", { name: "Course" });
  const form = () => within(screen.getByRole("region", { name: "Choose a course" }));
  const choose = (user: ReturnType<typeof userEvent.setup>, name = "Statistics") => user.selectOptions(courseField(), name);

  it("never picks a course by itself when nothing says which", async () => {
    const { user, sent } = await open();
    expect(courseField().value).toBe("");
    await user.click(add());
    expect(screen.getByText("Choose a course.")).toBeTruthy();
    expect(sent("capture.assign")).toEqual([]);
  });

  it("proposes the course and the lesson that the name of the file says", async () => {
    const fixtures = libraryWith("workspace", ({ recording }) => (recording(IMPORTED).path = "/srv/Statistics 9.m4a"));
    const { user, sent, toasts } = await open({ fixtures });
    await waitFor(() => expect([courseField().value, numberField().value]).toEqual(["STAT", "9"]));
    expect(sent("library.readNames")[0]).toEqual({ names: ["Statistics 9.m4a", expect.any(String)] });
    await user.click(add());
    await waitFor(() => expect(toasts()).toEqual(["Added to Statistics."]));
    expect(sent("capture.assign")).toEqual([{ assignments: { assignments: [{ recordingID: IMPORTED, courseCode: "STAT", lessonNumber: 9 }] } }]);
  });

  it("says so once the recording is in the course, and starts no transcription", async () => {
    const { user, sent, toasts, rowOf } = await open();
    await choose(user);
    await user.type(numberField(), "9");
    await user.click(add());
    await waitFor(() => expect(toasts()).toEqual(["Added to Statistics."]));
    expect(sent("capture.assign")).toEqual([{ assignments: { assignments: [{ recordingID: IMPORTED, courseCode: "STAT", lessonNumber: 9 }] } }]);
    expect(sent("queue.enqueue")).toEqual([]);
    expect(rowOf(IMPORTED)).toMatchObject({ course: "STAT", number: 9 });
  });

  it("leaves it without a number when the student does", async () => {
    const { user, sent, rowOf } = await open();
    await choose(user);
    await user.click(add());
    await waitFor(() => expect(rowOf(IMPORTED)).toMatchObject({ course: "STAT", number: null }));
    expect(sent("capture.assign")).toEqual([{ assignments: { assignments: [{ recordingID: IMPORTED, courseCode: "STAT", lessonNumber: null }] } }]);
  });

  it("adds no course by itself: a new one has its own pages", async () => {
    const { app, user, sent } = await open();
    await user.click(within(screen.getByRole("region", { name: "Choose a course" })).getByRole("button", { name: "Add course" }));
    expect(app.store.getState().ui.route).toEqual({ name: "new-course", step: "course" });
    expect([sent("course.add"), sent("capture.assign")]).toEqual([[], []]);
  });

  it.each([
    ["is still busy with the recording", { status: "DEFERRED", message: "Termina e salva la registrazione" }, "Not added yet: MyNotes is still recording or transcribing it. Wait for that to finish, then try again."],
    ["says yes and changes nothing", { status: "ASSIGNED", recordingIDs: [IMPORTED] }, "It wasn't added to Statistics. The recording is safe in Library. Try again later."],
  ])("never says it when the engine %s", async (_name, data, message) => {
    const { user, toasts, rowOf } = await open({ answers: { "capture.assign": () => ({ exitCode: 0, data }) } });
    await choose(user);
    await user.click(add());
    // Beside the button, where it stays: a notice would leave by itself.
    expect((await form().findByRole("alert")).textContent).toBe(message);
    expect(toasts()).toEqual([]);
    expect(rowOf(IMPORTED)?.course).toBeNull();
  });

  it("takes the reason away at the next try", async () => {
    let first = true;
    const { user, toasts } = await open({
      answers: {
        "capture.assign": () => {
          if (!first) return undefined;
          first = false;
          throw new RpcError("capture.assign", RpcCode.CliError, "");
        },
      },
    });
    await choose(user);
    await user.click(add());
    expect((await form().findByRole("alert")).textContent).toBe("It wasn't added to Statistics. The recording is safe in Library. Try again later.");
    await user.click(add());
    await waitFor(() => expect(toasts()).toEqual(["Added to Statistics."]));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("joins the lesson with that number when it has no audio yet", async () => {
    const { app, user, toasts, rowOf } = await open();
    const lesson5 = app.store.getState().library.library?.lessons?.find((row) => row.course === "STAT" && row.number === 5)?.id;
    await choose(user);
    await user.type(numberField(), "5");
    await user.click(add());
    await waitFor(() => expect(toasts()).toEqual(["Added to Statistics."]));
    expect(rowOf(IMPORTED)?.id).toBe(lesson5);
  });

  it("says what to do when another lesson has the number", async () => {
    const { user, toasts, rowOf } = await open();
    await choose(user);
    await user.type(numberField(), "7");
    await user.click(add());
    expect((await form().findByRole("alert")).textContent).toBe("Not added: Statistics already has a Lesson 7. Choose another number, or open that lesson and link this recording there.");
    expect(toasts()).toEqual([]);
    expect(rowOf(IMPORTED)?.course).toBeNull();
  });

  it("gives a course to a text that has no audio", async () => {
    const fixtures = libraryWith("workspace", ({ lessons, recordings, transcripts }) => {
      recordings.splice(recordings.findIndex((row) => row.id === IMPORTED), 1);
      const row = lessons.find((lesson) => lesson.recording_ids.includes(IMPORTED));
      const [text] = transcripts;
      if (!row || !text) throw new Error("fixture changed");
      transcripts.push({ ...text, id: "tloose", title: "Statistics 8", path: "/srv/Statistics 8.txt", course_code: null, lecture_id: null, recording_id: null });
      Object.assign(row, { title: "Statistics 8", recording_ids: [], transcript_ids: ["tloose"] });
    });
    const { app, user, sent, toasts } = await open({ fixtures });
    await user.click(add());
    await waitFor(() => expect(toasts()).toEqual(["Added to Statistics."]));
    expect(sent("capture.assign")).toEqual([{ assignments: { assignments: [{ transcriptID: "tloose", courseCode: "STAT", lessonNumber: 8 }] } }]);
    expect(app.store.getState().library.library?.lessons?.find((lesson) => lesson.transcript_ids.includes("tloose"))).toMatchObject({ course: "STAT", number: 8 });
  });

  it("stays on the recording shown while newer ones arrive", async () => {
    const { app, user, sent, title } = await open();
    expect(title()).toBe("Recording 19 Nov 14:02");
    await choose(user);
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
    await waitFor(() => expect(sent("capture.assign")).toEqual([{ assignments: { assignments: [{ recordingID: IMPORTED, courseCode: "STAT", lessonNumber: 12 }] } }]));
  });
});

/** Four recordings of a phone, all in one folder, and one more of nobody knows what. */
const mixed = () =>
  libraryWith("workspace", ({ lessons, recordings, recording }) => {
    const base = recording(IMPORTED);
    const row = lessons.find((lesson) => lesson.recording_ids.includes(IMPORTED));
    if (!row) throw new Error("fixture changed");
    const add = (id: string, name: string, at: string) => {
      recordings.push({ ...base, id, title: name, path: `/srv/${name}.m4a`, recorded_at: at, created_at: at });
      lessons.push({ ...row, id: `lesson-${id}`, title: name, date: at, recording_ids: [id] });
    };
    add("rs8", "Statistics 8", "2026-11-30T08:02:00Z");
    add("rs9", "Statistics extra", "2026-12-01T08:01:00Z");
    add("rm5", "Microeconomics lecture 5", "2026-12-02T10:00:00Z");
  });

describe("Sort into courses", () => {
  const dialog = () => within(screen.getByRole("dialog", { name: "Sort into courses" }));
  const start = async (options: MockAppOptions = {}) => {
    const opened = await open({ fixtures: mixed(), ...options }, false);
    await opened.user.click(screen.getByRole("button", { name: "Sort into courses" }));
    await dialog().findByRole("checkbox", { name: /Statistics 8/, checked: true });
    return opened;
  };
  const tickedNames = () => dialog().getAllByRole("checkbox", { checked: true }).map((box) => box.closest("label")?.textContent);
  const lessonNumber = (name: string) => dialog().getByRole<HTMLInputElement>("textbox", { name: `Lesson number of ${name}` });

  it("is offered only when there is more than one to sort", async () => {
    await open({}, false);
    expect(screen.queryByRole("button", { name: "Sort into courses" })).toBeNull();
  });

  it("ticks what is evidently of the course, proposes the numbers and adds them together", async () => {
    const { user, sent, rowOf } = await start();
    expect(tickedNames()).toHaveLength(2);
    expect([lessonNumber("Statistics 8").value, lessonNumber("Statistics extra").value]).toEqual(["8", "9"]);
    expect(dialog().getByText(/looks like Microeconomics/)).toBeTruthy();
    await user.click(dialog().getByRole("button", { name: "Add 2 to Statistics" }));
    expect(await dialog().findByText("2 added to Statistics. 2 left.")).toBeTruthy();
    expect(sent("capture.assign")).toEqual([{ assignments: { assignments: [{ recordingID: "rs8", courseCode: "STAT", lessonNumber: 8 }, { recordingID: "rs9", courseCode: "STAT", lessonNumber: 9 }] } }]);
    expect(sent("queue.enqueue")).toEqual([]);
    expect(rowOf("rs9")).toMatchObject({ course: "STAT", number: 9 });
    // On to the next course, by itself.
    expect(dialog().getByRole<HTMLSelectElement>("combobox", { name: "Course" }).value).toBe("MICRO");
    expect(lessonNumber("Microeconomics lecture 5").value).toBe("5");
  });

  it("keeps the student's number, and moves the ones that follow it", async () => {
    const { user } = await start();
    await user.clear(lessonNumber("Statistics 8"));
    await user.type(lessonNumber("Statistics 8"), "10");
    expect(lessonNumber("Statistics extra").value).toBe("11");
  });

  it("does not send a number that another lesson has", async () => {
    const { user, sent } = await start();
    await user.clear(lessonNumber("Statistics 8"));
    await user.type(lessonNumber("Statistics 8"), "7");
    expect(dialog().getByText("Already exists.")).toBeTruthy();
    await user.click(dialog().getByRole("button", { name: /^Add 2/ }));
    expect(sent("capture.assign")).toEqual([]);
  });

  it("transcribes them only when asked, after saying how much audio it is", async () => {
    const { user, sent } = await start();
    expect(dialog().getByText(/^Off: no transcription starts/)).toBeTruthy();
    await user.click(dialog().getByRole("switch", { name: "Transcribe now" }));
    expect(dialog().getByText(/^2 recordings join the queue, 1 h 44 min of audio/)).toBeTruthy();
    await user.click(dialog().getByRole("button", { name: "Add 2 to Statistics" }));
    await dialog().findByText(/2 left\.$/);
    expect(sent("queue.enqueue")).toEqual([{ readyRecordings: ["rs8", "rs9"] }]);
  });

  it("says in the engine's words why nothing was added, and keeps the choices", async () => {
    const { user } = await start({ answers: { "capture.assign": () => ({ exitCode: 0, data: { status: "DEFERRED", message: "Termina e salva" } }) } });
    await user.click(dialog().getByRole("button", { name: "Add 2 to Statistics" }));
    expect((await dialog().findByRole("alert")).textContent).toMatch(/^Not added yet: MyNotes is still recording/);
    expect(tickedNames()).toHaveLength(2);
  });

  it("says apart that they were added and that their transcription did not start", async () => {
    const { user, toasts } = await start({
      answers: {
        "queue.enqueue": () => {
          throw new RpcError("queue.enqueue", RpcCode.CliError, "");
        },
      },
    });
    await user.click(dialog().getByRole("switch", { name: "Transcribe now" }));
    await user.click(dialog().getByRole("button", { name: "Add 2 to Statistics" }));
    expect((await dialog().findByRole("alert")).textContent).toBe("Couldn't start the transcription. Try again.");
    expect(dialog().getByText("2 added to Statistics. 2 left.")).toBeTruthy();
    expect(toasts()).toEqual([]);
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

/** The engine's own sentences (tests/test_linked_recordings.py). */
const ONE = "«Storia 2.wav», nella cartella «Audio», è solo un collegamento a un altro file, e MyNotes non lo legge. Metti lì il file vero, oppure importalo.";
const MANY = "Nella cartella «Audio» MyNotes non legge questi file, perché sono solo collegamenti ad altri: «Storia 2.wav», «Storia 3.wav», «Storia 4.wav» e altri 2. Metti lì i file veri, oppure importali.";

it.each([
  [{ names: ["Storia 2.wav"], more: 0 }, ONE, "“Storia 2.wav”, in the folder “Audio”, is only a link to another file, and MyNotes doesn't read it. Put the real file there, or import it."],
  [{ names: ["Storia 2.wav", "Storia 3.wav", "Storia 4.wav"], more: 2 }, MANY, "In the folder “Audio” MyNotes doesn't read these files, because they are only links to others: “Storia 2.wav”, “Storia 3.wav”, “Storia 4.wav” and 2 more. Put the real files there, or import them."],
])("names the recordings that are only links to other files (%o)", async (links, message, english) => {
  const { app } = await open();
  const library = app.store.getState().library.library!;
  act(() => app.actions.library.apply({ ...library, unavailable: [{ folder: "/srv/Corsi/Audio", message, links }] }));
  expect(screen.getByText(english)).toBeTruthy();
  expect(screen.queryByText(/Couldn't open/)).toBeNull();
  expect(italian.library.links("Audio", links.names, links.more)).toBe(message);
});
