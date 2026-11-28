// App settings → Engines and tiers (docs/chibitek/engine-tiers.md): tiers,
// ladders of engines with health and rest, the model classes matrix,
// pay-per-use episodes and the one-time "Rebalance engines by tier" review.
import { useCallback, useEffect, useState, type DragEvent } from "react";
import { Check, GripVertical, Loader2, RefreshCw, Save, X } from "lucide-react";

import { api, useStore, type InstanceInfo } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { formatStamp } from "@/lib/pay-per-use";
import { modelsByClass } from "@/lib/engine-choices";
import { classOfModel, useModelClasses } from "@/lib/model-classes";
import type { LocaleKey } from "@/locales";
import {
  accountChoiceEntry, choiceFor, driverEntryName, engineChoices, groupEngineChoices, modelHost, type ChoiceEngine, type EngineChoice,
} from "../../shared/engine-choices";
import { NameAccountsNotice } from "./NameAccountsNotice";
import {
  BOT_TIERS, DEFAULT_TIER_CLASSES, MODEL_CLASSES, type BotTier, type EngineHealth, type EngineRestReason, type EngineRestRecord,
  type EngineRestState, type EngineTierEngine, type EngineTierLadderView, type EngineTiersView, type LadderEntry, type ModelClass, type PayPerUseEpisode, type RebalanceLocalOption, type RebalanceResult,
  type RebalanceRow,
} from "../../shared/engine-tiers";
import { Card } from "./SettingsPrimitives";
import { ModelClassesCard } from "./ModelClassesCard";
import { FailoverPreferenceCards } from "./EngineSwitchBannerCard";

const selectClass = "rounded-lg border border-hairline/40 bg-inset px-2 py-1.5 text-[13px] text-ink focus:border-hairline focus:outline-none [color-scheme:dark]";
const buttonClass = "rounded-lg bg-control px-3 py-1.5 text-[13px] text-ink hover:brightness-110 disabled:opacity-40";
const iconButtonClass = "rounded-md p-1 text-ink-secondary hover:bg-control hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent";

export const tierLabel = (tier: BotTier) => t(`engineTiers.tier.${tier}` as LocaleKey);
const healthLabel = (health: EngineHealth) => t(`engineTiers.health.${health}` as LocaleKey);
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const restLabel = (rest: EngineRestState) =>
  rest.keyExpired ? t("engineTiers.rest.keyExpired")
    : rest.needsSignIn ? t("engineTiers.rest.needsSignIn")
    : rest.notResponding ? t("engineTiers.rest.notResponding", { time: clock(rest.until) })
    : rest.known === "computed" ? t("engineTiers.rest.untilLatest", { time: clock(rest.until) })
    : t("engineTiers.rest.until", { time: clock(rest.until) });
const reasonLabel = (reason: EngineRestReason) => t(`engineTiers.rest.reason.${reason}` as LocaleKey);
/** What a row says about an engine: its rest when it is resting, else its health. */
const statusLabel = (health: EngineHealth, rest?: EngineRestState) => (rest ? restLabel(rest) : healthLabel(health));

/** Move one ladder entry directly to a new position. Used by the position
 * dropdown and pointer drag, so a 30-row list never requires 29 clicks. */
export function moveLadderEntry(entries: readonly LadderEntry[], from: number, to: number): LadderEntry[] {
  if (from < 0 || from >= entries.length || to < 0 || to >= entries.length || from === to) return entries.map((entry) => ({ ...entry }));
  const next = entries.map((entry) => ({ ...entry }));
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}

const entriesOf = (tier: EngineTierLadderView): LadderEntry[] => tier.ladder.map(({ engine, model, modelClass }) =>
  ({ engine, ...(model ? { model } : {}), ...(modelClass ? { modelClass } : {}) }));
const sameEntries = (a: readonly LadderEntry[], b: readonly LadderEntry[]) => JSON.stringify(a) === JSON.stringify(b);

function engineForEntry(entry: LadderEntry, engines: readonly EngineTierEngine[]): EngineTierEngine | undefined {
  const matches = engines.filter((engine) => engine.instanceId === entry.engine || engine.driverKind === entry.engine);
  return matches.find((engine) => !entry.model || engine.models.some((model) => model.id === entry.model)) ?? matches[0];
}

/** The engines as the dropdowns list them (shared/engine-choices.ts): each
 * engine joined with its /api/instances row, so OpenCode or Hermes become
 * one entry per host. A rung's own entry is kept, even one folded away. */
export function tierEngineChoices(engines: readonly EngineTierEngine[], instances: readonly Pick<InstanceInfo, "instanceId" | "displayName" | "owner" | "providerAccount" | "managed" | "snapshot" | "models">[],
  entries: readonly LadderEntry[] = []): EngineChoice[] {
  const byId = new Map(instances.map((instance) => [instance.instanceId, instance]));
  const choiceEngines: ChoiceEngine[] = engines.map((engine) => {
    const instance = byId.get(engine.instanceId);
    const providers = new Map(instance?.models.options.map((option) => [option.id, option.provider]) ?? []);
    return {
      instanceId: engine.instanceId, driverKind: engine.driverKind, displayName: instance?.displayName ?? engine.label,
      ...(instance?.owner ? { owner: instance.owner } : {}), ...(instance?.providerAccount ? { providerAccount: instance.providerAccount } : {}),
      ...(instance?.managed ? { managed: instance.managed } : {}), ...(instance?.snapshot.account ? { account: instance.snapshot.account } : {}),
      models: engine.models.map((model) => ({ id: model.id, ...(providers.get(model.id) ? { provider: providers.get(model.id)! } : {}) })),
      available: engine.health === "ready", ...(engine.health !== "ready" ? { reason: healthLabel(engine.health) } : {}),
    };
  });
  const keep = new Set(entries.map((entry) => {
    const engine = engines.find((candidate) => candidate.instanceId === entry.engine);
    const host = engine && entry.model ? modelHost(engine.driverKind, { id: entry.model }) : undefined;
    return host ? `${entry.engine}\u0000${host}` : entry.engine;
  }));
  return engineChoices(choiceEngines, { keep });
}

/** One name per engine (its own entry's, else its first host's), for the health list. */
export function engineLabelMap(choices: readonly EngineChoice[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const choice of choices) if (!choice.host && !out.has(choice.instanceId)) out.set(choice.instanceId, choice.label);
  for (const choice of choices) if (!out.has(choice.instanceId)) out.set(choice.instanceId, choice.label);
  return out;
}

/** The first route for an entry that is not already in this ladder: its
 * best-class model first. This keeps "Add provider" useful when the provider
 * already has another model in the order, without creating an exact
 * duplicate the server would reject. */
export function firstChoiceEntry(choice: Pick<EngineChoice, "instanceId" | "models">, entries: readonly LadderEntry[],
  classOf: (model: string) => ModelClass | undefined = () => undefined): LadderEntry | undefined {
  if (choice.models.length === 0) return entries.some((entry) => entry.engine === choice.instanceId && !entry.model) ? undefined : { engine: choice.instanceId };
  const ordered = modelsByClass(choice.models.map((id) => ({ id })), classOf).flatMap((section) => section.models.map((model) => model.id));
  const model = ordered.find((id) => !entries.some((entry) => entry.engine === choice.instanceId && entry.model?.toLowerCase() === id.toLowerCase()));
  return model ? { engine: choice.instanceId, model } : undefined;
}

const choiceText = (choice: EngineChoice) => choice.available ? choice.label : `${choice.label} (${choice.reason ?? healthLabel("unavailable")})`;

/** Entries under their group headings; what cannot run now sits last in its group, greyed. */
function ChoiceOptions({ choices, disabled }: { choices: readonly EngineChoice[]; disabled: (choice: EngineChoice) => boolean }) {
  return (
    <>
      {groupEngineChoices(choices).map(({ group, choices: inGroup }) => (
        <optgroup key={group} label={t(`engineChoices.group.${group}` as LocaleKey)}>
          {inGroup.map((choice) => (
            <option key={choice.key} value={choice.key} disabled={disabled(choice)} className={choice.available ? undefined : "text-ink-secondary"}>
              {choiceText(choice)}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}

/** One rest history row: the engine (its scope is already in the label, as
 * "Hermes (deepinfra)") and model, why and when, the provider's own words,
 * how long it rests (estimated when the provider named no time), and when
 * it came back. */
export function restHistoryText(record: EngineRestRecord, now: number = Date.now()): string {
  const engine = record.model ? t("engineTiers.rest.historyEngineModel", { engine: record.label, model: record.model }) : record.label;
  const parts = [t("engineTiers.rest.historyRow", { engine, reason: reasonLabel(record.reason), from: formatStamp(record.at, { now }) })];
  if (record.resetText) parts.push(t("engineTiers.rest.historySaid", { text: record.resetText }));
  const until = formatStamp(record.until, { now });
  // How the end is known: the provider stated it, Atomic computed it from a
  // rolling window (and checks sooner), or it is Atomic's own estimate.
  const known = record.known ?? (record.resetStated === true ? "stated" : "estimated");
  parts.push(known === "stated" ? t("engineTiers.rest.historyUntil", { time: until })
    : known === "computed" || known === "probed" ? t("engineTiers.rest.historyUntilComputed", { time: until })
    : t("engineTiers.rest.historyUntilEstimated", { time: until }));
  const back = record.backAt ?? record.endedAt;
  if (back !== undefined) {
    const ended = record.endedBy && t(record.endedBy === "person" ? "engineTiers.rest.endedPerson"
      : record.endedBy === "probe" ? "engineTiers.rest.endedProbe" : "engineTiers.rest.endedSignedIn");
    parts.push(`${t("engineTiers.rest.historyBack", { time: formatStamp(back, { now }) })}${ended ? ` (${ended})` : ""}`);
  }
  return parts.join(" · ");
}

/** The episode's pause or local-models window is still running. */
const holding = (episode: PayPerUseEpisode, now: number) =>
  episode.endedAt === undefined && ((episode.pausedUntil ?? 0) > now || (episode.localUntil ?? 0) > now);

/** One pay-per-use row: when it ran, the turns that used keys, and whether
 * the person paused it or chose local models. */
export function payPerUseText(episode: PayPerUseEpisode, now: number = Date.now()): string {
  const from = formatStamp(episode.startedAt, { now });
  const parts = [episode.endedAt === undefined
    ? t("engineTiers.payPerUse.rowOpen", { from })
    : t("engineTiers.payPerUse.row", { from, until: formatStamp(episode.endedAt, { now }) })];
  parts.push(t("engineTiers.payPerUse.turns", { count: episode.turns ?? 0 }));
  const open = episode.endedAt === undefined;
  if (episode.localUntil !== undefined) {
    parts.push(open && episode.localUntil > now
      ? t("engineTiers.payPerUse.localUntil", { time: formatStamp(episode.localUntil, { now }) }) : t("engineTiers.payPerUse.local"));
  } else if (episode.pausedUntil !== undefined) {
    parts.push(open && episode.pausedUntil > now
      ? t("engineTiers.payPerUse.pausedUntil", { time: formatStamp(episode.pausedUntil, { now }) }) : t("engineTiers.payPerUse.paused"));
  }
  return parts.join(" · ");
}

function HealthDot({ health, resting }: { health: EngineHealth; resting?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block h-2 w-2 shrink-0 rounded-full",
        resting || health === "signed-out" ? "bg-amber-500" : health === "ready" ? "bg-green-500" : "bg-ink-secondary/50")}
    />
  );
}

export function EngineTiersSection() {
  const { state, dispatch } = useStore();
  const [view, setView] = useState<EngineTiersView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<BotTier | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<BotTier, LadderEntry[]>>>({});

  const load = useCallback(async () => {
    setError(null);
    try {
      const next = await api<EngineTiersView>("/api/engine-tiers");
      setView(next);
      setDrafts(Object.fromEntries(next.tiers.map((tier) => [tier.tier, entriesOf(tier)])));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const put = async (tier: BotTier, path: string, body: unknown) => {
    setSaving(tier);
    setError(null);
    try {
      const next = await api<EngineTiersView>(path, { method: "PUT", body: JSON.stringify(body) });
      setView(next);
      const saved = next.tiers.find((item) => item.tier === tier);
      if (saved) setDrafts((current) => ({ ...current, [tier]: entriesOf(saved) }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(null);
    }
  };
  const save = (tier: BotTier, ladder: LadderEntry[] | null) => put(tier, `/api/engine-tiers/ladders/${tier}`, { ladder });
  const saveClass = (tier: BotTier, modelClass: ModelClass | null) => put(tier, `/api/engine-tiers/classes/${tier}`, { modelClass });

  if (!view) {
    return (
      <Card title={t("settings.section.engineTiers")}>
        {error ? <p role="alert" className="text-[13px] text-red-400">{error}</p> : <Loader2 size={16} className="animate-spin text-ink-secondary" aria-label={t("engineTiers.loading")} />}
      </Card>
    );
  }
  if (view.disabled) return <Card title={t("settings.section.engineTiers")}><p className="text-[13px] text-ink-secondary">{t("engineTiers.hosted")}</p></Card>;
  const labels = engineLabelMap(tierEngineChoices(view.engines, state.instances));

  return (
    <div className="flex flex-col gap-4">
      <Card title={t("settings.section.engineTiers")} subtitle={t("engineTiers.intro")}>
        <div className="flex justify-end">
          <button type="button" className={cn(buttonClass, "flex items-center gap-1.5")} onClick={() => void load()}>
            <RefreshCw size={13} /> {t("engineTiers.refresh")}
          </button>
        </div>
        {error && <p role="alert" className="mt-2 text-[13px] text-red-400">{error}</p>}
        <div className="mt-2">
          <NameAccountsNotice instances={state.instances} onOpen={() => dispatch({ type: "toggleAppSettings", open: true, section: "engines" })} />
        </div>
        <div className="mt-2 flex flex-col gap-3">
          {view.tiers.map((tierView) => (
            <TierLadderEditor key={tierView.tier} tierView={tierView} engines={view.engines} instances={state.instances}
              entries={drafts[tierView.tier] ?? entriesOf(tierView)} saving={saving === tierView.tier}
              onEntries={(entries) => setDrafts((current) => ({ ...current, [tierView.tier]: entries }))}
              onSave={(entries) => save(tierView.tier, entries)} onReset={() => save(tierView.tier, null)}
              onClass={(modelClass) => saveClass(tierView.tier, modelClass)} />
          ))}
        </div>
      </Card>
      <ModelClassesCard onChanged={() => void load()} />
      <EngineHealthCard view={view} onView={setView} labels={labels} />
      <FailoverPreferenceCards view={view} onView={setView} />
      <RebalanceCard />
    </div>
  );
}

/** A rung's model choices: only the models its entry hosts, best class first,
 * under class headings when any is graded. */
function ModelOptions({ models, classOf, used }: {
  models: ReadonlyArray<{ id: string; label: string; paid: boolean }>;
  classOf: (id: string) => ModelClass | undefined;
  used: (id: string) => boolean;
}) {
  const sections = modelsByClass(models, classOf);
  const row = (option: { id: string; label: string; paid: boolean }) => (
    <option key={option.id} value={option.id} disabled={used(option.id)}>
      {option.label}{option.paid ? ` · ${t("engineTiers.paidShort")}` : ""}
    </option>
  );
  if (sections.length === 1 && sections[0]!.modelClass === undefined) return <>{sections[0]!.models.map(row)}</>;
  return (
    <>
      {sections.map((section) => (
        <optgroup key={section.modelClass ?? "other"} label={section.modelClass ?? t("engineChoices.otherModels")}>{section.models.map(row)}</optgroup>
      ))}
    </>
  );
}

export function TierLadderEditor({ tierView, engines, instances, entries, saving, onEntries, onSave, onReset, onClass }: {
  tierView: EngineTierLadderView; engines: EngineTierEngine[]; instances: readonly InstanceInfo[]; entries: LadderEntry[]; saving: boolean;
  onEntries(entries: LadderEntry[]): void; onSave(entries: LadderEntry[]): void; onReset(): void; onClass(modelClass: ModelClass | null): void;
}) {
  const [dragging, setDragging] = useState<number | null>(null);
  const lookup = useModelClasses();
  const original = entriesOf(tierView);
  const dirty = !sameEntries(entries, original);
  const choices = tierEngineChoices(engines, instances, entries);
  const changeEntry = (index: number, patch: LadderEntry) => onEntries(entries.map((entry, at) => at === index ? patch : entry));
  const classFor = (driverKind: string | undefined) => (id: string) => classOfModel(lookup, driverKind, id)?.modelClass;
  const drop = (event: DragEvent<HTMLElement>, to: number) => {
    event.preventDefault();
    if (dragging !== null) onEntries(moveLadderEntry(entries, dragging, to));
    setDragging(null);
  };
  return (
    <section aria-label={tierLabel(tierView.tier)} className="rounded-xl border border-hairline/25 bg-inset p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto text-[14px] font-medium text-ink">
          {tierLabel(tierView.tier)}
          {(tierView.custom || dirty) && <span className="ml-2 text-[12px] font-normal text-ink-secondary">{dirty ? t("engineTiers.unsaved") : t("engineTiers.custom")}</span>}
        </h3>
        <select className={selectClass} aria-label={t("modelClasses.tierClass", { tier: tierLabel(tierView.tier) })}
          value={tierView.classCustom ? tierView.modelClass : ""} disabled={saving || dirty}
          onChange={(event) => onClass((event.target.value || null) as ModelClass | null)}>
          <option value="">{t("modelClasses.tierDefault", { name: DEFAULT_TIER_CLASSES[tierView.tier] })}</option>
          {MODEL_CLASSES.map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
        <button type="button" className={cn(buttonClass, "flex items-center gap-1.5")} disabled={!dirty || saving} onClick={() => onSave(entries)}>
          {saving ? <Loader2 size={13} className="animate-spin" /> : dirty ? <Save size={13} /> : <Check size={13} />}
          {dirty ? t("engineTiers.save") : t("engineTiers.saved")}
        </button>
        {tierView.custom && <button type="button" className="text-[12px] text-ink-secondary hover:text-ink" disabled={saving || dirty} onClick={onReset}>{t("engineTiers.reset")}</button>}
      </div>
      {entries.length === 0 && <p className="mt-2 text-[12px] text-ink-secondary">{t("engineTiers.empty")}</p>}
      <ol className="mt-2 flex flex-col gap-1.5">
        {entries.map((entry, index) => {
          const exactEngine = engines.find((candidate) => candidate.instanceId === entry.engine);
          const engine = engineForEntry(entry, engines);
          const model = entry.model ?? engine?.defaultModel ?? "";
          const choice = engine ? choiceFor(choices, engine, engine.instanceId, model || undefined) : undefined;
          // Only the models this entry hosts: OpenCode's Go entry never lists its OpenRouter models.
          const hosted = choice ? new Set(choice.models) : undefined;
          const models = (engine?.models ?? []).filter((option) => !hosted || hosted.has(option.id));
          const name = exactEngine && choice ? choice.label : driverEntryName(entry.engine, entry.model);
          const others = entries.filter((_, at) => at !== index);
          const [anyAccount, defaultAccount, anySubscription] = [`any\u0000${entry.engine}`, `default\u0000${entry.engine}`, `sub\u0000${entry.engine}`];
          return (
            <li key={`${entry.engine}-${entry.model ?? "default"}-${index}`}
              onDragOver={(event) => event.preventDefault()} onDrop={(event) => drop(event, index)}
              className={cn("grid grid-cols-[24px_56px_minmax(150px,0.8fr)_minmax(210px,1.2fr)_auto_auto_auto] items-center gap-2 rounded-lg border border-transparent px-1.5 py-1 text-[13px]",
                dragging === index ? "border-accent/50 bg-control/60 opacity-70" : "hover:bg-control/35") }>
              <span draggable={!saving} onDragStart={() => setDragging(index)} onDragEnd={() => setDragging(null)}
                className="cursor-grab touch-none text-ink-secondary active:cursor-grabbing" title={t("engineTiers.drag")} aria-label={t("engineTiers.dragFor", { engine: name })}>
                <GripVertical size={16} />
              </span>
              <select className={cn(selectClass, "w-14 px-1 text-center tabular-nums")} value={index}
                aria-label={t("engineTiers.positionFor", { engine: name })} disabled={saving}
                onChange={(event) => onEntries(moveLadderEntry(entries, index, Number(event.target.value)))}>
                {entries.map((_, position) => <option key={position} value={position}>{position + 1}</option>)}
              </select>
              <select className={cn(selectClass, "min-w-0 w-full")} value={exactEngine && choice ? choice.key : entry.anySubscription ? anySubscription : entry.anyAccount ? anyAccount : defaultAccount} disabled={saving}
                aria-label={t("engineTiers.providerFor", { position: index + 1 })}
                onChange={(event) => {
                  // None is an engine choice: the rung names the driver again (accountChoiceEntry).
                  const kind = ([[defaultAccount, "default"], [anyAccount, "any"], [anySubscription, "subscription"]] as const).find(([value]) => value === event.target.value)?.[1];
                  if (kind) return void changeEntry(index, accountChoiceEntry(kind, entry, engine, others, model) ?? entry);
                  const selected = choices.find((candidate) => candidate.key === event.target.value);
                  const next = selected && firstChoiceEntry(selected, others, classFor(engines.find((item) => item.instanceId === selected.instanceId)?.driverKind));
                  if (next) changeEntry(index, next);
                }}>
                <option value={defaultAccount}>{exactEngine && choice ? choice.brand : name} · {t("engineTiers.defaultAccount")}</option>
                <option value={anyAccount}>{exactEngine && choice ? choice.brand : name} · {t("engineTiers.anyAccount")}</option>
                {model && <option value={anySubscription}>{models.find((option) => option.id === model)?.label ?? model} · {t("engineTiers.anySubscription")}</option>}
                <ChoiceOptions choices={choices} disabled={(candidate) => candidate.key !== choice?.key && !firstChoiceEntry(candidate, others)} />
              </select>
              <select className={cn(selectClass, "min-w-0 w-full")} value={model} disabled={saving || models.length === 0}
                aria-label={t("engineTiers.modelFor", { provider: name })}
                onChange={(event) => changeEntry(index, { ...entry, model: event.target.value })}>
                <ModelOptions models={models} classOf={classFor(engine?.driverKind)}
                  used={(id) => id !== model && others.some((other) => other.engine === entry.engine && other.model?.toLowerCase() === id.toLowerCase())} />
                {model && !models.some((option) => option.id === model) && <option value={model}>{model}</option>}
              </select>
              {engine && <><HealthDot health={engine.health} resting={Boolean(engine.rest)} /><span className="whitespace-nowrap text-[12px] text-ink-secondary">{statusLabel(engine.health, engine.rest)}</span></>}
              <button type="button" className={iconButtonClass} aria-label={t("engineTiers.remove", { engine: name })}
                disabled={saving} onClick={() => onEntries(entries.filter((_, at) => at !== index))}><X size={14} /></button>
            </li>
          );
        })}
      </ol>
      <select className={cn(selectClass, "mt-2 min-w-64")} aria-label={t("engineTiers.add")} value="" disabled={saving || entries.length >= 24}
        onChange={(event) => {
          const selected = choices.find((candidate) => candidate.key === event.target.value);
          const next = selected && firstChoiceEntry(selected, entries, classFor(engines.find((item) => item.instanceId === selected.instanceId)?.driverKind));
          if (next) onEntries([...entries, next]);
        }}>
        <option value="">{t("engineTiers.addProvider")}</option>
        <ChoiceOptions choices={choices} disabled={(candidate) => !firstChoiceEntry(candidate, entries)} />
      </select>
    </section>
  );
}

/** Each engine's health and rest, the testing switch that rests one as if
 * it ran out of tokens, and the recent rest history. */
function EngineHealthCard({ view, onView, labels }: { view: EngineTiersView; onView: (view: EngineTiersView) => void; labels: ReadonlyMap<string, string> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const change = async (instanceId: string, method: "POST" | "DELETE") => {
    setBusy(instanceId);
    setError(null);
    try {
      onView(await api<EngineTiersView>(`/api/engine-tiers/engines/${encodeURIComponent(instanceId)}/rest`, { method }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };
  const history = view.restHistory ?? [];
  const episodes = view.payPerUse ?? [];
  const now = Date.now();
  const resume = async () => {
    setBusy("pay-per-use");
    setError(null);
    try {
      onView(await api<EngineTiersView>("/api/engine-tiers/pay-per-use/pause", { method: "DELETE" }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Card title={t("engineTiers.engines.title")} subtitle={t("engineTiers.engines.intro")}>
      {error && <p role="alert" className="text-[13px] text-red-400">{error}</p>}
      <ul className="flex flex-col gap-1">
        {view.engines.map((engine) => (
          <li key={engine.instanceId} className="flex items-center gap-2 text-[13px]">
            <HealthDot health={engine.health} resting={Boolean(engine.rest)} />
            <span className="min-w-0 flex-1 truncate text-ink">
              {labels.get(engine.instanceId) ?? engine.label}
              {engine.paid && <span className="ml-1.5 text-[12px] text-ink-secondary">{t("engineTiers.paid")}</span>}
            </span>
            <span className="text-[12px] text-ink-secondary">{statusLabel(engine.health, engine.rest)}</span>
            {engine.rest ? (
              <button type="button" className="text-[12px] text-ink-secondary hover:text-ink disabled:opacity-40" disabled={busy === engine.instanceId}
                aria-label={t("engineTiers.rest.clearFor", { engine: labels.get(engine.instanceId) ?? engine.label })} onClick={() => void change(engine.instanceId, "DELETE")}>
                {t("engineTiers.rest.clear")}
              </button>
            ) : (
              <button type="button" className="text-[12px] text-ink-secondary hover:text-ink disabled:opacity-40" disabled={busy === engine.instanceId}
                aria-label={t("engineTiers.rest.simulateFor", { engine: labels.get(engine.instanceId) ?? engine.label })} onClick={() => void change(engine.instanceId, "POST")}>
                {t("engineTiers.rest.simulate")}
              </button>
            )}
          </li>
        ))}
      </ul>
      <h3 className="mt-3 text-[13px] font-medium text-ink">{t("engineTiers.rest.history")}</h3>
      {history.length === 0 ? (
        <p className="mt-1 text-[12px] text-ink-secondary">{t("engineTiers.rest.historyEmpty")}</p>
      ) : (
        <ul className="mt-1 flex flex-col gap-0.5 text-[12px] text-ink-secondary">
          {history.slice(0, 10).map((record) => (
            <li key={`${record.instanceId}-${record.scope ?? ""}-${record.account ?? ""}-${record.at}`}>{restHistoryText(record, now)}</li>
          ))}
        </ul>
      )}
      <h3 className="mt-3 text-[13px] font-medium text-ink">{t("engineTiers.payPerUse.title")}</h3>
      {episodes.length === 0 ? (
        <p className="mt-1 text-[12px] text-ink-secondary">{t("engineTiers.payPerUse.empty")}</p>
      ) : (
        <ul className="mt-1 flex flex-col gap-0.5 text-[12px] text-ink-secondary">
          {episodes.slice(0, 10).map((episode) => (
            <li key={episode.id} className="flex items-center gap-2">
              <span className="min-w-0 flex-1">{payPerUseText(episode, now)}</span>
              {holding(episode, now) && (
                <button type="button" className="shrink-0 text-[12px] text-ink-secondary hover:text-ink disabled:opacity-40" disabled={busy === "pay-per-use"}
                  onClick={() => void resume()}>
                  {t("engineTiers.payPerUse.resume")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** A local model in a bot's engine list: its name, or, greyed, why this bot
 * cannot use it. */
export function localOptionText(option: RebalanceLocalOption): string {
  return option.blocked
    ? t("engineTiers.rebalance.localBlocked", { label: option.label, reason: t(`engineTiers.rebalance.localBlocked.${option.blocked}`) })
    : option.label;
}

function RebalanceCard() {
  const [rows, setRows] = useState<RebalanceRow[] | null>(null);
  const [tiers, setTiers] = useState<Record<string, BotTier>>({});
  /** A local model picked by hand for a bot, as `instanceId\u0000model`. */
  const [locals, setLocals] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pin, setPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RebalanceResult | null>(null);

  const preview = async () => {
    setBusy(true);
    setError(null);
    try {
      const { bots } = await api<{ bots: RebalanceRow[] }>("/api/engine-tiers/rebalance");
      setRows(bots);
      setTiers(Object.fromEntries(bots.map((row) => [row.botId, row.proposedTier])));
      setLocals({});
      setSelected(new Set());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!rows) return;
    setBusy(true);
    setError(null);
    try {
      const changes = rows.filter((row) => selected.has(row.botId)).map((row) => {
        const local = locals[row.botId]?.split("\u0000");
        return { botId: row.botId, tier: tiers[row.botId] ?? row.proposedTier, pin,
          ...(local ? { modelSelection: { instanceId: local[0]!, model: local[1]! } } : {}) };
      });
      setResult(await api<RebalanceResult>("/api/engine-tiers/rebalance", { method: "POST", body: JSON.stringify({ changes }) }));
      setRows(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const names = new Map(rows?.map((row) => [row.botId, row.name]));
  return (
    <Card title={t("engineTiers.rebalance.title")} subtitle={t("engineTiers.rebalance.intro")}>
      <button type="button" className={buttonClass} disabled={busy} onClick={() => void preview()}>{t("engineTiers.rebalance.preview")}</button>
      {error && <p role="alert" className="mt-2 text-[13px] text-red-400">{error}</p>}
      {result && (
        <div role="status" className="mt-2 text-[13px] text-ink-secondary">
          <p>{t("engineTiers.rebalance.applied", { count: result.applied.length })}</p>
          {result.skipped.map((skip) => (
            <p key={skip.botId}>{t("engineTiers.rebalance.skipped", { name: names.get(skip.botId) ?? skip.botId, reason: skip.reason })}</p>
          ))}
        </div>
      )}
      {rows && (
        <div className="mt-3 flex flex-col gap-3">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="text-[12px] text-ink-secondary">
                <tr>
                  <th className="py-1 pr-2 font-normal"><span className="sr-only">{t("engineTiers.rebalance.include")}</span></th>
                  <th className="py-1 pr-2 font-normal">{t("engineTiers.rebalance.bot")}</th>
                  <th className="py-1 pr-2 font-normal">{t("engineTiers.rebalance.current")}</th>
                  <th className="py-1 pr-2 font-normal">{t("engineTiers.rebalance.tier")}</th>
                  <th className="py-1 font-normal">{t("engineTiers.rebalance.proposed")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const tier = tiers[row.botId] ?? row.proposedTier;
                  const proposal = row.proposals[tier];
                  return (
                    <tr key={row.botId} className="border-t border-hairline/20 align-middle">
                      <td className="py-1.5 pr-2">
                        <input
                          type="checkbox"
                          aria-label={t("engineTiers.rebalance.select", { name: row.name })}
                          checked={selected.has(row.botId)}
                          onChange={(event) => setSelected((current) => {
                            const next = new Set(current);
                            if (event.target.checked) next.add(row.botId);
                            else next.delete(row.botId);
                            return next;
                          })}
                        />
                      </td>
                      <td className="py-1.5 pr-2 text-ink">{row.name}</td>
                      <td className="py-1.5 pr-2 text-ink-secondary">
                        {row.current.label}
                        <span className="ml-1.5 text-[12px]">{row.pinned ? t("engineTiers.rebalance.pinned") : t("engineTiers.rebalance.automatic")}</span>
                      </td>
                      <td className="py-1.5 pr-2">
                        <select
                          className={selectClass}
                          aria-label={t("engineTiers.rebalance.tierFor", { name: row.name })}
                          value={tier}
                          onChange={(event) => setTiers((current) => ({ ...current, [row.botId]: event.target.value as BotTier }))}
                        >
                          {BOT_TIERS.map((option) => <option key={option} value={option}>{tierLabel(option)}</option>)}
                        </select>
                      </td>
                      <td className={cn("py-1.5", proposal || locals[row.botId] ? "text-ink" : "text-ink-secondary")}>
                        {row.localOptions?.length ? (
                          <select
                            className={selectClass}
                            aria-label={t("engineTiers.rebalance.engineFor", { name: row.name })}
                            value={locals[row.botId] ?? ""}
                            onChange={(event) => {
                              const value = event.target.value;
                              setLocals((current) => {
                                const next = { ...current };
                                if (value) next[row.botId] = value;
                                else delete next[row.botId];
                                return next;
                              });
                              if (value) setSelected((current) => new Set(current).add(row.botId));
                            }}
                          >
                            <option value="">{proposal?.label ?? t("engineTiers.rebalance.none")}</option>
                            <optgroup label={t("engineTiers.rebalance.localGroup")}>
                              {row.localOptions.map((option) => (
                                <option key={`${option.instanceId}\u0000${option.model}`} value={`${option.instanceId}\u0000${option.model}`} disabled={Boolean(option.blocked)}>
                                  {localOptionText(option)}
                                </option>
                              ))}
                            </optgroup>
                          </select>
                        ) : (proposal?.label ?? t("engineTiers.rebalance.none"))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <label className="flex items-center gap-2 text-[13px] text-ink">
            {t("engineTiers.rebalance.after")}
            <select className={selectClass} value={pin ? "pin" : "follow"} onChange={(event) => setPin(event.target.value === "pin")}>
              <option value="follow">{t("engineTiers.rebalance.follow")}</option>
              <option value="pin">{t("engineTiers.rebalance.pin")}</option>
            </select>
          </label>
          <div>
            <button type="button" className={buttonClass} disabled={busy || selected.size === 0} onClick={() => void apply()}>
              {t("engineTiers.rebalance.apply", { count: selected.size })}
            </button>
          </div>
        </div>
      )}
    </Card>
  );
}
