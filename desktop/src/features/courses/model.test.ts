import { describe, expect, it } from "vitest";

import { loadAll, mockApp, writtenFromText } from "../../../tests/unit/helpers";
import type { Job, LibraryLesson } from "../../rpc";
import {
  applyProfile,
  courseCards,
  courseFolder,
  courseLessons,
  courseRecord,
  generalDraft,
  generalEdit,
  historyEntries,
  lessonAttachments,
  linkPreview,
  notesSummary,
  parseStamp,
  profileDraft,
  rebaseGeneral,
  rebaseProfile,
  rebaseStyle,
  styleAnswers,
  styleEdit,
  withPublicationMode,
  type CoursesInput,
} from "./model";

async function inputFor(scenario: string): Promise<CoursesInput> {
  const now = new Date("2026-11-26T09:42:00Z");
  const { app, rpc } = mockApp(scenario, { now });
  await loadAll(app);
  const { data: backups } = await rpc.call("notes.history", {});
  const state = app.store.getState();
  const jobs = state.jobs.order.map((id) => state.jobs.byId[id]).filter((job): job is Job => job !== undefined);
  return { config: state.config.config, dashboard: state.capture.dashboard, library: state.library.library, queue: state.queue.status, jobs, backups, now };
}

const lectures = (job: Job) => job.lectureIds ?? [];

describe("course list", () => {
  it("shows next lesson and when the notes last grew", async () => {
    const cards = courseCards(await inputFor("course"));
    expect(cards.map((card) => card.code)).toEqual(["STAT", "MICRO", "CORPFIN", "DIRCOM"]);
    const stat = cards[0];
    expect(stat?.lessonCount).toBe(7);
    expect(stat?.nextLesson).toEqual({ start: new Date("2026-11-30T08:00:00Z"), lessonNumber: 8 });
    expect(stat?.notes.lessonNumber).toBe(6);
    expect(stat?.notes.updatedAt?.toISOString()).toBe("2026-11-24T10:58:12.000Z");
    expect(stat?.notes.lessons).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe("lessons table", () => {
  it("lists lessons newest first with their three chips", async () => {
    const rows = courseLessons("STAT", await inputFor("course"));
    expect(rows.map((row) => row.number)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(rows[0]?.chips.transcript?.status).toBe("RUNNING");
    expect(rows[0]?.notesNeed).toBe("transcript");
    expect(rows[2]?.chips.notes.status).toBe("COMPLETED");
    expect(rows[2]?.notesNeed).toBeNull();
    // What the notes commands take, next to the row's own registry id.
    expect(rows.map((row) => row.lectureId)).toEqual(["STAT-L07", "STAT-L06", "STAT-L05", "STAT-L04", "STAT-L03", "STAT-L02", "STAT-L01"]);
    expect(rows.every((row) => row.id.startsWith("lesson-") && row.date instanceof Date)).toBe(true);
  });
});

describe("the lessons without notes", () => {
  it("counts a run that wrote nothing, not one under way or waiting for the student", async () => {
    const input = await inputFor("approval");
    const waiting = input.jobs.find((job) => lectures(job).includes("STAT-L06"));
    if (!waiting) throw new Error("no run of STAT 6 in the fixture");
    const missing = (change: Partial<Job> | null, said = {}) =>
      courseLessons("STAT", { ...input, jobs: change === null ? [] : [{ ...waiting, ...change }], library: input.library && { ...input.library, lessons: input.library.lessons?.map((lesson) => (lesson.course === "STAT" ? { ...lesson, in_course_word: false, notes_updated_at: null, course_word: null, ...said } : lesson)) } })
        .filter((row) => row.number === 6)
        .map((row) => row.notesMissing);
    expect(missing(null)).toEqual([true]);
    expect(missing({})).toEqual([false]); // Written, waiting for a yes in Today.
    expect(missing({}, { notes_declined: true })).toEqual([false]); // Written, and the student said no.
    expect(missing(null, { notes_declined: true })).toEqual([false]);
    expect(missing({ state: "running", result: null, finishedAt: null })).toEqual([false]);
    expect(missing({ state: "cancelled", result: null })).toEqual([true]);
  });
});

describe("notes history", () => {
  it("parses compact backup stamps", () => {
    expect(parseStamp("20261124T105805902144Z")?.toISOString()).toBe("2026-11-24T10:58:05.902Z");
    expect(parseStamp("2026-11-24T10:58:05Z")?.toISOString()).toBe("2026-11-24T10:58:05.000Z");
    expect(parseStamp("soon")).toBeNull();
  });

  it("names each saved copy by the update it came before, newest first", async () => {
    const { backups } = await inputFor("default");
    const entries = historyEntries(backups.filter((backup) => backup.course === "STAT"));
    expect(entries[0]).toMatchObject({ kind: "publication", lessonNumber: 6, lessonCount: 5 });
    expect(entries.at(-1)).toMatchObject({ lessonNumber: 2, lessonCount: 1 });
    expect(historyEntries([{ backup_id: "x", course: "STAT", reason: "before undo t1", created_at: "20261125T090000Z" }])[0]?.kind).toBe("undo");
  });

  it("can undo only when an update exists", () => {
    expect(notesSummary("DIRCOM", { library: null, config: null, backups: [], jobs: [] })).toMatchObject({ updatedAt: null, lessonNumber: null, lessons: [], canUndo: false });
  });

  it("goes by the engine's record of the Word, whoever wrote the notes", async () => {
    const input = await inputFor("course");
    const known = (notes: (number: number) => Record<string, unknown>): CoursesInput => ({
      ...input,
      library: input.library && { ...input.library, lessons: input.library.lessons?.map((lesson) => (lesson.course === "STAT" ? { ...lesson, ...notes(lesson.number ?? 0) } : lesson)) },
    });
    const absent = { in_course_word: false, notes_updated_at: null, course_word: null };
    const word = "/srv/STAT.docx";
    // Lesson 2 came from another app, after everything this one knows; the others were undone.
    const elsewhere = known((n) => (n === 2 ? { in_course_word: true, notes_updated_at: "2026-11-26T07:55:12Z", course_word: word } : absent));
    expect(notesSummary("STAT", elsewhere)).toMatchObject({ lessons: [2], lessonNumber: 2, updatedAt: new Date("2026-11-26T07:55:12Z"), word: { path: word, missing: false } });
    const chips = new Map(courseLessons("STAT", elsewhere).map((row) => [row.number, row.chips.notes.status]));
    expect([chips.get(2), chips.get(5), chips.get(6)]).toEqual(["COMPLETED", "NONE", "DECLINED"]);
    // Nothing in the Word any more: no old copy, and no old job, says otherwise.
    expect(notesSummary("STAT", known(() => absent))).toMatchObject({ lessons: [], updatedAt: null, canUndo: false });
    // Notes whose date nobody knows are still notes.
    expect(notesSummary("STAT", known(() => ({ in_course_word: true, notes_updated_at: null, course_word: null })))).toMatchObject({
      lessons: [1, 2, 3, 4, 5, 6, 7],
      updatedAt: null,
      word: { path: null, missing: true },
    });
  });
});

describe("what is in the course Word", () => {
  const job = (kind: string, number: number, status: string | null, at: string): Job => ({
    jobId: `${kind}-${number}`, kind, state: "succeeded", courseCode: "NEW", lectureIds: [`NEW-L0${number}`], startedAt: at, finishedAt: at, result: status === null ? null : { status },
  });
  const transcribed = [job("transcription", 2, null, "2026-11-26T09:00:00Z"), job("transcription", 3, "COMPLETED", "2026-11-26T09:05:00Z")];

  it("is never a lesson that was only transcribed", () => {
    const written = job("notes", 1, "COMPLETED", "2026-11-26T08:00:00Z");
    expect(notesSummary("NEW", { library: null, config: null, backups: [], jobs: [...transcribed, written] })).toMatchObject({ lessons: [1], lessonNumber: 1 });
    // The run ended, but nobody said that its notes were published.
    expect(notesSummary("NEW", { library: null, config: null, backups: [], jobs: [...transcribed, job("notes", 1, null, "2026-11-26T08:00:00Z")] })).toMatchObject({ lessons: [], canUndo: false });
  });

  it("is what the engine says, for a course without a single lesson too", () => {
    const library = { recordings: [], transcripts: [], lessons: [writtenFromText("STAT", 1)] };
    const jobs = [{ ...job("notes", 1, "COMPLETED", "2026-11-26T08:00:00Z"), word: "/srv/NEW.docx" }];
    expect(notesSummary("NEW", { library, config: null, backups: [], jobs })).toEqual({ lessons: [], lastUpdate: [], lessonNumber: null, updatedAt: null, canUndo: false, word: { path: null, missing: false } });
  });

  it("knows which lessons the last update added: what undoing it takes back", () => {
    const old = "2026-11-20T09:00:00Z";
    const lessons = [writtenFromText("STAT", 1, { notes_updated_at: old }), writtenFromText("STAT", 3), writtenFromText("STAT", 2), writtenFromText("MICRO", 9)];
    expect(notesSummary("STAT", { library: { recordings: [], transcripts: [], lessons }, config: null, backups: [], jobs: [] })).toMatchObject({ lessons: [1, 2, 3], lastUpdate: [2, 3] });
  });

  it("can be taken back only if MyNotes put it there, and the Word is in its place", () => {
    const of = (...lessons: LibraryLesson[]) => notesSummary("STAT", { library: { recordings: [], transcripts: [], lessons }, config: null, backups: [], jobs: [] }).canUndo;
    expect(of(writtenFromText("STAT", 1))).toBe(true);
    expect(of(writtenFromText("STAT", 1, { notes_updated_at: null }))).toBe(false);
    expect(of(writtenFromText("STAT", 1, { course_word: null }))).toBe(false);
  });
});

describe("general, profile and style forms", () => {
  it("round-trips the course record and keeps every backend field", async () => {
    const { config } = await inputFor("default");
    const course = courseRecord(config, "STAT");
    expect(course).not.toBeNull();
    if (!course) return;
    const draft = profileDraft(course);
    expect(draft).toMatchObject({ kind: "quantitative", lectureLanguage: "en", difficultTopics: ["Hypothesis testing", "Confidence intervals"] });
    const saved = applyProfile(course, { ...draft, examUnknown: true });
    // The name is the General tab's.
    expect(saved).toMatchObject({ code: "STAT", name: "Statistics", assessment: "", files: course.files, lesson_sources: course.lesson_sources });
    expect(withPublicationMode(course, true).publication).toEqual({ mode: "review" });
  });

  it("puts new saved answers under the ones being typed", () => {
    const base = profileDraft({ kind: "mixed", assessment: "Written", context: "" });
    const typed = { ...base, assessment: "Oral", context: "Tables " };
    const other = profileDraft({ kind: "cases", assessment: "Project", context: "" });
    const form = rebaseProfile({ base, draft: typed, clashes: [] }, other);
    expect(form.draft).toEqual({ ...other, assessment: "Oral", context: "Tables " });
    expect(form.clashes).toEqual(["exam"]);
    // Reading the same answers again changes nothing, and does not forget the clash.
    expect(rebaseProfile(form, { ...other })).toEqual(form);
    // This form's own save coming back (spaces trimmed) is not a change made elsewhere.
    const own = rebaseProfile({ base, draft: typed, clashes: [] }, profileDraft({ kind: "mixed", assessment: "Oral", context: "Tables" }));
    expect(own).toMatchObject({ draft: { assessment: "Oral", context: "Tables" }, clashes: [] });
    expect(own.draft).toEqual(own.base);
  });

  it("sends only the name and the words that changed, and takes the old name the engine adds", () => {
    const base = generalDraft({ name: "Statistics", aliases: ["Stats"] });
    expect(generalEdit(base, { ...base, name: " Statistics " })).toEqual({});
    expect(generalEdit(base, { ...base, name: " Probability " })).toEqual({ name: "Probability" });
    expect(generalEdit(base, { ...base, aliases: [] })).toEqual({ aliases: [] });
    expect(generalDraft({ name: "Statistics" }).aliases).toEqual([]);
    const sent = { name: "Probability", aliases: ["Stats"] };
    const back = rebaseGeneral({ base: sent, draft: sent, clashes: [] }, generalDraft({ name: "Probability", aliases: ["Stats", "Statistics"] }));
    expect(back).toMatchObject({ draft: { aliases: ["Stats", "Statistics"] }, clashes: [] });
    const clash = rebaseGeneral({ base, draft: { ...base, name: "Mine" }, clashes: [] }, { ...base, name: "Theirs" });
    expect(clash).toMatchObject({ draft: { name: "Mine" }, clashes: ["name"] });
  });

  it("offers the folder of the course only while it is there", () => {
    const course = { code: "STAT", name: "Statistics", folders: { materials: "/srv/Statistics" } };
    expect(courseFolder({ courses: [course] } as unknown as Parameters<typeof courseFolder>[0], "STAT")).toBe("/srv/Statistics");
    expect(courseFolder({ courses: [course], courseFolderExists: { STAT: false } } as unknown as Parameters<typeof courseFolder>[0], "STAT")).toBeNull();
    expect(courseFolder({ courses: [{ ...course, folders: {} }] } as unknown as Parameters<typeof courseFolder>[0], "STAT")).toBeNull();
  });

  it("sends only the style fields that changed", async () => {
    const { rpc } = mockApp("default");
    const { data } = await rpc.call("style.show", { course: "STAT" });
    const saved = styleAnswers(data.effective, null);
    expect(saved).toMatchObject({ writing_style: "clear_study", image_limit: 4, question_count: 4, own: "" });
    expect(styleEdit(saved, { ...saved, writing_style: "concise", recap: false })).toEqual({ style: { writing_style: "concise", recap: false } });
    expect(Object.keys(styleEdit(saved, { ...saved, own: "Few lists." }))).toEqual(["preferences"]);
    // Spaces around the words are not a change: the engine does not keep them.
    expect(styleEdit(saved, { ...saved, own: "  " })).toEqual({});
  });

  it("reads the style again without touching what the student is changing", () => {
    const base = { ...styleAnswers(null, null), own: "Few lists." };
    const form = rebaseStyle({ base, draft: { ...base, own: "No lists." }, clashes: [] }, { ...base, own: "Many lists.", recap: !base.recap });
    expect(form).toMatchObject({ draft: { own: "No lists.", recap: !base.recap }, clashes: ["own"] });
  });
});

describe("files", () => {
  it("summarizes a re-link preview in counts", async () => {
    const { rpc } = mockApp("default");
    const { data } = await rpc.call("course.link", { code: "STAT", path: "~/Documents/University/Statistics", dryRun: true });
    expect(linkPreview(data)).toEqual({
      status: "ready",
      folder: "~/Documents/University/Statistics",
      pdfs: 14,
      recordings: 2,
      transcripts: 0,
      notebook: { path: expect.any(String) as string, name: "Appunti personali.docx", isNew: true },
      handout: "STAT_COURSE_NOTES.docx",
      word: null,
      previousWord: null,
      recordingsFolder: expect.any(String) as string,
      heard: null,
      choices: [],
    });
  });

  it("reads the files of a lesson as the engine saves them, by number", () => {
    const course = { code: "STAT", lesson_sources: { "12": { materials: ["/srv/Slides/b.pdf"], personal_notes: "/srv/mine.docx" }, "7": { materials: ["/srv/Slides/a.pdf"], personal_notes: "" } } };
    expect(lessonAttachments(course).map((item) => [item.lectureId, item.name])).toEqual([
      ["STAT-L07", "a.pdf"],
      ["STAT-L12", "b.pdf"],
      ["STAT-L12", "mine.docx"],
    ]);
  });

  it("lists per-lesson attachments by lesson", async () => {
    const { config } = await inputFor("default");
    expect(lessonAttachments(courseRecord(config, "STAT")).map((item) => [item.lessonNumber, item.name])).toEqual([
      [6, "Lecture 6 - Sampling distributions.pdf"],
      [6, "Problem set 3.pdf"],
      [7, "Lecture 7 - Hypothesis testing.pdf"],
    ]);
  });
});
