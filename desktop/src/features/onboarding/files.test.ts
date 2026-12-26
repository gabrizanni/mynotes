import { describe, expect, it } from "vitest";

import { courseLinkSchema, type CourseLink } from "../../rpc";
import { courseFiles, foundIn, hasChanges, linkParams, newNotes, notesChoices, recordingOwners, recordingPlaces, recordingsOf, shortFolder, wordChoices, type FilesContext, type FilesDraft } from "./files";

const HOME = "/u/Documents/MyNotes";
const PATH = "/srv/Stat";
/** As `course.add` makes it. */
const born = { code: "STAT", name: "Statistics", folders: { materials: `${HOME}/STAT/Materials`, personal_notes: `${HOME}/STAT/Personal Notes`, handout: `${HOME}/STAT/Handouts`, recordings: "" }, files: { personal_notes: "", handout: "" }, publication: { mode: "automatic" } };
const WORD = `${HOME}/STAT/Handouts/STAT_COURSE_NOTES.docx`;
const places = { recorder: `${HOME}/Recordings`, shared: "" };

const answer = (value: Partial<CourseLink> = {}): CourseLink => courseLinkSchema.parse({ status: "READY", ...value });
const inFolder = (files: Record<string, string[]>, more: Partial<CourseLink> = {}) => foundIn(answer({ inventory: { file_counts: { materials: files.materials?.length ?? 0 }, files }, ...more }));
const context = (patch: Partial<FilesContext> = {}): FilesContext => ({ code: "STAT", files: courseFiles(born), places, added: true, found: null, ...patch });
const draft = (patch: Partial<FilesDraft> = {}): FilesDraft => ({ path: "", reviewFirst: false, ...patch });

describe("the files of a course", () => {
  it("asks the engine nothing when nothing was chosen, and links the course's own folders when something was", () => {
    expect(hasChanges(draft(), context())).toBe(false);
    for (const patch of [{ path: PATH }, { recordings: "/srv/Audio" }, { notes: "/srv/mine.docx" }, { word: "/srv/old.docx" }, { reviewFirst: true }]) expect(hasChanges(draft(patch), context()), JSON.stringify(patch)).toBe(true);
    expect(linkParams(draft({ recordings: "/srv/Audio", notes: "", word: "/srv/old.docx" }), context())).toEqual({
      code: "STAT",
      path: `${HOME}/STAT/Materials`,
      recordings: "/srv/Audio",
      notesFile: `${HOME}/STAT/Personal Notes/Appunti personali.docx`,
      handoutFile: "/srv/old.docx",
    });
    expect(linkParams(draft(), context({ files: courseFiles(null) }))).toBeNull();
  });

  it("proposes the recordings it finds, then the folder of the other courses, and never over a choice", () => {
    const found = inFolder({ recordings: [`${PATH}/A/1.m4a`, `${PATH}/B/1.m4a`, `${PATH}/B/2.m4a`] });
    const shared = { ...places, shared: "/srv/All" };
    expect(found.recordings).toEqual([{ folder: `${PATH}/B`, count: 2 }, { folder: `${PATH}/A`, count: 1 }]);
    expect(recordingsOf(draft({ path: PATH }), context({ found, places: shared }))).toBe(`${PATH}/B`);
    expect(recordingsOf(draft({ path: PATH }), context({ places: shared }))).toBe("/srv/All");
    expect(recordingsOf(draft({ path: PATH, recordings: "" }), context({ found, places: shared }))).toBe("");
    // The ones in the folder are left alone only if the engine is told where MyNotes keeps its own.
    expect(linkParams(draft({ path: PATH, recordings: "" }), context({ found }))).toMatchObject({ recordings: places.recorder });
    expect(linkParams(draft({ path: PATH, recordings: "" }), context())).not.toHaveProperty("recordings");
  });

  it("knows the recorder's folder from the one the other courses share", () => {
    const config = (dirs: string[], ...folders: string[]) => ({ onboarding: { status: "complete", completed_groups: [] }, paths: { recording_dirs: dirs }, courses: folders.map((recordings, index) => ({ code: `C${index}`, name: "", folders: { recordings } })) });
    expect(recordingPlaces(config(["/a", "/rec"], "/a", "/rec", ""), { outputDirectory: "/rec" }, "C9")).toEqual({ recorder: "/rec", shared: "/a" });
    // Its folder is not made yet: it cannot be linked.
    expect(recordingPlaces(config(["/a"], "/a"), { outputDirectory: "/rec" }, null)).toEqual({ recorder: "/a", shared: "" });
    expect(recordingPlaces(config(["/a"], "/b"), null, "C0").shared).toBe("");
  });

  it("never writes over the student's notes, and gives each file one role", () => {
    const found = inFolder({ personal_notes: [`${PATH}/Appunti personali.docx`, `${PATH}/diary.txt`, `${PATH}/lab.ipynb`, `${PATH}/Old.docx`] });
    expect(newNotes(draft({ path: PATH }), context({ found }))).toBe(`${PATH}/Appunti personali 2.docx`);
    expect(notesChoices(draft({ path: PATH }), context({ found }))).toEqual([`${PATH}/Appunti personali.docx`, `${PATH}/diary.txt`, `${PATH}/Old.docx`]);
    expect(wordChoices(draft({ path: PATH, notes: `${PATH}/Old.docx` }), context({ found }))).toEqual([`${PATH}/Appunti personali.docx`]);
    // The empty one MyNotes made for this course is used again, not doubled.
    const linked = courseFiles({ ...born, files: { personal_notes: `${PATH}/Appunti personali.docx`, handout: WORD } });
    expect(newNotes(draft({ path: PATH }), context({ found, files: linked }))).toBe(`${PATH}/Appunti personali.docx`);
    expect(newNotes(draft({ path: "C:\\Corsi\\Stat" }), context())).toBe("C:\\Corsi\\Stat\\Appunti personali.docx");
  });

  it("can take back what this window linked, and leaves alone what a course had before", () => {
    const linked = courseFiles({ ...born, folders: { ...born.folders, materials: PATH, recordings: "/srv/Audio" }, files: { personal_notes: "/srv/mine.docx", handout: "/srv/old.docx" } });
    expect(hasChanges(draft({ path: PATH, recordings: "/srv/Audio", notes: "/srv/mine.docx", word: "/srv/old.docx" }), context({ files: linked }))).toBe(false);
    const back = draft({ path: PATH, recordings: "", notes: "" });
    expect(hasChanges(back, context({ files: linked }))).toBe(true);
    expect(linkParams(back, context({ files: linked }))).toEqual({ code: "STAT", path: PATH, recordings: places.recorder, notesFile: `${PATH}/Appunti personali.docx`, handoutFile: WORD });
    const theirs = context({ files: linked, added: false });
    expect(hasChanges(draft(), theirs)).toBe(false);
    expect(linkParams(draft({ path: "/srv/Moved" }), theirs)).toEqual({ code: "STAT", path: "/srv/Moved", recordings: "/srv/Audio" });
  });

  it("tells a question with an answer from a folder that cannot be linked", () => {
    const copies = [`${PATH}/a/STAT.docx`, `${PATH}/b/STAT.docx`];
    const asks = foundIn(answer({ status: "NEEDS_SELECTION", ambiguities: { handout_file: copies } }));
    expect(asks).toMatchObject({ copies, stuck: false, notesMissing: false });
    expect(wordChoices(draft({ path: PATH }), context({ found: asks }))).toEqual(copies);
    expect(foundIn(answer({ status: "NEEDS_SELECTION", ambiguities: { notes_file: ["/gone.docx"] } }))).toMatchObject({ notesMissing: true, stuck: false });
    expect(foundIn(answer({ status: "NEEDS_SELECTION", ambiguities: {} })).stuck).toBe(true);
  });

  it("counts whose the recordings are, and shortens a long path", () => {
    const recordings_found = { folder: "/srv/All", total: 8, by_course: { STAT: 3, LAW: 2, MICRO: 1 }, unknown: 2 };
    expect(recordingOwners(answer({ recordings_found }), "STAT")).toEqual({ total: 8, mine: 3, others: 3, unknown: 2, whole: false });
    expect(recordingOwners(answer({ recordings_found: null }), "STAT")).toBeNull();
    expect([shortFolder(`${HOME}/STAT/Handouts`), shortFolder("/srv/All")]).toEqual(["…/MyNotes/STAT/Handouts", "srv/All"]);
  });
});
