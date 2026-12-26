/**
 * Mock behaviour for editing lessons and adding audio. Plugged into the mock transport (mock.ts);
 * like lesson_registry.py it refuses what the engine refuses, so a screen that sends the wrong
 * request fails here too, and it changes `library.list` and emits `library.changed`:
 *
 * - `library.editLesson` · `update` answers a preview with a token, then saves the same patch with
 *   that token; `hide`, `restore` and `move-audio` act at once. The fixture `library.editLesson.json`
 *   gives the preview's `renames`.
 *   A new number under files made for the old one asks for a confirmation: `review-sources`.
 * - `capture.assign` puts recordings, texts or calendar events in a course, all of them or none. A
 *   recording joins the lesson with the number asked for when that one has no audio, and is refused when
 *   it has. `capture.pending` lists what has no course yet, with the courses its name looks like.
 * - `library.download` is a job that brings a recording from the cloud; `library.relink` finds a moved one.
 * - `queue.enqueue` counts the recordings ready to transcribe; those queued or done are left out.
 * - `library.importAudio` copies each file into its `target`, its `course` and `lesson`, or a new
 *   row. Files that `library.inspectAudio` marks as duplicates, or already imported, stay put.
 * - `library.importTranscript` adds a text to the lesson asked for, or to a row of its own. A lesson with
 *   another text or its notes answers `CONFLICT` until `replace`.
 */
import { RpcCode, RpcError } from "../errors";
import { lectureIdOf } from "../lessons";
import type { Json } from "./fixtures";
import { addRule, ruleTakes, settleCalendars } from "./mockCalendar";
import type { JsonObject, MockJobs } from "./mockJobs";
import { courseInName, lessonNumberInName } from "./mockNames";

export interface LibraryMockContext {
  state: Map<string, Json>;
  emit: (method: string, params: Json) => void;
  jobs: MockJobs;
  now: () => Date;
}

const PATCH_FIELDS = new Set(["course", "number", "title", "date", "end", "timezone"]);
const WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T.+(Z|[+-]\d{2}:\d{2})$/;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const rows = (value: Json | undefined): JsonObject[] => (Array.isArray(value) ? value.filter(isObject) : []);
const ids = (value: Json | undefined): string[] => (Array.isArray(value) ? value.filter((id) => typeof id === "string") : []);
const text = (value: Json | undefined): string => (typeof value === "string" ? value : "");
const baseName = (path: string): string => path.split(/[\\/]/).pop() ?? path;

export function createLibraryMock(ctx: LibraryMockContext): Record<string, (params: unknown) => Json> {
  let counter = 0;

  const dataOf = (method: string): JsonObject => {
    const value = ctx.state.get(method);
    return isObject(value) && isObject(value.data) ? value.data : {};
  };
  const lessons = () => rows(dataOf("library.list").lessons);
  const changed = () => ctx.emit("library.changed", dataOf("library.list"));
  const refuse = (method: string, message: string) => new RpcError(method, RpcCode.CliError, message, { exitCode: 2, code: "REFUSED" });
  const available = (method: string, id: Json | undefined): JsonObject => {
    const row = lessons().find((lesson) => lesson.id === id && !lesson.hidden);
    if (!row) throw refuse(method, "Lezione non disponibile");
    return row;
  };

  /** lesson_registry._revision: files made for the old number wait for the student's confirmation. */
  const revision = (row: JsonObject, after: JsonObject): JsonObject => {
    if (row.course === after.course && row.number === after.number) return {};
    const old = lectureIdOf(text(row.course), typeof row.number === "number" ? row.number : null);
    const aliases = [...new Set([...ids(row.aliases), ...(old ? [`lesson:${old}`] : [])])];
    if (row.revision_required === true && row.review_original === after.number && row.course === after.course) return { aliases, revision_required: false, review_original: null };
    if (row.revision_required !== true && ids(row.transcript_ids).length === 0) return { aliases };
    return { aliases, revision_required: true, review_original: row.review_original ?? row.number ?? null };
  };

  const review = (method: string, edit: JsonObject): Json => {
    const row = available(method, edit.id);
    const known = edit.transcript ? ids(row.transcript_ids).includes(text(edit.transcript)) : ids(row.recording_ids).includes(text(edit.recording));
    if (!known) throw refuse(method, "Scegli una trascrizione di questa lezione");
    Object.assign(row, { revision_required: false, review_original: null }, edit.transcript ? { preferred_transcript: edit.transcript } : {});
    changed();
    return { exitCode: 0, data: { status: "OK", message: "Stato della lezione aggiornato." } };
  };

  const update = (edit: JsonObject): Json => {
    const method = "library.editLesson";
    const row = available(method, edit.id);
    const patch = isObject(edit.patch) ? edit.patch : {};
    if (!isObject(edit.patch) || Object.keys(patch).some((key) => !PATCH_FIELDS.has(key))) throw refuse(method, "Campi lezione non validi");
    const after: JsonObject = { ...row, ...patch };
    if (typeof after.course !== "string" || typeof after.number !== "number") throw refuse(method, "Scegli un corso e un numero da 1 a 999");
    if (typeof after.title !== "string" || !after.title.trim()) throw refuse(method, "Inserisci un titolo da 1 a 300 caratteri");
    for (const field of [patch.date, patch.end]) {
      if (field !== undefined && !(typeof field === "string" && WITH_OFFSET.test(field))) throw refuse(method, "La data deve includere il fuso orario");
    }
    const conflicts = lessons().filter((other) => other !== row && !other.hidden && other.course === after.course && other.number === after.number);
    const other = edit.conflict === "swap" && row.course === after.course ? conflicts[0] : undefined;
    if (conflicts.length > 0 && !other) return { exitCode: 0, data: { status: "CONFLICT", conflicts, message: "Numero occupato: confronta le lezioni." } };
    const token = `mock-${JSON.stringify([row, patch, edit.conflict ?? null])}`;
    if (edit.preview === true) {
      return { exitCode: 0, data: { status: "OK", token, new_id: row.id ?? null, before: { ...row }, after, affected: [{ ...row }], renames: dataOf(method).renames ?? [] } };
    }
    if (edit.token !== token) throw refuse(method, "I collegamenti sono cambiati. Aggiorna l’anteprima.");
    if (other) Object.assign(other, revision(other, { ...other, number: row.number ?? null }), { number: row.number ?? null });
    const { end, ...fields } = patch;
    Object.assign(row, revision(row, after), fields, end === undefined ? {} : { end_override: end });
    changed();
    return { exitCode: 0, data: { status: "OK", id: row.id ?? null, message: "Lezione aggiornata." } };
  };

  /** Two texts and no choice: the notes wait for the student. */
  const ask = (row: JsonObject) => {
    if (ids(row.transcript_ids).length > 1 && !row.preferred_transcript) row.revision_required = true;
  };

  const move = (method: string, recording: string, target: JsonObject) => {
    const texts = rows(dataOf("library.list").transcripts)
      .filter((transcript) => transcript.recording_id === recording)
      .map((transcript) => text(transcript.id));
    const taken = (id: string) => id === recording || texts.includes(id);
    const sources = lessons().filter((lesson) => ids(lesson.recording_ids).includes(recording));
    if (sources.length === 0) throw refuse(method, "Audio non trovato");
    if (sources.includes(target)) return;
    for (const source of sources) {
      source.recording_ids = ids(source.recording_ids).filter((id) => !taken(id));
      source.transcript_ids = ids(source.transcript_ids).filter((id) => !taken(id));
      if (source.recording_ids.length === 0 && source.transcript_ids.length === 0 && ids(source.event_ids).length === 0) source.hidden = true;
    }
    target.recording_ids = [...ids(target.recording_ids), recording];
    target.transcript_ids = [...ids(target.transcript_ids), ...texts];
    ask(target);
    changed();
  };

  const editLesson = (params: unknown): Json => {
    const method = "library.editLesson";
    const edit = isObject(params) && isObject(params.edit) ? params.edit : {};
    if (edit.action === "update") return update(edit);
    if (edit.action === "move-audio") {
      const recording = text(edit.recording);
      const token = `mock-${recording}-${text(edit.target)}`;
      if (edit.preview === true) {
        const follow = rows(dataOf("library.list").transcripts).filter((transcript) => transcript.recording_id === recording);
        return { exitCode: 0, data: { status: "OK", token, transcripts: follow.map((transcript) => text(transcript.title)) } };
      }
      if (edit.token !== undefined && edit.token !== token) throw refuse(method, "I collegamenti sono cambiati. Aggiorna l’anteprima.");
      if (edit.target === null) {
        const alone: JsonObject = { id: `lesson-alone-${recording}`, aliases: [`audio:${recording}`], course: null, number: null, title: baseName(text(recordingOf(method, recording).path)), date: null, recording_ids: [], transcript_ids: [], event_ids: [], not_recorded: false, hidden: false, revision_required: false };
        dataOf("library.list").lessons = [...lessons(), alone];
        move(method, recording, alone);
      } else move(method, recording, available(method, edit.target));
      return { exitCode: 0, data: { status: "OK", message: "Registrazione aggiornata." } };
    }
    if (edit.action === "review-sources" || edit.action === "prefer-transcript") return review(method, edit);
    if (edit.action === "move-transcript") {
      const [from, to, transcript] = [available(method, edit.id), available(method, edit.target), text(edit.transcript)];
      const known = rows(dataOf("library.list").transcripts).find((row) => row.id === transcript);
      if (!known || known.recording_id || !ids(from.transcript_ids).includes(transcript)) throw refuse(method, "Scegli un TXT indipendente e una lezione disponibile");
      from.transcript_ids = ids(from.transcript_ids).filter((id) => id !== transcript);
      if (from.preferred_transcript === transcript) from.preferred_transcript = null;
      to.transcript_ids = [...ids(to.transcript_ids), transcript];
      ask(to);
      changed();
      return { exitCode: 0, data: { status: "OK", files: [], message: "Stato della lezione aggiornato." } };
    }
    if (edit.action === "join-transcripts") {
      const row = available(method, edit.id);
      const library = dataOf("library.list");
      const chosen = ids(edit.transcripts).flatMap((id) => rows(library.transcripts).filter((transcript) => transcript.id === id));
      if (chosen.length < 2) throw refuse(method, "Per unirle servono almeno due trascrizioni diverse di questa lezione.");
      const parts = chosen.map((transcript) => text(transcript.title));
      const name = `Lezione ${typeof row.number === "number" ? row.number : ""} unita`;
      counter += 1;
      const id = `tmock${counter}`;
      library.transcripts = [...rows(library.transcripts), { ...chosen[0], id, recording_id: null, path: `~/Documents/MyNotes/Trascrizioni/${text(row.course)}/${name}.txt`, title: name, parts_titles: parts }];
      Object.assign(row, { transcript_ids: [...ids(row.transcript_ids), id], preferred_transcript: id, revision_required: false });
      changed();
      return { exitCode: 0, data: { status: "OK", parts } };
    }
    const row = lessons().find((lesson) => lesson.id === edit.id);
    if (row && ["cancelled", "uncancelled", "not-recorded", "recorded"].includes(text(edit.action))) {
      row[text(edit.action).endsWith("recorded") ? "not_recorded" : "cancelled"] = edit.action === "cancelled" || edit.action === "not-recorded";
      changed();
      return { exitCode: 0, data: { status: "OK", files: [], message: "Stato della lezione aggiornato." } };
    }
    if (!row || !["hide", "restore", "inventory", "delete"].includes(text(edit.action))) throw refuse(method, "Lezione non disponibile");
    const files = [...ids(row.recording_ids), ...ids(row.transcript_ids)];
    if (edit.action === "inventory") return { exitCode: 0, data: { status: "OK", files } };
    if (edit.action === "delete" && JSON.stringify(edit.files) !== JSON.stringify(files)) throw refuse(method, "I file sono cambiati. Riapri il riepilogo prima di eliminare.");
    const taken = (other: JsonObject) => other !== row && !other.hidden && Boolean(row.number) && other.course === row.course && other.number === row.number;
    if (edit.action === "restore" && lessons().some(taken)) throw refuse(method, "Il numero della lezione è occupato; libera il numero prima di ripristinare");
    row.hidden = edit.action !== "restore";
    changed();
    return { exitCode: 0, data: { status: "OK", files: [], message: "Stato della lezione aggiornato." } };
  };

  const importAudio = (params: unknown): Json => {
    const method = "library.importAudio";
    const library = dataOf("library.list");
    const inspected = rows(dataOf("library.inspectAudio").files);
    const imported = rows(isObject(params) ? params.items : undefined).map((item): JsonObject => {
      const name = baseName(text(item.path));
      const known = rows(library.recordings).find((recording) => baseName(text(recording.path)) === name);
      if (known) return { recording_id: known.id ?? null, duplicate: true, name };
      const file = inspected.find((entry) => entry.name === name);
      if (file?.duplicate === true) return { recording_id: `rmock-${name}`, duplicate: true, name };

      counter += 1;
      const id = `rmock${counter}`;
      const recordedAt = item.recorded_at ?? file?.recorded_at ?? ctx.now().toISOString();
      const target = item.target
        ? available(method, item.target)
        : lessons().find((lesson) => !lesson.hidden && item.lesson && lesson.course === item.course && lesson.number === item.lesson);
      const course = target?.course ?? item.course ?? null;
      const number = target?.number ?? item.lesson ?? null;
      const lectureId = lectureIdOf(typeof course === "string" ? course : null, typeof number === "number" ? number : null);
      library.recordings = [
        ...rows(library.recordings),
        { id, path: `~/Documents/MyNotes/Recordings/${name}`, title: name, status: "READY", course_code: course, lecture_id: lectureId, duration: file?.duration ?? 5400, created_at: recordedAt, recorded_at: recordedAt, transcription_status: null, can_transcribe: true, audio_available: true, association_state: course ? "ASSIGNED" : "UNASSIGNED", origin: "Importato" },
      ];
      if (target) target.recording_ids = [...ids(target.recording_ids), id];
      else {
        library.lessons = [
          ...lessons(),
          { id: `lesson-mock${counter}`, aliases: [`audio:${id}`], course, number, title: name, date: recordedAt, recording_ids: [id], transcript_ids: [], event_ids: [], not_recorded: false, hidden: false, revision_required: false },
        ];
      }
      return { recording_id: id, duplicate: false, name };
    });
    changed();
    return { exitCode: 0, data: { status: "OK", imported, message: imported.length === 1 ? "1 audio riconosciuto nella raccolta." : `${imported.length} audio riconosciuti nella raccolta.` } };
  };

  const importTranscript = (params: unknown): Json => {
    const request = isObject(params) ? params : {};
    const library = dataOf("library.list");
    const title = baseName(text(request.path));
    const name = title.replace(/\.[^.]+$/, "");
    const course = text(request.course) || null;
    const number = typeof request.lesson === "number" ? request.lesson : null;
    const lectureId = lectureIdOf(course, number);
    const target = lectureId ? lessons().find((lesson) => !lesson.hidden && lesson.course === course && lesson.number === number) : undefined;
    const existing = rows(library.transcripts).filter((transcript) => ids(target?.transcript_ids).includes(text(transcript.id)));
    const done = (duplicate: boolean, transcript: JsonObject): Json => ({ exitCode: 0, data: { status: "OK", transcript, lecture_id: lectureId, duplicate, message: `«${title}» è nella raccolta. L’originale resta dov’era.` } });
    const same = existing.find((transcript) => transcript.title === `${name}.txt`);
    if (same) return done(true, same);
    const written = target?.in_course_word === true;
    if ((existing.length > 0 || written) && request.replace !== true && request.join !== true) {
      const what = existing[0] ? `una trascrizione, «${text(existing[0].title)}»` : "i suoi appunti nel Word del corso";
      return { exitCode: 0, data: { status: "CONFLICT", code: "LESSON_HAS_TRANSCRIPT", lecture_id: lectureId, existing, in_course_word: written, message: `La lezione ${number} ha già ${what}. Non ho aggiunto nulla: scegli un altro numero, oppure conferma che vuoi usare «${title}» al suo posto. Quello che c’è resta conservato.` } };
    }
    counter += 1;
    const id = `tmock${counter}`;
    const created = ctx.now().toISOString();
    const parts = request.join === true && existing[0] ? [text(existing[0].title), `${name}.txt`] : null;
    const transcript: JsonObject = { id, path: `~/Documents/MyNotes/Trascrizioni/${course ?? "Dubbi"}/${name}.txt`, title: `${name}.txt`, status: "COMPLETED", course_code: course, recording_id: null, lecture_id: lectureId, created_at: created };
    library.transcripts = [...rows(library.transcripts), transcript];
    if (parts) library.transcripts = [...rows(library.transcripts), { ...transcript, id: `${id}-joined`, path: `~/Documents/MyNotes/Trascrizioni/${course ?? "Dubbi"}/Lezione ${number} unita.txt`, title: `Lezione ${number} unita.txt`, parts: { [text(existing[0]?.id)]: "", [id]: "" }, parts_titles: parts }];
    if (target) Object.assign(target, { transcript_ids: [...(parts ? [`${id}-joined`] : []), id, ...ids(target.transcript_ids)], preferred_transcript: parts ? `${id}-joined` : id });
    else {
      library.lessons = [
        ...lessons(),
        { id: `lesson-mock${counter}`, aliases: [], course, number, title: name, date: created, recording_ids: [], transcript_ids: [id], event_ids: [], not_recorded: false, hidden: false, revision_required: false },
      ];
    }
    changed();
    if (parts) return { exitCode: 0, data: { status: "OK", transcript, lecture_id: lectureId, duplicate: false, parts, message: `Le trascrizioni della lezione ${number} sono unite in quest’ordine: ${parts.map((part) => `«${part}»`).join(", ")}.` } };
    return done(false, transcript);
  };

  const recordingOf = (method: string, id: string): JsonObject => {
    const recording = rows(dataOf("library.list").recordings).find((row) => row.id === id);
    if (!recording) throw refuse(method, "Recording or event not found");
    return recording;
  };

  /**
   * As capture_associations.assign: every row or none, recordings and calendar events apart from
   * texts. A number of a lesson with its own audio is refused; a lesson without takes the recording.
   */
  const assign = (params: unknown): Json => {
    const method = "capture.assign";
    const asked = rows(isObject(params) && isObject(params.assignments) ? params.assignments.assignments : undefined);
    const library = dataOf("library.list");
    const events = rows(dataOf("capture.dashboard").events);
    const texts = asked.some((row) => "transcriptID" in row);
    if (asked.length === 0 || (texts && !asked.every((row) => "transcriptID" in row))) throw refuse(method, "Invia le associazioni TXT separatamente da quelle audio/calendario");
    const known = new Set(rows(dataOf("config.get").courses).map((course) => text(course.code)));
    const files = texts ? "transcript_ids" : "recording_ids";
    const plans = asked.map((row) => {
      const id = text(texts ? row.transcriptID : row.recordingID);
      const number = typeof row.lessonNumber === "number" ? row.lessonNumber : null;
      const event = texts ? undefined : events.find((candidate) => candidate.recordingID === id);
      const file = rows(texts ? library.transcripts : library.recordings).find((candidate) => candidate.id === id);
      if (!event && !file) throw refuse(method, "Questa registrazione non c’è più: aggiorna la pagina.");
      if (!known.has(text(row.courseCode))) throw refuse(method, "Scegli un corso dall’elenco e un numero di lezione da 1 a 999.");
      const lesson = lessons().find((candidate) => !candidate.hidden && ids(candidate[files]).includes(id));
      const holder = number === null ? undefined : lessons().find((candidate) => candidate !== lesson && !candidate.hidden && candidate.course === row.courseCode && candidate.number === number);
      if (holder && ids(holder[files]).length > 0) throw refuse(method, `La lezione ${number} di ${text(row.courseCode)} esiste già. Scegli un altro numero, oppure apri quella lezione per aggiungere questo audio o cambiarne il numero.`);
      return { row, id, number, event, file, lesson, holder };
    });
    const numbers = plans.filter((plan) => plan.number !== null).map((plan) => `${text(plan.row.courseCode)}-${plan.number}`);
    if (new Set(numbers).size < numbers.length) throw refuse(method, "Questa lezione ha già un’altra registrazione: scegli un altro numero, oppure sposta prima quella.");
    for (const { row, id, number, event, file, lesson, holder } of plans) {
      const course = text(row.courseCode);
      if (event) {
        Object.assign(event, { courseCode: course, lessonNumber: number });
        if (event.reasonCode === "NOT_A_LESSON") {
          Object.assign(event, { eligibility: "SCHEDULED", recordingEnabled: true });
          delete event.reasonCode;
        }
        if (event.reasonCode === "UNKNOWN_COURSE") {
          event.eligibility = "SCHEDULED";
          delete event.reasonCode;
        }
      }
      if (file) Object.assign(file, { course_code: course, association_state: "resolved", lecture_id: lectureIdOf(course, number) });
      if (isObject(row.rule)) {
        const source = rows(dataOf("capture.dashboard").sources).find((candidate) => candidate.sourceID === event?.sourceID);
        if (!source || source.importMode === "mapped") throw refuse(method, "Rules require a complete calendar source");
        const rule: JsonObject = { ...row.rule, courseCode: course };
        addRule(source, rule);
        for (const other of events) if (other !== event && other.sourceID === source.sourceID && ruleTakes(rule, text(other.title))) Object.assign(other, { courseCode: course, lessonNumber: null });
        settleCalendars(dataOf("capture.dashboard"));
      }
      if (holder) {
        holder[files] = [id];
        if (lesson) library.lessons = lessons().filter((candidate) => candidate !== lesson);
      } else if (lesson) Object.assign(lesson, { course, number });
    }
    changed();
    if (plans.some((plan) => plan.event)) ctx.emit("capture.changed", dataOf("capture.dashboard"));
    return { exitCode: 0, data: { status: "ASSIGNED", [texts ? "transcriptIDs" : "recordingIDs"]: plans.map((plan) => plan.id) } };
  };

  /** As capture_associations.pending: a whole course name in the title gives 2, its code 10. */
  const pending = (): Json => {
    const library = dataOf("library.list");
    const words = (value: string) => new Set(value.toLowerCase().match(/[a-z0-9]+/g) ?? []);
    const item = (row: JsonObject, key: "recordingID" | "transcriptID"): JsonObject => {
      const said = words(`${text(row.title)} ${baseName(text(row.path))}`);
      const candidateCourses = rows(dataOf("config.get").courses).flatMap((course): JsonObject[] => {
        const name = [...words(text(course.name))];
        const score = (said.has(text(course.code).toLowerCase()) ? 10 : 0) + (2 * name.filter((word) => said.has(word)).length) / Math.max(1, name.length);
        return score > 0 ? [{ courseCode: course.code ?? null, name: course.name ?? null, score, reasons: ["Nome o alias coerente"] }] : [];
      });
      candidateCourses.sort((a, b) => Number(b.score) - Number(a.score));
      return { [key]: row.id ?? null, title: row.title ?? null, courseCode: null, candidateCourses };
    };
    const loose = (value: Json | undefined) => rows(value).filter((row) => !row.course_code);
    return { exitCode: 0, data: { status: "OK", items: [...loose(library.recordings).map((row) => item(row, "recordingID")), ...loose(library.transcripts).map((row) => item(row, "transcriptID"))] } };
  };

  const readNames = (params: unknown): Json => {
    const courses = rows(dataOf("config.get").courses).map((course) => ({ code: text(course.code), name: text(course.name) }));
    const names = ids(isObject(params) ? params.names : undefined).map((name) => {
      const course = courseInName(name, courses);
      return { name, course, lesson: lessonNumberInName(name, courses.find(({ code }) => code === course)), sure: course !== null };
    });
    return { exitCode: 0, data: { names } };
  };

  const download = (params: unknown): Json => {
    const method = "library.download";
    const recording = recordingOf(method, text(isObject(params) ? params.recordingId : undefined));
    return ctx.jobs.quick(method, { recordingId: text(recording.id) }, () => {
      const answer = ctx.jobs.result(method, { status: "OK", message: "Audio disponibile sul computer." });
      if (answer.exitCode !== 0) return answer;
      Object.assign(recording, { audio_available: true, actions: ids(recording.actions).filter((action) => action !== "download") });
      changed();
      return answer;
    });
  };

  /** As the engine: the file must be in the folder of the recordings. */
  const relink = (params: unknown): Json => {
    const method = "library.relink";
    const request = isObject(params) ? params : {};
    const path = text(request.path);
    const folder = text(dataOf("library.list").folder);
    if (!folder || !path.startsWith(`${folder}/`)) throw refuse(method, "Scegli l’audio mancante nella raccolta configurata");
    const id = text(request.recordingId);
    const known = rows(dataOf("library.list").recordings).find((row) => row.id === id);
    if (known) Object.assign(known, { path, audio_available: true, actions: ids(known.actions).filter((action) => action !== "relink") });
    for (const lesson of lessons()) if (ids(lesson.recording_ids).includes(id)) lesson.audio_missing = false;
    changed();
    return { exitCode: 0, data: { status: "OK" } };
  };

  const leaveOut = (method: string, out: boolean) => (params: unknown): Json => {
    const recording = recordingOf(method, text(isObject(params) ? params.recordingId : undefined));
    Object.assign(recording, { source_excluded: out, can_transcribe: !out });
    changed();
    return { exitCode: 0, data: { status: "OK", recording_id: recording.id ?? null } };
  };

  /** Of the recordings of one lesson, this one is used from now on (audio_sources.py). */
  const prefer = (params: unknown): Json => {
    const chosen = recordingOf("library.preferAudio", text(isObject(params) ? params.recordingId : undefined));
    const lesson = rows(dataOf("library.list").lessons).find((row) => Array.isArray(row.recording_ids) && row.recording_ids.includes(chosen.id ?? null));
    for (const row of rows(dataOf("library.list").recordings)) if (row === chosen || (lesson && ids(lesson.recording_ids).includes(text(row.id)))) row.source_selected = row === chosen;
    changed();
    return { exitCode: 0, data: { status: "OK" } };
  };

  const enqueue = (params: unknown): Json => {
    const request = isObject(params) ? params : {};
    const asked = request.recordingId ? [text(request.recordingId)] : request.readyRecordings ? ids(request.readyRecordings) : null;
    const ready = rows(dataOf("library.list").recordings).filter((row) => row.can_transcribe === true && (row.transcription_status ?? "NOT_STARTED") === "NOT_STARTED" && (!asked || asked.includes(text(row.id))));
    const fixture = ctx.state.get("queue.enqueue");
    const data = isObject(fixture) && isObject(fixture.data) ? fixture.data : {};
    return { exitCode: 0, data: { status: "QUEUED", completed_reused: 0, skipped: [], notices: [], ...data, added: ready.length } };
  };

  return { "library.editLesson": editLesson, "library.importAudio": importAudio, "library.importTranscript": importTranscript, "capture.assign": assign, "capture.pending": pending, "library.readNames": readNames, "library.download": download, "library.relink": relink, "library.excludeAudio": leaveOut("library.excludeAudio", true), "library.restoreAudio": leaveOut("library.restoreAudio", false), "library.preferAudio": prefer, "queue.enqueue": enqueue };
}
