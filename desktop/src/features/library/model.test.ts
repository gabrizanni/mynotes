import { describe, expect, it, vi } from "vitest";

import { loadAll, mockApp, writtenFromText } from "../../../tests/unit/helpers";
import type { AudioInspection, CaptureDashboard, Library, LibraryLesson } from "../../rpc";
import { audioPaths, audioRefusal, deriveLibrary, followItem, importItems, normalize, parseTarget, planImport, targetValue, type LibraryFilters, type LibrarySchedule } from "./model";

const none: LibraryFilters = { q: "", course: null, unassigned: false, hidden: false };

const schedule: LibrarySchedule = { dashboard: null, now: new Date("2026-11-26T09:42:00Z") };

async function libraryFor(scenario: string) {
  const { app } = mockApp(scenario);
  await loadAll(app);
  const state = app.store.getState();
  return { library: state.library.library, courses: state.capture.dashboard?.courses ?? [] };
}

/** Registry id of `event:uni-timetable:STAT-L05` (lesson_registry.synchronize). */
const STAT_L05 = "lesson-7245539bd9bf51de9856f2cd844db590";

describe("Library view-model", () => {
  it("lists lessons newest first with their recordings and transcripts", async () => {
    const { library, courses } = await libraryFor("default");
    const model = deriveLibrary(library, courses, none, schedule);
    expect(model.items.map((item) => item.lectureId)).toEqual(["STAT-L07", "CORPFIN-L03", "MICRO-L04", "DIRCOM-L02", "STAT-L06"]);
    expect(model.items[0]).toMatchObject({ courseName: "Statistics", lessonNumber: 7, transcription: "RUNNING", duration: 5521.6 });
    expect(model.items.find((item) => item.lectureId === "STAT-L06")).toMatchObject({ transcription: "COMPLETED", imported: false });
  });

  it("does not list what a calendar has besides the lessons, unless there is something of it", async () => {
    const { library, courses } = await libraryFor("default");
    const [row] = library?.lessons ?? [];
    if (!library || !row) throw new Error("fixture changed");
    const dentist: LibraryLesson = { ...row, id: "lesson-dentist", aliases: [], course: null, number: null, title: "Dentist", event_ids: ["mine:dentist"], recording_ids: [], transcript_ids: [], in_course_word: false };
    const listed = (lesson: LibraryLesson, reasonCode: string) =>
      deriveLibrary({ ...library, lessons: [lesson] }, courses, none, { ...schedule, dashboard: { events: [{ id: "mine:dentist", reasonCode }] } as unknown as CaptureDashboard }).items.some((item) => item.title === "Dentist");
    expect([listed(dentist, "NOT_A_LESSON"), listed(dentist, "LOCAL_EXCLUSION")]).toEqual([false, true]);
    expect(listed({ ...dentist, recording_ids: library.recordings.slice(0, 1).map((recording) => recording.id) }, "NOT_A_LESSON")).toBe(true);
  });

  it("follows an item through a new id, and lets go of one that is gone", async () => {
    const { library, courses } = await libraryFor("workspace");
    const { items } = deriveLibrary(library, courses, none, schedule);
    const shown = items.find((item) => item.recordings.length > 0);
    if (!shown) throw new Error("fixture changed");
    const others = items.filter((item) => item !== shown);
    const renamed = { ...shown, id: "another-id" };
    expect(followItem([...others, renamed], shown)).toBe(renamed);
    expect(followItem([renamed, { ...others[0], id: shown.id } as typeof shown], shown)?.id).toBe(shown.id);
    expect(followItem(others, shown)).toBeNull();
    expect(followItem(items, null)).toBeNull();
  });

  it("knows the engine's reasons for refusing a file, and no others", () => {
    expect(audioRefusal("File audio non trovato: /srv/in/a.m4a")).toBe("missing");
    expect(audioRefusal("Il file è ancora in copia o è stato modificato da poco. Attendi e riprova.")).toBe("settling");
    expect(audioRefusal("Il file è ancora in copia: Lezione 3.m4a sta cambiando. Aspetta che finisca e riprova.")).toBe("settling");
    expect(audioRefusal("Il file è vuoto: Lezione 3.m4a. Aspetta la fine del download, oppure scegli un’altra copia.")).toBe("empty");
    expect(audioRefusal("Scegli un file audio, non una cartella")).toBe("folder");
    expect(audioRefusal("Scegli un file audio locale, non un collegamento")).toBe("link");
    expect(audioRefusal("Formato audio non supportato: «nota.ogg». Convertilo in M4A, MP3 o WAV, poi aggiungi quello.")).toBe("format");
    expect(audioRefusal("Scarica il file dal cloud, poi aggiungilo di nuovo: «Lezione 3.m4a» non è ancora su questo computer.")).toBe("cloud");
    expect(audioRefusal("Disco pieno")).toBeNull();
  });

  it("filters by course, by Needs a course and by Hidden, and counts each", async () => {
    const { library, courses } = await libraryFor("workspace");
    const all = deriveLibrary(library, courses, none, schedule);
    expect(all.counts).toEqual({ unassigned: 1, hidden: 1 });
    expect(all.items.some((item) => item.title === "Microphone test")).toBe(false);
    expect(deriveLibrary(library, courses, { ...none, unassigned: true }, schedule).items.map((item) => item.title)).toEqual(["Recording 19 Nov 14:02"]);
    expect(deriveLibrary(library, courses, { ...none, hidden: true }, schedule).items.map((item) => item.title)).toEqual(["Microphone test"]);
    expect(deriveLibrary(library, courses, { ...none, course: "STAT" }, schedule).items.map((item) => item.lectureId)).toEqual(["STAT-L07", "STAT-L06", "STAT-L05"]);
    // A transcript without audio still shows as transcribed.
    expect(deriveLibrary(library, courses, { ...none, course: "STAT" }, schedule).items[2]).toMatchObject({ transcription: "COMPLETED", recordings: [] });
  });

  it("searches every word across names, codes and files, ignoring accents", async () => {
    const { library, courses } = await libraryFor("default");
    expect(deriveLibrary(library, courses, { ...none, q: "micro" }, schedule).items.map((item) => item.lectureId)).toEqual(["MICRO-L04"]);
    expect(deriveLibrary(library, courses, { ...none, q: "statistics 2026-11-24" }, schedule).items.map((item) => item.lectureId)).toEqual(["STAT-L06"]);
    expect(deriveLibrary(library, courses, { ...none, q: "dircom-l02" }, schedule).items).toHaveLength(1);
    expect(deriveLibrary(library, courses, { ...none, q: "nothing like this" }, schedule).items).toEqual([]);
    expect(normalize("Perché È")).toBe("perche e");
  });

  it("orders lessons of one day by time, whatever offset the engine wrote", () => {
    const lesson = (id: string, date: string | null) => ({ id, title: id, date, recording_ids: [], transcript_ids: [], event_ids: [], not_recorded: false, hidden: false, revision_required: false });
    const library: Library = { recordings: [], transcripts: [], lessons: [lesson("early", "2026-11-24T10:00:00+02:00"), lesson("none", null), lesson("late", "2026-11-24T09:00:00Z")] };
    expect(deriveLibrary(library, [], none, schedule).items.map((item) => item.title)).toEqual(["late", "early", "none"]);
  });

  it("puts lessons still to come after everything else, soonest first", () => {
    const row = (title: string, date: string, more: Partial<LibraryLesson> = {}): LibraryLesson => ({ id: title, title, date, recording_ids: [], transcript_ids: [], event_ids: [], not_recorded: false, hidden: false, revision_required: false, ...more });
    const library: Library = {
      recordings: [{ id: "r1", path: "/srv/rec/a.m4a", title: "a", status: "READY", created_at: "2026-11-20T10:00:00Z" }],
      transcripts: [],
      lessons: [
        row("next week", "2026-12-03T08:00:00Z"),
        row("tomorrow", "2026-11-27T08:00:00Z"),
        row("in progress", "2026-11-26T09:00:00Z", { end_override: "2026-11-26T10:30:00Z" }),
        row("just ended", "2026-11-26T08:00:00Z", { end_override: "2026-11-26T09:41:59Z" }),
        // Recorded ahead of its calendar time: there is something to open, so it is not "to come".
        row("early audio", "2026-11-28T08:00:00Z", { recording_ids: ["r1"] }),
        row("old", "2026-11-10T08:00:00Z"),
      ],
    };
    const { items } = deriveLibrary(library, [], none, schedule);
    expect(items.map((item) => [item.title, item.upcoming])).toEqual([
      ["early audio", null],
      ["just ended", null],
      ["old", null],
      ["in progress", "SCHEDULED"],
      ["tomorrow", "SCHEDULED"],
      ["next week", "SCHEDULED"],
    ]);
  });

  it("lists removed lessons under Hidden, not the empty rows a move or a merge leaves", () => {
    const row = (title: string, more: Partial<LibraryLesson>): LibraryLesson => ({ id: title, title, date: "2026-11-10T08:00:00Z", recording_ids: [], transcript_ids: [], event_ids: [], not_recorded: false, hidden: true, revision_required: false, ...more });
    const library: Library = { recordings: [], transcripts: [], lessons: [row("removed", { event_ids: ["e1"] }), row("by hand", { manual: true }), row("moved", {}), row("merged", { event_ids: ["e2"], merged_into: "lesson-x" })] };
    const model = deriveLibrary(library, [], { ...none, hidden: true }, schedule);
    expect(model.items.map((item) => item.title).sort()).toEqual(["by hand", "removed"]);
    expect(model.counts.hidden).toBe(2);
  });

  it("keeps loose recordings and transcripts as their own rows", () => {
    const library: Library = {
      recordings: [{ id: "r1", path: "/x/a.m4a", title: "Loose", status: "READY", created_at: "2026-11-20T10:00:00Z", origin: "Importato" }],
      transcripts: [{ id: "t1", path: "/x/b.txt", title: "b.txt", status: "COMPLETED", created_at: "2026-11-21T10:00:00Z" }],
    };
    const model = deriveLibrary(library, [], none, schedule);
    expect(model.items.map((item) => [item.id, item.unassigned, item.imported])).toEqual([
      ["transcript:t1", true, false],
      ["recording:r1", true, true],
    ]);
  });
});

describe("import plan", () => {
  const file = (name: string, recordedAt: string | null, duplicate = false): AudioInspection => ({ path: `/in/${name}`, name, size: 1, duration: 60, recorded_at: recordedAt, duplicate });

  it("joins an open lesson recorded the same day, skips duplicates, leaves the rest unassigned", async () => {
    const { library } = await libraryFor("workspace");
    const rows = planImport([file("a.m4a", "2026-11-17T09:01:12+01:00"), file("b.mp3", null), file("c.m4a", "2026-11-24T08:00:00+01:00", true)], library);
    expect(rows.map((row) => [targetValue(row.target), row.skip])).toEqual([
      [`lesson:${STAT_L05}`, false],
      ["none", false],
      ["none", true],
    ]);
    expect(importItems(rows)).toEqual([{ path: "/in/a.m4a", target: STAT_L05, recorded_at: "2026-11-17T09:01:12+01:00" }, { path: "/in/b.mp3" }]);
  });

  it("never offers the same open lesson twice", async () => {
    const { library } = await libraryFor("workspace");
    const rows = planImport([file("a.m4a", "2026-11-17T09:00:00+01:00"), file("b.m4a", "2026-11-17T11:00:00+01:00")], library);
    expect(rows.map((row) => targetValue(row.target))).toEqual([`lesson:${STAT_L05}`, "none"]);
  });

  it("does not take the day some notes were written for the day of a lecture", async () => {
    const { library } = await libraryFor("workspace");
    const only = { ...library, lessons: [writtenFromText("STAT", 12)] } as Library;
    expect(planImport([file("a.m4a", "2026-11-26T10:00:00Z")], only).map((row) => targetValue(row.target))).toEqual(["none"]);
  });

  it("can bring back a removed lesson that had only its notes", async () => {
    const { library, courses } = await libraryFor("workspace");
    const hidden = (change: Partial<LibraryLesson>) =>
      deriveLibrary({ ...library, lessons: [writtenFromText("STAT", 12, { hidden: true, ...change })] } as Library, courses, { ...none, hidden: true }, schedule).items.length;
    expect(hidden({})).toBe(1);
    expect(hidden({ merged_into: "lesson-other" })).toBe(0);
    expect(hidden({ in_course_word: false })).toBe(0);
  });

  it("compares the student's days, not the UTC ones", async () => {
    vi.stubEnv("TZ", "Europe/Rome");
    const { library } = await libraryFor("workspace");
    const lessons = (library?.lessons ?? []).map((lesson) => (lesson.id === STAT_L05 ? { ...lesson, date: "2026-11-16T23:30:00Z" } : lesson));
    expect(planImport([file("late.m4a", "2026-11-17T00:35:00+01:00")], { ...library, lessons } as Library).map((row) => targetValue(row.target))).toEqual([`lesson:${STAT_L05}`]);
    vi.unstubAllEnvs();
  });

  it("round-trips targets and keeps only audio from a drop", () => {
    for (const value of ["none", `lesson:${STAT_L05}`, "course:MICRO"]) expect(targetValue(parseTarget(value))).toBe(value);
    expect(importItems([{ file: file("x.m4a", null), target: { kind: "course", courseCode: "MICRO" }, skip: false }])).toEqual([{ path: "/in/x.m4a", course: "MICRO" }]);
    expect(audioPaths(["/a/lecture.M4A", "/a/slides.pdf", "/a/notes.txt", "/a/voice.wav", "/a/m4a"])).toEqual(["/a/lecture.M4A", "/a/voice.wav"]);
    expect(audioPaths(["/a/lecture.m4a", "/a/voice.ogg"], ["ogg"])).toEqual(["/a/voice.ogg"]);
  });
});
