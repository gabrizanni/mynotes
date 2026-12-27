/**
 * Long jobs (notes, transcription, setup) tracked by the server's job registry.
 * Fed by `job.list` and the `job.started` / `job.progress` / `job.finished` notifications, each
 * turned into the app's Job by rpc/jobs.ts.
 */
import type { Job, MethodParams, NotificationParams, WordRestore } from "../../rpc";
import { RpcCode, RpcError } from "../../rpc/errors";
import { chainOf, finishedFields, isoTime, progressOf, runJob, settleApprovals, startedJob, toJob } from "../../rpc/jobs";
import { refusalOf } from "../../rpc/outcome";
import { failed, idle, loading, ready, type Load } from "../load";
import { attempt, succeed, type ActionResult } from "../result";
import type { SliceContext } from "../types";

export interface StageTiming {
  readonly stage: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
}

export interface JobsState {
  readonly load: Load;
  readonly byId: Readonly<Record<string, Job>>;
  /** Newest first. */
  readonly order: readonly string[];
  /** Stage history per job, for "elapsed time per stage" (never a percentage). */
  readonly stages: Readonly<Record<string, readonly StageTiming[]>>;
}

export const jobsInitial: JobsState = { load: idle, byId: {}, order: [], stages: {} };

function closeLast(timings: readonly StageTiming[], at: string): StageTiming[] {
  return timings.map((timing, index) => (index === timings.length - 1 && timing.finishedAt === null ? { ...timing, finishedAt: at } : timing));
}

export function jobsActions(ctx: SliceContext<"jobs">) {
  const upsert = (job: Job) =>
    ctx.set((state) => ({
      byId: settleApprovals({ ...state.byId, [job.jobId]: job }),
      order: state.order.includes(job.jobId) ? state.order : [job.jobId, ...state.order],
      stages: state.stages[job.jobId]
        ? state.stages
        : { ...state.stages, [job.jobId]: job.stage ? [{ stage: job.stage, startedAt: job.stageStartedAt ?? job.startedAt, finishedAt: null }] : [] },
    }));

  /** An earlier Word is back: what the finished runs of the course say of it no longer holds. */
  const settle = (course: string) =>
    ctx.set((state) => ({ byId: Object.fromEntries(Object.entries(state.byId).map(([id, job]) => [id, job.courseCode === course && job.state !== "running" ? { ...job, settled: true } : job])) }));

  return {
    refresh: async () => {
      ctx.set({ load: ctx.get().order.length ? ctx.get().load : loading });
      try {
        const { jobs } = await ctx.rpc.call("job.list");
        // The newest comes first in the list, and `upsert` puts each job before the others.
        for (const record of [...jobs].reverse()) upsert(toJob(record));
        ctx.set({ load: ready });
      } catch (error) {
        ctx.set({ load: failed(error) });
      }
    },
    started: (event: NotificationParams<"job.started">) => {
      // A job the list already holds (fetched after it started) keeps what the list said.
      if (ctx.get().byId[event.jobId]) return;
      upsert(startedJob(event, new Date()));
    },
    progress: (event: NotificationParams<"job.progress">) => {
      ctx.set((state) => {
        const job = state.byId[event.jobId];
        if (!job) return {};
        const at = isoTime(event.at) ?? new Date().toISOString();
        const chain = chainOf(event) ?? job.chain ?? null;
        // Each lesson goes through the same stages: those of the one before are over.
        const history = chain && job.chain && chain.lectureId !== job.chain.lectureId ? [] : (state.stages[event.jobId] ?? []);
        const last = history[history.length - 1];
        const timings = last?.stage === event.stage ? history : [...closeLast(history, at), { stage: event.stage, startedAt: at, finishedAt: null }];
        return {
          byId: { ...state.byId, [job.jobId]: { ...job, stage: event.stage, detail: event.detail ?? null, stageStartedAt: at, chain, progress: progressOf(event), ...(event.batch_id ? { batchId: event.batch_id } : {}) } },
          stages: { ...state.stages, [job.jobId]: timings },
        };
      });
    },
    finished: (event: NotificationParams<"job.finished">) => {
      ctx.set((state) => {
        const job = state.byId[event.jobId];
        if (!job) return {};
        const at = new Date().toISOString();
        return {
          byId: settleApprovals({ ...state.byId, [job.jobId]: { ...job, ...finishedFields(event, at) } }),
          stages: { ...state.stages, [job.jobId]: closeLast(state.stages[job.jobId] ?? [], at) },
        };
      });
    },
    runNotes: async (params: MethodParams<"notes.run">): Promise<string> => {
      const { jobId } = await ctx.rpc.call("notes.run", params);
      return jobId;
    },
    processLesson: async (params: MethodParams<"lesson.process">): Promise<string> => {
      const { jobId } = await ctx.rpc.call("lesson.process", params);
      return jobId;
    },
    cancel: async (jobId: string) => {
      await ctx.rpc.call("job.cancel", { jobId });
    },
    undoLastUpdate: (course: string) =>
      attempt(async () => {
        const { data } = await ctx.rpc.call("notes.undo", { course });
        settle(course);
        return data;
      }),
    /** The course Word is not where it was: what MyNotes kept of it goes back in its place. `error`: the engine's own words, or "". */
    bringBackWord: async (course: string): Promise<ActionResult<WordRestore>> => {
      try {
        return succeed((await runJob(ctx.rpc, "course.restoreWord", { code: course })).data);
      } catch (error) {
        const said = refusalOf(error)?.message ?? (error instanceof RpcError && error.code === RpcCode.CliError ? error.message : "");
        return { ok: false, error: typeof said === "string" ? said : "", cause: error };
      }
    },
    /** A saved copy of the Word as a file of its own, to read before choosing: the saved copy itself is never opened. */
    copyWord: (backupId: string) => attempt(async () => (await ctx.rpc.call("notes.restore", { backupId, copy: true })).data),
    restoreWord: (course: string, backupId: string) =>
      attempt(async () => {
        const { data } = await ctx.rpc.call("notes.restore", { backupId });
        settle(course);
        return data;
      }),
  };
}
