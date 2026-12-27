/**
 * The app store: composes every slice and binds its actions to the RPC client.
 *
 * Adding a slice: create `slices/<topic>.ts` (state, initial value, `<topic>Actions(ctx)`),
 * add it to `AppState` in types.ts and to the two maps below. Each slice only writes its own key.
 */
import type { RpcClient } from "../rpc";
import { assistantActions, assistantInitial } from "./slices/assistant";
import { captureActions, captureInitial } from "./slices/capture";
import { configActions, configInitial } from "./slices/config";
import { jobsActions, jobsInitial } from "./slices/jobs";
import { libraryActions, libraryInitial } from "./slices/library";
import { queueActions, queueInitial } from "./slices/queue";
import { settingsActions, settingsInitial } from "./slices/settings";
import { uiActions, uiInitial, type UiState } from "./slices/ui";
import { updateActions, updateInitial } from "./slices/update";
import { workspaceActions, workspaceInitial } from "./slices/workspace";
import { createStore, type Store } from "./store";
import type { AppState, SliceContext, SliceKey } from "./types";

export function initialAppState(ui: Partial<UiState> = {}): AppState {
  return {
    capture: captureInitial,
    queue: queueInitial,
    library: libraryInitial,
    config: configInitial,
    jobs: jobsInitial,
    assistant: assistantInitial,
    ui: { ...uiInitial, ...ui },
    settings: settingsInitial,
    workspace: workspaceInitial,
    update: updateInitial(),
  };
}

function bindActions(store: Store<AppState>, rpc: RpcClient) {
  const context = <K extends SliceKey>(key: K): SliceContext<K> => ({
    get: () => store.getState()[key],
    set: (patch) =>
      store.setState((state) => {
        const current = state[key];
        const changes = typeof patch === "function" ? patch(current) : patch;
        if (Object.keys(changes).length === 0) return state;
        return { ...state, [key]: { ...current, ...changes } };
      }),
    rpc,
    root: () => store.getState(),
  });
  const actions = {
    capture: captureActions(context("capture")),
    queue: queueActions(context("queue")),
    library: libraryActions(context("library")),
    config: configActions(context("config")),
    jobs: jobsActions(context("jobs")),
    assistant: assistantActions(context("assistant")),
    ui: uiActions(context("ui")),
    settings: settingsActions(context("settings")),
    update: updateActions(context("update")),
  };
  const readAll = () => Promise.all([actions.capture.refresh(), actions.queue.refresh(), actions.library.refresh(), actions.config.refresh(), actions.jobs.refresh()]);
  return { ...actions, workspace: workspaceActions(context("workspace"), readAll) };
}

export type AppActions = ReturnType<typeof bindActions>;

export interface AppStore {
  readonly store: Store<AppState>;
  readonly actions: AppActions;
  readonly rpc: RpcClient;
}

export function createAppStore(client: RpcClient, initial: AppState = initialAppState()): AppStore {
  const store = createStore(initial);
  // Whichever call finds that MyNotes cannot work, the whole app knows (slices/workspace.ts).
  const rpc: RpcClient = {
    transport: client.transport,
    on: (name, handler) => client.on(name, handler),
    close: () => client.close(),
    call: async (method, ...args) => {
      try {
        return await client.call(method, ...args);
      } catch (error) {
        actions.workspace.report(error);
        throw error;
      }
    },
  };
  const actions = bindActions(store, rpc);
  return { store, actions, rpc };
}
