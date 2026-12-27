/**
 * What "done" means, for every command, in one place.
 *
 * A command can refuse without an RPC error: `{exitCode: 1, data: {status: "NEEDS_SELECTION"}}`, or
 * exit code 0 with `DEFERRED`. So the client compares each answer with this table before a screen
 * sees it (`client.ts` for direct calls, `jobs.ts` for jobs) and throws `RpcCode.NotDone` for any
 * other one. A resolved call therefore means the change was made, and a screen can say so without
 * reading the status itself; the few that act on a refusal read it back with `refusalOf`.
 *
 * Only the listed statuses count: a status nobody has declared is not a success. Leaving a new
 * command out of the table is a type error, and outcome.test.ts fails too.
 */
import { RpcCode, RpcError } from "./errors";
import type { JobMethod, MethodName, MethodResult } from "./schema";

/** Methods that answer with a command's `{exitCode, data}`, at once or when their job ends. */
export type CommandMethod = { [M in MethodName]: MethodResult<M> extends { exitCode: number } ? M : never }[MethodName] | JobMethod;

type Bag = Readonly<Record<string, unknown>>;

export interface Changes {
  /** The `data.status` values that mean the change was made; `null` when the command prints none. */
  readonly done: readonly (string | null)[];
  /** Requests that only ask what would happen: their answer is read, whatever it says. */
  readonly asks?: (params: Bag) => boolean;
  /** Answers with a good status that changed nothing they were asked to. */
  readonly nothing?: (data: Bag) => boolean;
}

/** `"reads"`: the command changes nothing, so the screen reads the answer as it is. */
export type Outcome = "reads" | Changes;

const count = (value: unknown): number => (typeof value === "number" ? value : 0);

export const outcomes: Readonly<Record<CommandMethod, Outcome>> = {
  "doctor.get": "reads",
  "provider.status": "reads",
  "config.get": "reads",
  "preferences.get": "reads",
  "models.catalog": "reads",
  "style.show": "reads",
  "capture.dashboard": "reads",
  "capture.pending": "reads",
  "queue.status": "reads",
  "library.list": "reads",
  "library.inspectAudio": "reads",
  "library.readNames": "reads",
  "library.transcript": "reads",
  "notes.plan": "reads",
  "notes.batchStatus": "reads",
  "notes.history": "reads",
  "feedback.technical": "reads",
  "feedback.pending": "reads",
  "update.check": "reads",

  // These print what they saved, without a status.
  "profile.save": { done: [null] },
  "preferences.saveModels": { done: [null] },
  "style.edit": { done: [null] },
  "style.preview": { done: [null] },

  // `course add` prints the course alone when it takes the answers of the first setup.
  "course.add": { done: ["ADDED", "EXISTS", null] },
  // Without `expectedRevision` it prints a sentence, so there is no `data` at all.
  "course.edit": { done: ["SAVED", null] },
  // `ALREADY_THERE`: the file is back, and nothing was touched.
  "course.restoreWord": { done: ["RESTORED", "REBUILT", "ALREADY_THERE"] },
  "config.restore": { done: ["RESTORED", "RESET", "ALREADY_FINE"] },
  "workspace.create": { done: [null] },
  "course.link": { done: ["LINKED"], asks: (params) => params.dryRun === true },

  // Any other status is the list from before, with what kept it from being read again.
  "models.refresh": { done: ["ready"] },

  // The recorder confirms later, with `capture.requestCompleted` and the dashboard.
  "capture.start": { done: ["PENDING"] },
  "capture.stop": { done: ["PENDING"] },
  "capture.test": { done: ["PENDING"] },
  "capture.recover": { done: ["PENDING"] },
  "capture.confirmTest": { done: ["VERIFIED"] },
  "capture.configure": { done: ["CONFIGURED"] },
  "capture.connect": { done: ["CONNECTED"] },
  "capture.unsubscribe": { done: ["UNSUBSCRIBED"] },
  "capture.setImportMode": { done: ["UPDATED"] },
  "capture.excludeTitle": { done: ["EXCLUDED"] },
  "capture.addSearch": { done: ["SAVED"] },
  "capture.removeSearch": { done: ["REMOVED"] },
  "capture.sync": { done: ["SYNCED"] },
  "capture.enable": { done: ["ENABLED"] },
  "capture.disable": { done: ["DISABLED"] },
  "capture.pause": { done: ["PAUSED"] },
  "capture.resume": { done: ["RESUMED"] },
  "capture.assign": { done: ["ASSIGNED"] },
  "capture.addLesson": { done: ["ADDED"] },
  "capture.editLesson": { done: ["UPDATED"] },
  "capture.resetLesson": { done: ["RESET"] },

  "queue.pause": { done: ["PAUSED"] },
  "queue.resume": { done: ["RESUMED"] },
  // It answers with the state the queue is in.
  "queue.configure": { done: ["PAUSED", "RESUMED"] },
  "queue.clear": { done: ["OK"] },
  "queue.job": { done: ["OK"] },
  "queue.enqueue": {
    done: ["QUEUED"],
    nothing: (data) => count(data.added) + count(data.completed_reused) === 0 && Array.isArray(data.skipped) && data.skipped.length > 0,
  },

  "library.importAudio": { done: ["OK"] },
  // `CONFLICT`: the lesson has another text or its notes, and the student chooses.
  "library.importTranscript": { done: ["OK"] },
  "library.verify": { done: ["OK"] },
  "library.finish": { done: ["OK"] },
  "library.preferAudio": { done: ["OK"] },
  "library.playable": { done: ["OK"] },
  "library.relink": { done: ["OK"] },
  "library.excludeAudio": { done: ["OK"] },
  "library.restoreAudio": { done: ["OK"] },
  "library.download": { done: ["OK"] },
  // `DEFERRED`: the engine kept the choice for later, so the recording has no course yet.
  // `CONFLICT` can answer a save too, when the number was taken after the preview.
  "library.editLesson": { done: ["OK"], asks: (params) => isBag(params.edit) && params.edit.preview === true },

  "notes.undo": { done: ["UNDONE"] },
  "notes.decline": { done: ["DECLINED"] },
  "notes.restore": { done: ["RESTORED", "COPIED"] },
  // `SAVED`: it could not leave, and waits on this computer.
  "feedback.send": { done: ["SENT"] },
  "feedback.retry": { done: ["SENT"] },
  "feedback.discard": { done: ["DISCARDED"] },
  // `SKIPPED`: exactly these pages are in the course notes already.
  "notes.publish": { done: ["PUBLISHED", "SKIPPED"] },
  "update.download": { done: ["DOWNLOADED"] },
  "update.open": { done: ["OPENED"] },
};

function isBag(value: unknown): value is Bag {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** The engine's own words for a refusal, when it gave any. */
function reasonOf(data: Bag): string | null {
  const first: unknown = Array.isArray(data.skipped) ? data.skipped[0] : null;
  const reasons: unknown = isBag(first) ? first.blocking_reasons : null;
  const blocked: unknown = Array.isArray(reasons) ? reasons[0] : null;
  return text(data.message) ?? (isBag(blocked) ? text(blocked.message) : null);
}

/** Throws `RpcCode.NotDone` unless the command did what it was asked. */
export function requireDone(method: string, params: unknown, answer: unknown): void {
  const outcome = Object.hasOwn(outcomes, method) ? outcomes[method as CommandMethod] : null;
  if (outcome === null || outcome === "reads" || outcome.asks?.(isBag(params) ? params : {})) return;
  const exitCode = isBag(answer) ? answer.exitCode : null;
  const data = isBag(answer) && isBag(answer.data) ? answer.data : {};
  const status = text(data.status);
  if (exitCode === 0 && outcome.done.includes(status) && !outcome.nothing?.(data)) return;
  throw new RpcError(method, RpcCode.NotDone, reasonOf(data) ?? status ?? `exit code ${String(exitCode)}`, answer);
}

/** The answer inside a `NotDone` error, for the screens that act on it; null for any other error. */
export function refusalOf(error: unknown): (Bag & { readonly status: string | null }) | null {
  if (!(error instanceof RpcError) || error.code !== RpcCode.NotDone || !isBag(error.data)) return null;
  const data = isBag(error.data.data) ? error.data.data : {};
  return { ...data, status: text(data.status) };
}
