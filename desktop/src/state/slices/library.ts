/** Lessons, recordings and transcripts (`library.list`, pushed by `library.changed`). */
import type { AudioImportItem, Library, LibraryLesson } from "../../rpc";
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
  const move = async (recordingId: string, registryId: string) => {
    await ctx.rpc.call("library.editLesson", { edit: { action: "move-audio", recording: recordingId, target: registryId } });
    await refresh();
  };

  return {
    apply: (library: Library) => {
      ctx.set({ library, load: ready });
    },
    refresh,
    /**
     * Copy one audio file into a lesson. The engine recognizes bytes it already has and leaves them
     * where they are: a recording no lesson uses is moved here, one that another lesson uses is not.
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
        const inUse = owners.find((lesson) => !lesson.hidden && lesson.course);
        if (inUse) return { kind: "elsewhere", recordingId: audio.recording_id, lesson: inUse };
        if (!registryId) throw new Error("the lesson is not in the library yet");
        await move(audio.recording_id, registryId);
        return { kind: "linked" };
      }),
    /** Take a recording from the lesson that has it; its transcript follows. */
    moveRecording: (recordingId: string, registryId: string) => attempt(() => move(recordingId, registryId)),
    inspectAudio: (paths: readonly string[]) => attempt(async () => (await ctx.rpc.call("library.inspectAudio", { paths: [...paths] })).data.files),
    importAudio: (items: readonly AudioImportItem[]) => attempt(async () => (await ctx.rpc.call("library.importAudio", { items: [...items] })).data),
    verifyFiles: () => attempt(async () => (await ctx.rpc.call("library.verify")).data),
    assignCourse: (recording: string, course: string, lesson?: number) =>
      attempt(async () => (await ctx.rpc.call("library.associate", lesson ? { recordingId: recording, course, lesson } : { recordingId: recording, course })).data),
  };
}
