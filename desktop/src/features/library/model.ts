/**
 * Library view-model: lessons, recordings and transcripts as one searchable list, plus the
 * import plan for dropped audio. Pure; unit-tested in model.test.ts.
 *
 * The lesson registry (`library.lessons`) is the source of truth when present, as in the Swift
 * `WorkspaceLesson.build`; recordings or transcripts outside every lesson become their own rows.
 */
import type { AudioImportItem, AudioInspection, CaptureDashboard, Config, Job, Library, LibraryLesson, LibraryRecording, LibraryTranscript } from "../../rpc";
import { backendDate, fromRecorder, lectureIdOfLesson, localDay, newestFirst } from "../../rpc/lessons";
import { hasOnlyNotes, isAhead, lessonNotes, noAudioStatus, type LessonNotes } from "../lesson/model";

export interface LibraryItem {
  id: string;
  /** Registry lesson id (`lesson-…`) or null for a loose recording or transcript. */
  lessonId: string | null;
  /** `STAT-L07`: the lesson's page, and what transcription and notes take. */
  lectureId: string | null;
  courseCode: string | null;
  courseName: string | null;
  lessonNumber: number | null;
  title: string;
  /** Start of the lesson or of the recording; null when unknown. */
  date: Date | null;
  recordings: LibraryRecording[];
  transcripts: LibraryTranscript[];
  hidden: boolean;
  /** Recording status of a lesson that has not ended and has no files yet; null otherwise. */
  upcoming: string | null;
  unassigned: boolean;
  /** Seconds of the longest recording. */
  duration: number | null;
  /** Transcription state to show: from the recording, or COMPLETED when a transcript exists. */
  transcription: string;
  /** The lesson's notes, once there is something to say about them. */
  notes: LessonNotes | null;
  /** Its notes are in the course Word, and it never had audio or a transcript here: none is missing. */
  onlyNotes: boolean;
  imported: boolean;
}

export interface LibraryFilters {
  q: string;
  course: string | null;
  unassigned: boolean;
  hidden: boolean;
}

/** What tells a lesson still to come from one that was missed, and what became of its notes. */
export interface LibrarySchedule {
  dashboard: CaptureDashboard | null;
  now: Date;
  config?: Config | null;
  jobs?: readonly Job[];
}

export interface LibraryModel {
  ready: boolean;
  items: LibraryItem[];
  total: number;
  counts: { unassigned: number; hidden: number };
}

/** Lowercase without accents, so "diritto" finds "Diritto" and "perche" finds "perché". */
export function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLocaleLowerCase();
}

function recordedAt(recording: LibraryRecording | undefined): Date | null {
  return backendDate(recording?.recorded_at ?? recording?.created_at);
}

function transcriptionOf(recordings: readonly LibraryRecording[], transcripts: readonly LibraryTranscript[]): string {
  const statuses = recordings.map((recording) => recording.transcription_status ?? "NOT_STARTED");
  for (const status of ["RUNNING", "CANCELLING", "QUEUED", "FAILED", "INTERRUPTED", "NEEDS_REVIEW", "OUTDATED", "WAITING"]) {
    if (statuses.includes(status)) return status;
  }
  if (statuses.includes("COMPLETED") || transcripts.some((transcript) => transcript.status === "COMPLETED")) return "COMPLETED";
  return "NOT_STARTED";
}

/** Rows the engine leaves behind when it moves their files elsewhere: without notes either, there is nothing to restore. */
function isLeftover(lesson: LibraryLesson): boolean {
  if (!lesson.hidden) return false;
  return Boolean(lesson.merged_into) || (!lesson.manual && !lesson.in_course_word && lesson.event_ids.length + lesson.recording_ids.length + lesson.transcript_ids.length === 0);
}

/** Newest first; lessons still to come go after everything there is to open, soonest first. */
function byRelevance(a: LibraryItem, b: LibraryItem): number {
  if ((a.upcoming === null) !== (b.upcoming === null)) return a.upcoming === null ? -1 : 1;
  return (a.upcoming === null ? newestFirst(a.date, b.date) : newestFirst(b.date, a.date)) || a.id.localeCompare(b.id);
}

export function buildItems(library: Library | null, courses: ReadonlyArray<{ code: string; name: string }>, schedule: LibrarySchedule): LibraryItem[] {
  if (!library) return [];
  const names = new Map(courses.map((course) => [course.code, course.name]));
  const recordings = new Map(library.recordings.map((recording) => [recording.id, recording]));
  const transcripts = new Map((library.transcripts ?? []).map((transcript) => [transcript.id, transcript]));
  const usedRecordings = new Set<string>();
  const usedTranscripts = new Set<string>();
  const items: LibraryItem[] = [];

  const notesOf = (lesson: LibraryLesson): LessonNotes | null => {
    const notes = lessonNotes(lesson, { library, config: schedule.config ?? null, jobs: schedule.jobs ?? [], now: schedule.now });
    return notes.job || notes.inWord ? notes : null;
  };
  const make = (
    id: string,
    lesson: LibraryLesson | null,
    courseCode: string | null,
    number: number | null,
    title: string,
    date: Date | null,
    rows: LibraryRecording[],
    texts: LibraryTranscript[],
  ): LibraryItem => {
    const notes = lesson ? notesOf(lesson) : null;
    const onlyNotes = lesson !== null && texts.length === 0 && hasOnlyNotes(notes, lesson, rows);
    return {
      id,
      lessonId: lesson?.id ?? null,
      lectureId: (lesson && lectureIdOfLesson(lesson)) ?? rows.find((row) => row.lecture_id)?.lecture_id ?? null,
      courseCode,
      courseName: courseCode ? (names.get(courseCode) ?? courseCode) : null,
      lessonNumber: number,
      title,
      date,
      recordings: rows,
      transcripts: texts,
      hidden: lesson?.hidden ?? false,
      upcoming: lesson && !onlyNotes && rows.length === 0 && texts.length === 0 && isAhead(lesson, schedule) ? noAudioStatus(lesson, schedule) : null,
      unassigned: courseCode === null,
      duration: rows.reduce<number | null>((longest, row) => (row.duration && row.duration > (longest ?? 0) ? row.duration : longest), null),
      transcription: transcriptionOf(rows, texts),
      notes,
      onlyNotes,
      imported: rows.some((row) => !fromRecorder(row)),
    };
  };

  const besides = new Set((schedule.dashboard?.events ?? []).filter((event) => event.reasonCode === "NOT_A_LESSON").map((event) => event.id));
  /** The dentist in a personal calendar: it is no lesson, and there is nothing of it to open. */
  const onlyInCalendar = (lesson: LibraryLesson) =>
    besides.size > 0 && lesson.event_ids.length > 0 && lesson.event_ids.every((id) => besides.has(id)) && lesson.recording_ids.length + lesson.transcript_ids.length === 0 && !lesson.in_course_word;
  for (const lesson of library.lessons ?? []) {
    if (isLeftover(lesson) || onlyInCalendar(lesson)) continue;
    const rows = lesson.recording_ids.map((id) => recordings.get(id)).filter((row): row is LibraryRecording => row !== undefined);
    const texts = lesson.transcript_ids.map((id) => transcripts.get(id)).filter((row): row is LibraryTranscript => row !== undefined);
    for (const row of rows) usedRecordings.add(row.id);
    for (const text of texts) usedTranscripts.add(text.id);
    const date = backendDate(lesson.date) ?? recordedAt(rows[0]);
    items.push(make(`lesson:${lesson.id}`, lesson, lesson.course ?? null, lesson.number ?? null, lesson.title, date, rows, texts));
  }
  for (const recording of library.recordings) {
    if (usedRecordings.has(recording.id)) continue;
    const texts = (library.transcripts ?? []).filter((transcript) => transcript.recording_id === recording.id && !usedTranscripts.has(transcript.id));
    for (const text of texts) usedTranscripts.add(text.id);
    const number = recording.lecture_id ? Number(recording.lecture_id.split("-L")[1]) || null : null;
    items.push(make(`recording:${recording.id}`, null, recording.course_code ?? null, number, recording.title, recordedAt(recording), [recording], texts));
  }
  for (const transcript of library.transcripts ?? []) {
    if (usedTranscripts.has(transcript.id)) continue;
    items.push(make(`transcript:${transcript.id}`, null, transcript.course_code ?? null, null, transcript.title, backendDate(transcript.created_at), [], [transcript]));
  }
  return items.sort(byRelevance);
}

/**
 * The same item after the library changed: by id, or by recording, since a recording that gets a
 * lesson changes id. Keeps the details on what the student is looking at when newer files arrive.
 */
export function followItem(items: readonly LibraryItem[], shown: LibraryItem | null): LibraryItem | null {
  if (!shown) return null;
  const files = new Set(shown.recordings.map((recording) => recording.id));
  return items.find((item) => item.id === shown.id) ?? items.find((item) => item.recordings.some((recording) => files.has(recording.id))) ?? null;
}

function matches(item: LibraryItem, query: string): boolean {
  if (!query) return true;
  const haystack = normalize(
    [item.title, item.courseName ?? "", item.courseCode ?? "", item.lectureId ?? "", localDay(item.date) ?? "", ...item.recordings.map((row) => row.title), ...item.transcripts.map((row) => row.title)].join(" "),
  );
  return normalize(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

export function deriveLibrary(library: Library | null, courses: ReadonlyArray<{ code: string; name: string }>, filters: LibraryFilters, schedule: LibrarySchedule): LibraryModel {
  const all = buildItems(library, courses, schedule);
  const visible = all.filter((item) => !item.hidden);
  const items = all.filter((item) => {
    if (filters.hidden ? !item.hidden : item.hidden) return false;
    if (filters.unassigned && !item.unassigned) return false;
    if (filters.course && item.courseCode !== filters.course) return false;
    return matches(item, filters.q.trim());
  });
  return {
    ready: library !== null,
    items,
    total: visible.length,
    counts: { unassigned: visible.filter((item) => item.unassigned).length, hidden: all.length - visible.length },
  };
}

// ---------------------------------------------------------------------------------------------
// Import plan
// ---------------------------------------------------------------------------------------------

/** Where one dropped file goes: an existing lesson without audio, a course, or nowhere yet. */
export type ImportTarget = { kind: "none" } | { kind: "lesson"; lessonId: string } | { kind: "course"; courseCode: string };

export interface ImportRow {
  file: AudioInspection;
  target: ImportTarget;
  /** Already in the library (same bytes): skipped. */
  skip: boolean;
}

/** Lessons a file can join: visible, with a course, and no recording yet. */
export function openLessons(library: Library | null): LibraryLesson[] {
  return (library?.lessons ?? []).filter((lesson) => !lesson.hidden && lesson.course && lesson.recording_ids.length === 0);
}

/**
 * Default target per file: the open lesson recorded that day, otherwise "Needs a course". A lesson
 * known only from its notes has the day they were written, which says nothing about its audio.
 */
export function planImport(files: readonly AudioInspection[], library: Library | null): ImportRow[] {
  const open = openLessons(library).filter((lesson) => !lesson.in_course_word || lesson.event_ids.length + lesson.transcript_ids.length > 0);
  const taken = new Set<string>();
  return files.map((file) => {
    const day = localDay(backendDate(file.recorded_at));
    const lesson = day ? open.find((candidate) => localDay(backendDate(candidate.date)) === day && !taken.has(candidate.id)) : undefined;
    if (lesson) taken.add(lesson.id);
    return { file, target: lesson ? { kind: "lesson", lessonId: lesson.id } : { kind: "none" }, skip: file.duplicate === true };
  });
}

export function importItems(rows: readonly ImportRow[]): AudioImportItem[] {
  return rows
    .filter((row) => !row.skip)
    .map((row) => {
      const item: AudioImportItem = { path: row.file.path };
      if (row.target.kind === "lesson") item.target = row.target.lessonId;
      if (row.target.kind === "course") item.course = row.target.courseCode;
      if (row.file.recorded_at) item.recorded_at = row.file.recorded_at;
      return item;
    });
}

/** Why the engine refuses an audio file, by the words of its message (audio_sources.py). */
const REFUSALS = {
  damaged: "Il file audio non è leggibile",
  missing: "File audio non trovato",
  folder: "Scegli un file audio, non una cartella",
  link: "Scegli un file audio locale, non un collegamento",
  format: "Formato audio non supportato",
  cloud: "Scarica il file dal cloud",
  settling: "Il file è ancora in copia",
  empty: "Il file è vuoto",
  silent: "Il file non contiene una traccia audio",
} as const;
export type AudioRefusal = keyof typeof REFUSALS;

/** The same, as the engine says it now (asr_outcome.py). */
const DAMAGED = "Il file audio è incompleto o rovinato";

/** Null for a message this app does not know. */
export function audioRefusal(message: string): AudioRefusal | null {
  if (message.includes(DAMAGED)) return "damaged";
  const known = Object.keys(REFUSALS) as AudioRefusal[];
  return known.find((refusal) => message.includes(REFUSALS[refusal])) ?? null;
}

/** `<select>` value for a target, and back. */
export function targetValue(target: ImportTarget): string {
  return target.kind === "none" ? "none" : target.kind === "lesson" ? `lesson:${target.lessonId}` : `course:${target.courseCode}`;
}

export function parseTarget(value: string): ImportTarget {
  if (value.startsWith("lesson:")) return { kind: "lesson", lessonId: value.slice(7) };
  if (value.startsWith("course:")) return { kind: "course", courseCode: value.slice(7) };
  return { kind: "none" };
}

/** The engine's list (`resources/defaults.json`), until the configuration has loaded: `tests/test_audio_types.py` compares them. */
const DEFAULT_AUDIO_EXTENSIONS: readonly string[] = [
  "m4a", "mp3", "wav", "aac", "aif", "aiff", "amr", "caf", "flac", "m4b", "mka", "mp2", "oga", "ogg", "opus", "wma", "3ga", "3gp", "avi", "m4v", "mkv", "mov", "mp4", "webm", "wmv",
];

/** File types `library.importAudio` accepts, without the dot: the engine refuses any other. */
export function audioExtensions(config: Config | null): readonly string[] {
  const configured = config?.ingestion?.audio_extensions?.map((extension) => extension.replace(/^\./, "").toLowerCase());
  return configured?.length ? configured : DEFAULT_AUDIO_EXTENSIONS;
}

/** Keep only the audio files MyNotes reads (folders and documents are ignored). */
export function audioPaths(paths: readonly string[], extensions: readonly string[] = DEFAULT_AUDIO_EXTENSIONS): string[] {
  return paths.filter((path) => extensions.includes(/\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? ""));
}
