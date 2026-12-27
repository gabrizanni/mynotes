/**
 * Keeps the store in step with the backend: one `watch.subscribe` for the snapshot topics,
 * then notifications instead of polling (docs/SERVE.md "Watching instead of polling").
 *
 * - `watch.subscribe` answers `{topics, snapshots: {<topic>: {topic, hash, data}}}` and every
 *   `<topic>.changed` is such a snapshot; `data` is null (with `error`) when the server could
 *   not compute it, which leaves the store as it was. When that is because MyNotes cannot work,
 *   the app says so; the first topic that answers again takes it back (slices/workspace.ts).
 * - When the shell reports `backend://status` → `ready` with a new generation (first start, or
 *   a restart of `mynotes serve`), the store reads every snapshot and the job list again: the
 *   server lost nothing on disk, but notifications sent while it was down never arrived.
 */
import type { Job } from "../rpc";
import { onBackendStatus, type BackendStatus } from "../rpc/native";
import { isTauriRuntime } from "../rpc/transports/tauri";
import type { AppStore } from "./app";

export interface SyncOptions {
  /** Backend lifecycle events; the Tauri shell's `backend://status` by default. */
  onBackendStatus?: (listener: (status: BackendStatus) => void) => () => void;
}

const TOPICS = ["capture", "queue", "library", "config"] as const;

const wroteToWord = (job: Job | undefined): boolean => job !== undefined && ["notes", "lesson", "publish"].includes(job.kind);

export function startSync({ store, rpc, actions }: AppStore, options: SyncOptions = {}): () => void {
  const take = <T>(snapshot: { data: T | null; error?: unknown } | undefined, apply: (data: T) => void) => {
    if (snapshot?.data) {
      apply(snapshot.data);
      // Perhaps read just before the trouble: MyNotes is asked again.
      if (store.getState().workspace.trouble) void actions.workspace.check();
    } else if (snapshot?.error) actions.workspace.report(snapshot.error);
  };
  const unsubscribers = [
    rpc.on("capture.changed", (snapshot) => take(snapshot, actions.capture.apply)),
    rpc.on("queue.changed", (snapshot) => take(snapshot, actions.queue.apply)),
    rpc.on("library.changed", (snapshot) => take(snapshot, actions.library.apply)),
    rpc.on("config.changed", (snapshot) => take(snapshot, actions.config.apply)),
    rpc.on("job.started", (event) => actions.jobs.started(event)),
    rpc.on("job.progress", (event) => actions.jobs.progress(event)),
    rpc.on("job.finished", (event) => {
      actions.jobs.finished(event);
      actions.workspace.report(event.error);
      // The Word may have changed: every screen says what is in it now, without waiting for `library.changed`.
      const job = store.getState().jobs.byId[event.jobId];
      if (wroteToWord(job)) void actions.library.refresh();
      // Whether what was missing is here now: MyNotes may have been closed and opened again since the download began.
      if (job && ["setup", "speech-model", "office"].includes(job.kind)) void actions.settings.loadDoctor(true);
      // The student comes back from the browser: the settings no longer ask to sign in.
      if (job?.kind === "login" && typeof job.request?.provider === "string") void actions.settings.checkProvider(job.request.provider);
    }),
  ];

  const subscribe = async () => {
    try {
      await rpc.call("session.open", { visible: true });
    } catch {
      // Older servers without sessions still answer watch.subscribe.
    }
    try {
      const { snapshots } = await rpc.call("watch.subscribe", { topics: [...TOPICS] });
      take(snapshots.capture, actions.capture.apply);
      take(snapshots.queue, actions.queue.apply);
      take(snapshots.library, actions.library.apply);
      take(snapshots.config, actions.config.apply);
    } catch {
      await Promise.all([actions.capture.refresh(), actions.queue.refresh(), actions.library.refresh(), actions.config.refresh()]);
    }
    await actions.jobs.refresh();
  };
  void subscribe();

  // Each new generation is a server that has not sent this window anything yet: read it all.
  // The window may also open while the backend is still starting, so the first one counts too.
  const listen = options.onBackendStatus ?? (isTauriRuntime() ? onBackendStatus : null);
  let generation: number | null = null;
  if (listen) {
    unsubscribers.push(
      listen((status) => {
        if (status.state !== "ready" || status.generation === generation) return;
        generation = status.generation;
        void subscribe();
      }),
    );
  }

  return () => {
    for (const unsubscribe of unsubscribers) unsubscribe();
  };
}
