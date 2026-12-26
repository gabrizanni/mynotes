/** Recorder snapshot (`capture.dashboard`, pushed by `capture.changed`). */
import { refusalOf, RpcCode, RpcError, type CaptureDashboard, type CaptureSettingsPatch, type LessonInput, type LessonPatch, type MethodParams } from "../../rpc";
import { runJob } from "../../rpc/jobs";
import { recoverAudio, startRecording } from "../../rpc/recorder";
import { failed, idle, loading, ready, type Load } from "../load";
import { attempt } from "../result";
import type { SliceContext } from "../types";

export interface CaptureState {
  readonly load: Load;
  readonly dashboard: CaptureDashboard | null;
  /** A start/stop request is waiting for the recorder's acknowledgement. */
  readonly pendingAction: "start" | "stop" | null;
  /** The last recording asked for did not start: kept until the next try, because a lesson is being lost. */
  readonly startFailure: { readonly cause: unknown } | null;
}

/** The words of a title, or with `exact` the whole name of a series, whatever the number of the lesson. */
export type NameRule = { readonly match: string; readonly exact?: true };

export const captureInitial: CaptureState = { load: idle, dashboard: null, pendingAction: null, startFailure: null };

export function captureActions(ctx: SliceContext<"capture">) {
  const refresh = async () => {
    ctx.set({ load: ctx.get().dashboard ? ctx.get().load : loading });
    try {
      const { data } = await ctx.rpc.call("capture.dashboard");
      ctx.set({ dashboard: data, load: ready });
    } catch (error) {
      ctx.set({ load: failed(error) });
    }
  };
  return {
    apply: (dashboard: CaptureDashboard) => {
      ctx.set({ dashboard, load: ready });
    },
    refresh,
    start: async (params: MethodParams<"capture.start">) => {
      ctx.set({ pendingAction: "start", startFailure: null });
      const result = await attempt(() => startRecording(ctx.rpc, params));
      ctx.set({ pendingAction: null, startFailure: result.ok ? null : { cause: result.cause } });
      return result;
    },
    stop: async () => {
      ctx.set({ pendingAction: "stop" });
      const result = await attempt(() => ctx.rpc.call("capture.stop"));
      ctx.set({ pendingAction: null });
      return result;
    },
    // `capture.changed` after each change; patches below only make the UI answer at once.
    addLesson: (lesson: LessonInput) => attempt(async () => (await ctx.rpc.call("capture.addLesson", { lesson })).data),
    editLesson: (event: string, patch: LessonPatch) => attempt(async () => (await ctx.rpc.call("capture.editLesson", { event, patch })).data),
    resetLesson: (event: string) => attempt(async () => (await ctx.rpc.call("capture.resetLesson", { event })).data),
    /**
     * Put lessons of the calendar in a course. `rule`: from now on the calendars that take rules give it to
     * every lesson with this name. `later`: one of them is being recorded, and nothing was changed.
     */
    assignCourse: (lessons: ReadonlyArray<{ readonly recordingId: string; readonly takesRules: boolean }>, courseCode: string, rule: NameRule | null) =>
      attempt(async (): Promise<"assigned" | "later"> => {
        const save = (number: { lessonNumber?: null }) =>
          ctx.rpc.call("capture.assign", {
            assignments: { assignments: lessons.map(({ recordingId, takesRules }) => ({ recordingID: recordingId, courseCode, ...number, ...(rule && takesRules ? { rule } : {}) })) },
          });
        try {
          try {
            // The engine reads the number in the name of a lesson; more with one name would all have the same.
            await save(lessons.length > 1 ? { lessonNumber: null } : {});
          } catch (error) {
            if (lessons.length > 1 || !(error instanceof RpcError) || error.code !== RpcCode.CliError) throw error;
            // Another lesson has that number: this one gets its own later.
            await save({ lessonNumber: null });
          }
        } catch (error) {
          if (refusalOf(error)?.status === "DEFERRED") return "later";
          throw error;
        }
        await refresh();
        return "assigned";
      }),
    // Job lane (docs/SERVE.md): each resolves when `job.finished` carries the command's answer.
    syncCalendars: (source?: string) =>
      attempt(async () => (await runJob(ctx.rpc, "capture.sync", source ? { source } : {})).data),
    connectCalendar: (source: MethodParams<"capture.connect">["source"]) =>
      attempt(async () => (await runJob(ctx.rpc, "capture.connect", { source })).data),
    removeCalendar: (source: string) =>
      attempt(async () => {
        const { data } = await ctx.rpc.call("capture.unsubscribe", { source });
        const dashboard = ctx.get().dashboard;
        if (dashboard) ctx.set({ dashboard: { ...dashboard, sources: dashboard.sources.filter((item) => item.sourceID !== source) } });
        return data;
      }),
    /** What is recorded of a calendar: only the lessons of the courses, or every event with a time. */
    setImportMode: (source: string, mode: "courses" | "all_timed") =>
      attempt(async () => {
        const { data } = await ctx.rpc.call("capture.setImportMode", { source, mode });
        await refresh();
        // The choice is saved. The events that a `mapped` calendar never read come with its next refresh, if not with this one.
        if (data.refresh) void runJob(ctx.rpc, "capture.sync", { source }).then(refresh, () => undefined);
        return data;
      }),
    /** What has this name in a calendar is not a lesson. */
    excludeTitle: (source: string, title: string) =>
      attempt(async () => {
        const { data } = await ctx.rpc.call("capture.excludeTitle", { source, title });
        await refresh();
        return data;
      }),
    /** What has these words in its title is of this course: how many are recorded for them, when the engine says it. */
    addSearch: (source: string, course: string, text: string) =>
      attempt(async () => {
        const { data } = await ctx.rpc.call("capture.addSearch", { source, course, text });
        await refresh();
        return data.records ?? null;
      }),
    removeSearch: (source: string, text: string) =>
      attempt(async () => {
        const { data } = await ctx.rpc.call("capture.removeSearch", { source, text });
        await refresh();
        return data;
      }),
    configure: (config: CaptureSettingsPatch) =>
      attempt(async () => {
        const { data } = await ctx.rpc.call("capture.configure", { config });
        const dashboard = ctx.get().dashboard;
        if (dashboard) ctx.set({ dashboard: { ...dashboard, ...config } });
        return data;
      }),
    /** Recorder on/off (`capture enable|disable`, job lane: it installs or removes an OS service). */
    setEnabled: (enabled: boolean) =>
      attempt(async () => {
        const { data } = await runJob(ctx.rpc, enabled ? "capture.enable" : "capture.disable", undefined);
        const dashboard = ctx.get().dashboard;
        if (dashboard) ctx.set({ dashboard: { ...dashboard, enabled } });
        return data;
      }),
    /** Automatic recording of scheduled lessons (`capture resume|pause`). */
    setAutomatic: (automatic: boolean) =>
      attempt(async () => {
        const { data } = await ctx.rpc.call(automatic ? "capture.resume" : "capture.pause");
        const dashboard = ctx.get().dashboard;
        if (dashboard) ctx.set({ dashboard: { ...dashboard, paused: !automatic } });
        return data;
      }),
    testMicrophone: () => attempt(async () => (await ctx.rpc.call("capture.test")).data),
    /** The student heard the test: `capture.dashboard` has it as confirmed from now on. */
    confirmTest: (audio: string) => attempt(async () => (await ctx.rpc.call("capture.confirmTest", { audio, audibleConfirmed: true })).data),
    /** `session`: one attempt only, when a lesson has more than one. Ends with how it went, in the engine's words. */
    recoverAudio: (session?: string) => attempt(() => recoverAudio(ctx.rpc, session)),
  };
}
