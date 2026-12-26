import { KeyRound, RefreshCw, RotateCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { UnsavedChanges } from "../../app/UnsavedChanges";
import { Banner, Button, Card, Disclosure, Segmented, Select, StatusChip, Toggle } from "../../components";
import { useI18n, useT } from "../../i18n";
import type { ModelCatalog, ModelSelection } from "../../rpc";
import { backendDate } from "../../rpc/lessons";
import { useActions, useAppState } from "../../state";
import { PlacedError } from "../PlacedError";
import { usePlacedError } from "../usePlacedError";
import { useWhy } from "../useWhy";
import { chosenModel, proposedModel } from "../../state/slices/settings";
import { AssistantGuide } from "../AssistantGuide";
import { isProvider } from "../onboarding/model";
import { useRecheck } from "../useRecheck";
import { LastAnswer, lastAnswer } from "./LastAnswer";
import styles from "./Settings.module.css";

export const PROVIDERS = ["claude", "codex", "agy"] as const;

/** Its program is not there, or is too old: there is something to install. */
const toInstall = (status: string | undefined) => status === "missing" || status === "incompatible";

interface Choice {
  provider: string;
  model: string;
  effort: string;
}

interface Draft {
  main: Choice;
  separate: boolean;
  notes: Choice;
}

const pick = (selection: ModelSelection | null | undefined, fallback: Choice): Choice =>
  selection ? { provider: selection.provider, model: selection.model, effort: selection.effort } : fallback;

function sameChoice(a: Choice, b: Choice): boolean {
  return a.provider === b.provider && a.model === b.model && a.effort === b.effort;
}

function sameDraft(a: Draft, b: Draft): boolean {
  return sameChoice(a.main, b.main) && a.separate === b.separate && (!a.separate || sameChoice(a.notes, b.notes));
}

/** One assistant + model + thinking depth picker (used twice when notes use another one). */
function ChoiceFields({ value, onChange, catalog, idPrefix }: { value: Choice; onChange: (next: Choice) => void; catalog: ModelCatalog | null; idPrefix: string }) {
  const t = useT();
  const a = t.settings.assistant;
  // Another agent: its list may still have to arrive, and with it the model that MyNotes proposes.
  const [changedTo, setChangedTo] = useState<string | null>(null);
  useEffect(() => {
    if (changedTo === null || catalog?.provider !== changedTo) return;
    setChangedTo(null);
    if (value.provider === changedTo && value.model === "") onChange(pick(proposedModel(catalog), value));
  }, [changedTo, catalog, value, onChange]);
  const choices = catalog?.choices ?? [];
  const options = choices.map((choice) => ({
    value: choice.model,
    label: choice.availability === "provider_default" ? a.modelDefault : choice.availability === "saved_unavailable" ? a.modelUnavailable(choice.label) : choice.label,
    disabled: !choice.selectable,
  }));
  if (!options.some((option) => option.value === value.model)) {
    options.unshift({ value: value.model, label: value.model === "" ? a.modelDefault : value.model, disabled: false });
  }
  const current = choices.find((choice) => choice.model === value.model);
  const efforts = current?.supported_efforts ?? [];
  const depthName = (effort: string) => a.efforts[effort] ?? effort.charAt(0).toUpperCase() + effort.slice(1);
  return (
    <div className={styles.fields}>
      <div className={styles.fieldRow}>
        <Select
          id={`${idPrefix}-provider`}
          label={a.provider}
          value={value.provider}
          hint={a.account(a.companies[value.provider] ?? value.provider)}
          options={PROVIDERS.map((provider) => ({ value: provider, label: a.providers[provider] ?? provider }))}
          onChange={(event) => {
            setChangedTo(event.target.value);
            onChange({ provider: event.target.value, model: "", effort: "" });
          }}
        />
        <Select
          id={`${idPrefix}-model`}
          label={a.model}
          value={value.model}
          options={options}
          onChange={(event) => {
            const next = choices.find((choice) => choice.model === event.target.value);
            onChange({ ...value, model: event.target.value, effort: next?.default_effort ?? "" });
          }}
        />
      </div>
      {/* One level is nothing to choose: say it, do not draw a control with a single button. */}
      {efforts.length === 1 && (
        <div>
          <p className={styles.statusLine}>
            <span className={styles.statusLabel}>{a.depth}</span>
            <span>{depthName(efforts[0] ?? "")}</span>
          </p>
          <p className={styles.muted}>{a.depthOnly}</p>
        </div>
      )}
      {efforts.length > 1 && (
        <Segmented
          label={a.depth}
          hint={a.depthHint}
          value={efforts.includes(value.effort) ? value.effort : (current?.default_effort ?? efforts[0] ?? "")}
          options={efforts.map((effort) => ({ value: effort, label: depthName(effort) }))}
          onChange={(effort) => onChange({ ...value, effort })}
        />
      )}
    </div>
  );
}

/** Settings › AI assistant: who writes the notes, with which model and how deeply. */
export function AssistantSection() {
  const { t, format } = useI18n();
  const a = t.settings.assistant;
  const actions = useActions();
  const why = useWhy();
  const preferences = useAppState((state) => state.settings.preferences);
  const catalogs = useAppState((state) => state.settings.catalogs);
  const providers = useAppState((state) => state.settings.providers);
  const lang = useAppState((state) => state.ui.lang);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<"save" | "check" | "signin" | null>(null);
  const [failed, place] = usePlacedError();

  useEffect(() => {
    void actions.settings.loadPreferences();
  }, [actions]);

  const saved = useMemo<Draft | null>(() => {
    const value = preferences.value;
    if (!value) return null;
    const main = pick(chosenModel(value.default), { provider: "claude", model: "", effort: "" });
    return { main, separate: Boolean(value.overrides.notes), notes: pick(value.overrides.notes, main) };
  }, [preferences.value]);

  // Read again under the form (it opens on what was read before): what the student has chosen meanwhile stays.
  const shown = useRef<Draft | null>(null);
  useEffect(() => {
    if (!saved) return;
    const before = shown.current;
    shown.current = saved;
    setDraft((current) => (current === null || before === null || sameDraft(current, before) ? saved : current));
  }, [saved]);

  const mainProvider = draft?.main.provider ?? null;
  const notesProvider = draft?.separate ? draft.notes.provider : null;
  useEffect(() => {
    for (const provider of [mainProvider, notesProvider]) {
      if (!provider) continue;
      void actions.settings.loadCatalog(provider);
      void actions.settings.checkProvider(provider);
    }
  }, [actions, mainProvider, notesProvider]);

  // The assistants in use that are still to install: looked for again until they are there.
  const absent = [...new Set([mainProvider, notesProvider])].filter((provider) => provider !== null && toInstall(providers[provider]?.status)).join(",");
  const lookAgain = useCallback(async () => {
    for (const provider of absent.split(",")) {
      const result = await actions.settings.checkProvider(provider);
      // Found now: its models can be read, too.
      if (result.ok && !toInstall(result.value.status)) void actions.settings.loadCatalog(provider);
    }
  }, [actions, absent]);
  useRecheck(absent !== "", lookAgain);

  if (!draft || !saved) {
    return preferences.load.status === "error" ? (
      <Banner tone="danger" action={{ label: t.common.retry, onSelect: () => void actions.settings.loadPreferences() }}>
        {t.settings.loadError}
      </Banner>
    ) : (
      <div className={styles.skeleton} aria-busy="true" aria-label={t.common.loading} />
    );
  }

  const dirty = !sameDraft(draft, saved);
  const mainCatalog = catalogs[draft.main.provider];
  const status = providers[draft.main.provider]?.status ?? null;
  const answeredAt = lastAnswer(status, providers[draft.main.provider]?.lastSuccessAt);
  const providerName = a.providers[draft.main.provider] ?? draft.main.provider;

  const check = async () => {
    setBusy("check");
    const result = await actions.settings.checkProvider(draft.main.provider);
    setBusy(null);
    if (!result.ok) actions.ui.toast({ message: why(result, a.statusFailed), tone: "danger" });
    else if (toInstall(status ?? undefined) && !toInstall(result.value.status)) void actions.settings.loadCatalog(draft.main.provider);
  };
  const signIn = async (provider: string) => {
    setBusy("signin");
    const result = await actions.settings.signIn(provider);
    setBusy(null);
    actions.ui.toast(result.ok ? { message: a.signingIn, tone: "neutral" } : { message: why(result, a.statusFailed), tone: "danger" });
  };
  const save = async () => {
    setBusy("save");
    place(null);
    const result = await actions.settings.saveModels({ default: { ...draft.main }, notes: draft.separate ? { ...draft.notes } : null, language: lang });
    setBusy(null);
    if (result.ok) actions.ui.toast({ message: t.settings.saved, tone: "success" });
    else place(why(result, t.settings.saveFailed));
    return result.ok;
  };

  const signInButton = (provider: string) => (
    <Button size="sm" variant="soft" icon={KeyRound} loading={busy === "signin"} onClick={() => void signIn(provider)}>
      {a.signIn}
    </Button>
  );

  const readAt = backendDate(mainCatalog?.value?.fetched_at);
  const catalogNote = () => {
    if (mainCatalog?.load.status === "error") return a.modelsFailed;
    if (!mainCatalog?.value) return null;
    if (mainCatalog.value.status === "ready") return a.modelsFresh;
    return readAt ? a.modelsRead(format.dayShort(readAt), format.time(readAt)) : a.modelsStale;
  };

  return (
    <div className={styles.stack}>
      <UnsavedChanges dirty={dirty} onSave={save} />
      <Card>
        <div className={styles.cardStack}>
          <div className={styles.statusLine}>
            <span className={styles.statusLabel}>{a.status}</span>
            {!(status === "unverified" && answeredAt) && <StatusChip kind="assistant" status={status ?? "unverified"} />}
            {answeredAt && <LastAnswer at={answeredAt} />}
            {providers[draft.main.provider]?.version && <span className={styles.muted}>{providers[draft.main.provider]?.version}</span>}
            <span className={styles.spacer} />
            {status === "login_required" ? (
              signInButton(draft.main.provider)
            ) : (
              <Button size="sm" variant="ghost" icon={RotateCw} loading={busy === "check"} onClick={() => void check()}>
                {a.checkAgain}
              </Button>
            )}
          </div>
          {draft.main.provider === "agy" && status === "unverified" && !answeredAt && (
            <>
              <p className={styles.muted}>{t.install.signInUnchecked}</p>
              <Disclosure label={t.install.howToSignIn}>
                <AssistantGuide provider="agy" name={providerName} task="signIn" />
              </Disclosure>
            </>
          )}
          {isProvider(draft.main.provider) && draft.main.provider !== "agy" && status === "login_required" && <p className={styles.muted}>{t.install.inBrowser[draft.main.provider]}</p>}
          <ChoiceFields idPrefix="main" value={draft.main} catalog={mainCatalog?.value ?? null} onChange={(main) => setDraft({ ...draft, main })} />
          <div className={styles.inlineNote}>
            {catalogNote() && <span className={styles.muted}>{catalogNote()}</span>}
            <Button
              size="sm"
              variant="ghost"
              icon={RefreshCw}
              loading={mainCatalog?.load.status === "loading" && mainCatalog.value !== null}
              onClick={() => void actions.settings.loadCatalog(draft.main.provider, true)}
            >
              {a.refreshModels}
            </Button>
          </div>
        </div>
      </Card>

      {absent.split(",").filter(isProvider).map((provider) => (
        <Card key={provider} title={providers[provider]?.status === "missing" ? t.install.title(a.providers[provider] ?? provider) : t.install.updateTitle(a.providers[provider] ?? provider)}>
          <AssistantGuide
            provider={provider}
            name={a.providers[provider] ?? provider}
            task={providers[provider]?.status === "missing" ? "install" : "update"}
            url={providers[provider]?.installUrl}
            command={providers[provider]?.status === "missing" ? providers[provider]?.installCommand : providers[provider]?.updateCommand}
          />
        </Card>
      ))}

      <Card>
        <div className={styles.cardStack}>
          <Toggle label={a.separateNotes} description={a.separateNotesBody} checked={draft.separate} onChange={(separate) => setDraft({ ...draft, separate })} />
          {draft.separate && <ChoiceFields idPrefix="notes" value={draft.notes} catalog={catalogs[draft.notes.provider]?.value ?? null} onChange={(notes) => setDraft({ ...draft, notes })} />}
          {draft.separate && draft.notes.provider !== draft.main.provider && providers[draft.notes.provider]?.status === "login_required" && (
            <div className={styles.statusLine}>
              <StatusChip kind="assistant" status="login_required" />
              <span className={styles.spacer} />
              {signInButton(draft.notes.provider)}
            </div>
          )}
        </div>
      </Card>

      <PlacedError>{failed}</PlacedError>
      <div className={styles.footer}>
        <p className={styles.muted}>{a.privacy(draft.separate ? (a.providers[draft.notes.provider] ?? draft.notes.provider) : providerName)}</p>
        <Button variant="primary" disabled={!dirty} loading={busy === "save"} onClick={() => void save()}>
          {t.settings.save}
        </Button>
      </div>
    </div>
  );
}
