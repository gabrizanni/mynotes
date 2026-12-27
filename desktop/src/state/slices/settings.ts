/**
 * Settings screen data that has no push topic: model preferences (`preferences --show`), model
 * catalogs (`models --json`), the setup check (`doctor --json`) and assistant sign-in status.
 * Read on demand when a settings section opens; every write goes through `attempt`.
 */
import { doctorReportSchema, providerIdSchema, type DoctorReport, type ModelCatalog, type ModelPreferences, type ModelSelection } from "../../rpc";
import { runJob, untilJobFinished } from "../../rpc/jobs";
import { toRpcError } from "../../rpc/errors";
import { failed, idle, loading, ready, type Load } from "../load";
import { attempt, type ActionResult } from "../result";
import type { SliceContext } from "../types";

export interface Loaded<T> {
  readonly load: Load;
  readonly value: T | null;
}

export interface ProviderState {
  readonly status: string;
  readonly version: string | null;
  /** ISO time of its last good answer, when the engine has one on record. */
  readonly lastSuccessAt: string | null;
  /** Where its command-line program comes from, and the line that installs it here. */
  readonly installUrl: string | null;
  readonly installCommand: string | null;
  readonly updateCommand: string | null;
}

export interface SettingsState {
  readonly preferences: Loaded<ModelPreferences>;
  readonly catalogs: Readonly<Record<string, Loaded<ModelCatalog>>>;
  readonly doctor: Loaded<DoctorReport>;
  readonly providers: Readonly<Record<string, ProviderState>>;
}

const empty = { load: idle, value: null } as const;

/** The speech model is 1.6 GB. */
const CHECK_TIMEOUT_MS = 3_600_000;

export const settingsInitial: SettingsState = { preferences: empty, catalogs: {}, doctor: empty, providers: {} };

export interface ModelChoices {
  /** `null`: no shared assistant chosen yet (a language-only save on a fresh workspace). */
  readonly default: ModelSelection | null;
  /** `null`: notes use the same assistant as everything else. */
  readonly notes: ModelSelection | null;
  readonly language: "en" | "it";
}

const pick = ({ provider, model, effort }: ModelSelection) => ({ provider, model, effort });

/** The shared model choice, or null while no provider is chosen (`default.provider` is null). */
export function chosenModel(selection: ModelPreferences["default"]): ModelSelection | null {
  return selection.provider ? { ...selection, provider: selection.provider } : null;
}

/** The model MyNotes proposes for an agent. An empty one is that agent's own default, often the most expensive: only the student chooses it. */
export function proposedModel(catalog: ModelCatalog): ModelSelection {
  const preset = catalog.presets?.find((one) => one.id === catalog.default_preset);
  return { provider: catalog.provider, model: preset?.model ?? "", effort: preset?.default_effort ?? "" };
}

/** Who writes what, to tell another window's choice from any other change of the settings file. */
const choicesOf = ({ default: shared, overrides }: ModelPreferences) =>
  JSON.stringify([shared, overrides.chat, overrides.notes].map((choice) => (choice?.provider ? [choice.provider, choice.model, choice.effort] : null)));

export function settingsActions(ctx: SliceContext<"settings">) {
  const loadPreferences = async () => {
    ctx.set((state) => ({ preferences: { ...state.preferences, load: state.preferences.value ? state.preferences.load : loading } }));
    try {
      const { data } = await ctx.rpc.call("preferences.get");
      ctx.set({ preferences: { load: ready, value: data } });
    } catch (error) {
      ctx.set((state) => ({ preferences: { ...state.preferences, load: failed(error) } }));
    }
  };

  const loadCatalog = async (provider: string, refresh = false) => {
    ctx.set((state) => {
      const current = state.catalogs[provider] ?? empty;
      return { catalogs: { ...state.catalogs, [provider]: { ...current, load: loading } } };
    });
    try {
      const saved = ctx.get().preferences.value?.default;
      const params = saved && saved.provider === provider ? { provider, saved: saved.model, savedEffort: saved.effort } : { provider };
      // The refresh answers with the list it read: `models.catalog` always calls its own a saved one.
      const { data } = refresh ? await runJob(ctx.rpc, "models.refresh", params) : await ctx.rpc.call("models.catalog", params);
      ctx.set((state) => ({ catalogs: { ...state.catalogs, [provider]: { load: ready, value: data } } }));
    } catch (error) {
      ctx.set((state) => {
        const current = state.catalogs[provider] ?? empty;
        return { catalogs: { ...state.catalogs, [provider]: { ...current, load: failed(error) } } };
      });
    }
  };

  const loadDoctor = async (refresh = false) => {
    ctx.set((state) => ({ doctor: { ...state.doctor, load: loading } }));
    try {
      const { data } = await ctx.rpc.call("doctor.get", refresh ? { refresh: true } : {});
      // `doctor --json` checks carry an `action`; the shared schema only types `message`.
      ctx.set({ doctor: { load: ready, value: doctorReportSchema.parse(data) } });
    } catch (error) {
      ctx.set((state) => ({ doctor: { ...state.doctor, load: failed(error) } }));
    }
  };

  const checkProvider = async (provider: string): Promise<ActionResult<ProviderState>> => {
    const result = await attempt(async () => ctx.rpc.call("provider.status", { provider }));
    if (!result.ok) return result;
    const { data } = result.value;
    const value: ProviderState = {
      status: data.status,
      version: data.version ?? null,
      lastSuccessAt: data.last_success_at ?? null,
      installUrl: data.install_url ?? null,
      installCommand: data.install_command ?? null,
      updateCommand: data.update_command ?? null,
    };
    ctx.set((state) => ({ providers: { ...state.providers, [provider]: value } }));
    return { ok: true, value };
  };

  /** Save the shared choice, the notes override and the language in one revisioned write. */
  const saveModels = (choices: ModelChoices) =>
    attempt(async () => {
      const known = ctx.get().preferences.value;
      if (!known) throw new Error("Preferences are not loaded yet");
      // The revision is of the whole settings file: a course saved meanwhile changes it, the choices do not.
      const { data: current } = await ctx.rpc.call("preferences.get");
      if (choicesOf(current) !== choicesOf(known)) {
        ctx.set({ preferences: { load: ready, value: current } });
        throw new Error("The choices changed in another window");
      }
      const modelsJson = {
        default: choices.default ? pick(choices.default) : null,
        overrides: { chat: current.overrides.chat ? pick(current.overrides.chat) : null, notes: choices.notes ? pick(choices.notes) : null },
        language: choices.language,
      };
      const { data } = await ctx.rpc.call("preferences.saveModels", { models: modelsJson, expectedRevision: current.revision });
      ctx.set({
        preferences: {
          load: ready,
          value: { ...current, default: modelsJson.default ?? current.default, overrides: { ...current.overrides, notes: modelsJson.overrides.notes }, language: choices.language },
        },
      });
      return data;
    });

  const checkJob = async (start: () => Promise<{ jobId: string }>) => {
    const result = await attempt(async () => {
      const finished = await untilJobFinished(ctx.rpc, start, CHECK_TIMEOUT_MS);
      if (finished?.error) throw toRpcError("job.finished", finished.error);
      if (finished?.state !== "COMPLETED") throw new Error(`The check ended ${finished?.state ?? "late"}`);
    });
    await loadDoctor(true);
    return result;
  };

  return {
    loadPreferences,
    loadCatalog,
    loadDoctor,
    checkProvider,
    saveModels,
    saveLanguage: async (language: "en" | "it"): Promise<ActionResult<undefined>> => {
      // Only the assistant's own page reads them: without this the engine never heard of the language.
      await loadPreferences();
      const { value: current, load } = ctx.get().preferences;
      if (!current) return { ok: false, error: load.error ?? "Preferences are not loaded yet" };
      // No assistant chosen yet: the engine keeps no choice without one, and the first setup saves it.
      if (!chosenModel(current.default)) return { ok: true, value: undefined };
      return saveModels({ default: chosenModel(current.default), notes: current.overrides.notes ?? null, language }).then((result) =>
        result.ok ? { ok: true as const, value: undefined } : result,
      );
    },
    // The provider comes from saved preferences (a string): unknown ids fail here, not on the server.
    signIn: (provider: string) => attempt(async () => (await ctx.rpc.call("provider.login", { provider: providerIdSchema.parse(provider) })).jobId),
    saveProfile: (background: string) => attempt(async () => (await ctx.rpc.call("profile.save", { background })).data),
    // Jobs no other screen shows: each resolves when it ends, with the setup check read again.
    verifyWord: () => checkJob(() => ctx.rpc.call("word.verifyRenderer")),
    installSpeechModel: () => checkJob(() => ctx.rpc.call("speech.installModel")),
    installOffice: () => checkJob(() => ctx.rpc.call("word.installRenderer")),
    // Its spoken sample is in English, whatever the language of the app.
    verifySpeech: () => checkJob(() => ctx.rpc.call("speech.verify")),
  };
}
