/** Lessons, recordings and transcripts (`library.list`, pushed by `library.changed`). */
import { refusalOf, RpcCode, RpcError, type AudioImportItem, type AudioInspection, type Library, type LibraryLesson, type MethodParams, type NameRead, type PendingAssignments } from "../../rpc";
import { runJob } from "../../rpc/jobs";
import { failed, idle, loading, ready, type Load } from "../load";
import { attempt } from "../result";
import type { SliceContext } from "../types";

export interface LibraryState {
  readonly load: Load;
  readonly library: Library | null;
}

/** The lesson a recording joins; `registryId` is null when only the calendar knows it. */
export interface LinkTarget {
  readonly registryId: string | null;
  readonly courseCode: string | null;
  readonly number: number | null;
}

/** `elsewhere`: the audio already belongs to `lesson`; nothing changed until the student agrees. */
export type LinkOutcome = { readonly kind: "linked" | "already" } | { readonly kind: "elsewhere"; readonly recordingId: string; readonly lesson: LibraryLesson };

/** A recording on its way to another lesson, or out of its own: `transcripts` are the texts that go with it. */
export interface AudioMove {
  readonly recordingId: string;
  readonly target: string | null;
  readonly transcripts: readonly string[];
  readonly token?: string;
}

/** `taken`: `lesson` has the removed one's number now, so nothing was restored. */
export type RestoreOutcome = { readonly kind: "restored" } | { readonly kind: "taken"; readonly lesson: LibraryLesson };

/**
 * `taken`: another lesson has the number asked for, and `later`: the engine is still busy with one of
 * them; neither put them in the course.
 */
export type AssignOutcome = { readonly kind: "assigned" } | { readonly kind: "later" } | { readonly kind: "taken"; readonly number: number };

export type AssignmentRow = MethodParams<"capture.assign">["assignments"]["assignments"][number];

/**
 * `taken`: the lesson has another text, or its notes (`written`), and nothing was added; asking again
 * with `replace` is the student's choice of this one. `refused`: the engine cannot read the file.
 * Both `message`s are the engine's, in Italian.
 */
export type TranscriptOutcome =
  | { readonly kind: "added" | "already" }
  /** One text now, from these parts in this order. */
  | { readonly kind: "joined"; readonly parts: readonly string[] }
  /** `hasText`: there is a text this one can follow, not only notes. */
  | { readonly kind: "taken"; readonly written: boolean; readonly hasText: boolean; readonly message: string | null }
  | { readonly kind: "refused"; readonly message: string };

/** `refused`: the files the engine cannot take, each with its own words for why. */
export interface InspectedAudio {
  readonly files: AudioInspection[];
  readonly refused: ReadonlyArray<{ readonly path: string; readonly reason: string }>;
}

export const libraryInitial: LibraryState = { load: idle, library: null };

export function libraryActions(ctx: SliceContext<"library">) {
  const refresh = async () => {
    ctx.set({ load: ctx.get().library ? ctx.get().load : loading });
    try {
      const { data } = await ctx.rpc.call("library.list");
      ctx.set({ library: data, load: ready });
    } catch (error) {
      ctx.set({ load: failed(error) });
    }
  };
  const edit = async (request: MethodParams<"library.editLesson">["edit"]) => {
    const { data } = await ctx.rpc.call("library.editLesson", { edit: request });
    await refresh();
    return data;
  };
  const move = async (recordingId: string, registryId: string) => {
    await edit({ action: "move-audio", recording: recordingId, target: registryId });
  };

  return {
    apply: (library: Library) => {
      ctx.set({ library, load: ready });
    },
    refresh,
    /**
     * Copy one audio file into a lesson. The engine recognizes bytes it already has and leaves them
     * where they are: a recording still to be sorted is moved here; one that another lesson has,
     * even one the student removed, only after they agree (`moveRecording`).
     */
    linkRecording: (path: string, target: LinkTarget) =>
      attempt(async (): Promise<LinkOutcome> => {
        const { registryId, courseCode, number } = target;
        const place = registryId ? { target: registryId } : { ...(courseCode ? { course: courseCode } : {}), ...(number ? { lesson: number } : {}) };
        const { data } = await ctx.rpc.call("library.importAudio", { items: [{ path, ...place }] });
        await refresh();
        const audio = data.imported?.[0];
        if (!audio) throw new Error("import-audio answered without the recording");
        if (!audio.duplicate) return { kind: "linked" };
        const owners = (ctx.get().library?.lessons ?? []).filter((lesson) => lesson.recording_ids.includes(audio.recording_id));
        if (owners.some((lesson) => lesson.id === registryId)) return { kind: "already" };
        const inUse = owners.find((lesson) => !lesson.hidden && lesson.course) ?? owners.find((lesson) => lesson.hidden);
        if (inUse) return { kind: "elsewhere", recordingId: audio.recording_id, lesson: inUse };
        if (!registryId) throw new Error("the lesson is not in the library yet");
        await move(audio.recording_id, registryId);
        return { kind: "linked" };
      }),
    /** Take a recording from the lesson that has it; its transcript follows. */
    moveRecording: (recordingId: string, registryId: string) => attempt(() => move(recordingId, registryId)),
    /**
     * Take a lesson out of the lists; `restoreLesson` brings it back. `forGood`: one that has
     * nothing. The engine is asked first, and with files of its own nothing changes: `hasFiles`.
     */
    removeLesson: (registryId: string, forGood: boolean) =>
      attempt(async (): Promise<"removed" | "hasFiles"> => {
        if (forGood) {
          const files = (await ctx.rpc.call("library.editLesson", { edit: { action: "inventory", id: registryId } })).data.files ?? [];
          if (files.length > 0) return "hasFiles";
        }
        await ctx.rpc.call("library.editLesson", { edit: forGood ? { action: "delete", id: registryId, files: [] } : { action: "hide", id: registryId } });
        await refresh();
        return "removed";
      }),
    /** Bring back a removed lesson. */
    restoreLesson: (registryId: string) =>
      attempt(async (): Promise<RestoreOutcome> => {
        try {
          await ctx.rpc.call("library.editLesson", { edit: { action: "restore", id: registryId } });
        } catch (error) {
          // The engine says why only in words: look for the one reason the student can act on.
          await refresh();
          const lessons = ctx.get().library?.lessons ?? [];
          const removed = lessons.find((lesson) => lesson.id === registryId);
          const holder = lessons.find((lesson) => !lesson.hidden && lesson.id !== registryId && removed?.course && removed.number && lesson.course === removed.course && lesson.number === removed.number);
          if (!holder) throw error;
          return { kind: "taken", lesson: holder };
        }
        await refresh();
        return { kind: "restored" };
      }),
    /** Which of its texts the lesson uses. The others stay. */
    preferTranscript: (registryId: string, transcript: string) => attempt(() => edit({ action: "prefer-transcript", id: registryId, transcript })),
    /** Give a text that has no audio of its own to another lesson. */
    moveTranscript: (registryId: string, transcript: string, target: string) => attempt(() => edit({ action: "move-transcript", id: registryId, transcript, target })),
    /** One text from several parts, in this order; answers with their names. */
    joinTranscripts: (registryId: string, transcripts: readonly string[]) =>
      attempt(async () => (await edit({ action: "join-transcripts", id: registryId, transcripts: [...transcripts] })).parts ?? []),
    /** What would follow this recording to `target` (null: out of its lesson); nothing changes yet. */
    previewMove: (recordingId: string, target: string | null) =>
      attempt(async (): Promise<AudioMove> => {
        const { data } = await ctx.rpc.call("library.editLesson", { edit: { action: "move-audio", recording: recordingId, target, preview: true } });
        return { recordingId, target, transcripts: data.transcripts ?? [], ...(data.token ? { token: data.token } : {}) };
      }),
    /** The move the student saw in the preview; refused if the lessons changed since. */
    moveAudio: ({ recordingId, target, token }: AudioMove) => attempt(() => edit({ action: "move-audio", recording: recordingId, target, ...(token ? { token } : {}) })),
    /** Leave a recording out of its lesson, or take it back in. The file stays where it is. */
    leaveOut: (recordingId: string, out: boolean) =>
      attempt(async () => {
        await ctx.rpc.call(out ? "library.excludeAudio" : "library.restoreAudio", { recordingId });
        await refresh();
      }),
    /** Mark a lesson as cancelled, or as not recorded, or take the mark back. Nothing it has is touched. */
    markLesson: (registryId: string, mark: "cancelled" | "notRecorded", on: boolean) =>
      attempt(async () => {
        const action = mark === "cancelled" ? (on ? "cancelled" : "uncancelled") : on ? "not-recorded" : "recorded";
        await ctx.rpc.call("library.editLesson", { edit: { action, id: registryId } });
        await refresh();
      }),
    /**
     * After a new number: the transcript, or while there is none the recording, that is right for
     * the lesson. The engine writes no notes for it until then.
     */
    confirmSources: (registryId: string, source: { transcript: string } | { recording: string }) =>
      attempt(async () => {
        await ctx.rpc.call("library.editLesson", { edit: { action: "review-sources", id: registryId, ...source } });
        await refresh();
      }),
    /** Bring a recording that is only in the cloud onto this computer. */
    downloadAudio: (recordingId: string) =>
      attempt(async () => {
        await runJob(ctx.rpc, "library.download", { recordingId });
        await refresh();
      }),
    /** The file of a recording was moved: this is where it is now. */
    relinkAudio: (recordingId: string, path: string) =>
      attempt(async () => {
        await ctx.rpc.call("library.relink", { recordingId, path });
        await refresh();
      }),
    /** The engine refuses the whole list for one bad file, without naming it: then they go one by one. */
    inspectAudio: (paths: readonly string[]) =>
      attempt(async (): Promise<InspectedAudio> => {
        const inspect = async (some: readonly string[]) => (await ctx.rpc.call("library.inspectAudio", { paths: [...some] })).data.files;
        const reasonOf = (error: unknown): string => {
          if (error instanceof RpcError && error.code === RpcCode.CliError) return error.message;
          throw error; // The engine did not answer: nothing is known about the files.
        };
        try {
          return { files: await inspect(paths), refused: [] };
        } catch (error) {
          const reason = reasonOf(error);
          if (paths.length === 1) return { files: [], refused: paths.map((path) => ({ path, reason })) };
        }
        const files: AudioInspection[] = [];
        const refused: Array<{ path: string; reason: string }> = [];
        for (const path of paths) {
          try {
            files.push(...(await inspect([path])));
          } catch (error) {
            refused.push({ path, reason: reasonOf(error) });
          }
        }
        return { files, refused };
      }),
    importAudio: (items: readonly AudioImportItem[]) => attempt(async () => (await ctx.rpc.call("library.importAudio", { items: [...items] })).data),
    /** Copy the text of a transcript the student has into a lesson; the file stays where it is. */
    importTranscript: (request: MethodParams<"library.importTranscript">) =>
      attempt(async (): Promise<TranscriptOutcome> => {
        try {
          const { data } = await ctx.rpc.call("library.importTranscript", request);
          await refresh();
          if (data.parts && data.parts.length > 1) return { kind: "joined", parts: data.parts };
          return { kind: data.duplicate ? "already" : "added" };
        } catch (error) {
          const refusal = refusalOf(error);
          if (error instanceof RpcError && error.code === RpcCode.CliError) return { kind: "refused", message: error.message };
          if (refusal?.status !== "CONFLICT") throw error;
          return { kind: "taken", written: refusal.in_course_word === true, hasText: Array.isArray(refusal.existing) && refusal.existing.length > 0, message: typeof refusal.message === "string" ? refusal.message : null };
        }
      }),
    verifyFiles: () => attempt(async () => (await ctx.rpc.call("library.verify")).data),
    /** What these file names say, by the engine's rule: only a help, so nothing when it can't say. */
    readNames: async (names: readonly string[]): Promise<ReadonlyMap<string, NameRead>> => {
      try {
        const { data } = names.length > 0 ? await ctx.rpc.call("library.readNames", { names: [...names] }) : { data: { names: [] } };
        return new Map(data.names.map((read) => [read.name, read]));
      } catch {
        return new Map();
      }
    },
    /** What the engine knows about the recordings and texts without a course: only a help, so nothing when it can't say. */
    pendingAssignments: async (): Promise<PendingAssignments | null> => {
      try {
        return (await ctx.rpc.call("capture.pending")).data;
      } catch {
        return null;
      }
    },
    /**
     * Put recordings and texts in a course. `assigned` is what the library then shows, whatever the
     * engine said. No transcription starts.
     */
    assign: (rows: readonly AssignmentRow[]) =>
      attempt(async (): Promise<AssignOutcome> => {
        let refused: Error | null = null;
        let busy = false;
        for (const part of [rows.filter((row) => !row.transcriptID), rows.filter((row) => row.transcriptID)]) {
          if (part.length === 0) continue;
          try {
            await ctx.rpc.call("capture.assign", { assignments: { assignments: part } });
          } catch (error) {
            busy = refusalOf(error)?.status === "DEFERRED";
            refused = error instanceof Error ? error : new Error(String(error));
            break;
          }
        }
        await refresh();
        const { library } = ctx.get();
        const lessons = (library?.lessons ?? []).filter((candidate) => !candidate.hidden);
        const lessonOf = (row: AssignmentRow) => lessons.find((lesson) => (row.transcriptID ? lesson.transcript_ids.includes(row.transcriptID) : lesson.recording_ids.includes(row.recordingID ?? "")));
        const fileOf = (row: AssignmentRow) => (row.transcriptID ? library?.transcripts?.find((text) => text.id === row.transcriptID) : library?.recordings.find((recording) => recording.id === row.recordingID));
        const left = rows.filter((row) => (lessonOf(row)?.course ?? fileOf(row)?.course_code) !== row.courseCode);
        if (left.length === 0 && refused === null) return { kind: "assigned" };
        if (busy) return { kind: "later" };
        const taken = left.find((row) => row.lessonNumber && lessons.some((lesson) => lesson !== lessonOf(row) && lesson.course === row.courseCode && lesson.number === row.lessonNumber));
        if (taken?.lessonNumber) return { kind: "taken", number: taken.lessonNumber };
        throw refused ?? new Error("the library does not show the recording in the course");
      }),
  };
}
