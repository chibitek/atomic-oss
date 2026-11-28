// Compact model picker: providers live on a Cloud/Local rail. Ready engines
// show a short suggested list with search and an explicit all-models view;
// unconfigured engines remain in Settings instead of cluttering the picker.
// Reasoning effort rides along (EffortRow): model and effort are one choice to
// the person making it, so the chat header and the settings dialog render the
// same row and write through the same action. The header chip names the
// model's class and effort ("Mezcal (Med)", docs/chibitek/engine-tiers.md);
// the open picker names the model itself, with each model's class beside it.
// A plain click on a classed chip opens the class menu (ClassMenu); ⌘-click
// (Ctrl-click off macOS) opens the providers and models, with Save as
// default and Reset to default (DefaultActions).
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Loader2, RefreshCw, Search } from "lucide-react";
import { api, useStore, currentTaskBot, type Bot, type InstanceInfo, type ModelSelection } from "@/state/store";
import type { EffortLevel } from "../../shared/wire";
import type { ModelVariantOption } from "../../shared/runtime-events";
import { filterCustomModels, partitionCustomModels, suggestedModels } from "@/lib/custom-models";
import { configuredModelInstances, isCustomOnly, splitEngineRail } from "@/lib/engine-rail";
import { enginesRunningLocalModels, localModelBlock } from "@/lib/local-model-access";
import { InstanceProviderMark } from "./ProviderIcons";
import { EngineSetup, EngineUpdateNotice, needsCli, needsSignIn } from "./EngineSetup";
import { EngineGroupLabel } from "./EngineGroupLabel";
import { ModelSwitchConfirm, type PendingModelSwitch } from "./ModelSwitchConfirm";
import { approvalModeFor, modelSwitchNeedsAsk } from "../../shared/approval-mode";
import { cn } from "@/lib/cn";
import { markModelCatchUp, switchNeedsCatchUp } from "@/lib/model-catch-up";
import { t } from "@/lib/i18n";
import { COMPACT_SQUARE } from "@/lib/compact-chip";
import { classChipLabel, classOfModel, useModelClasses } from "@/lib/model-classes";
import { isMacPlatform } from "@/lib/keyboard-shortcuts";
import type { BotClassChoices, EngineMode, ModelClass } from "../../shared/engine-tiers"; import { isAtomicAuto } from "../../shared/atomic-auto"; import { FreeModelsToggle } from "./FreeModelsToggle";
import { subscriptionPickerInstances } from "@/lib/subscription-bots";
import { railEntryFor, railInstances, type RailInstance } from "@/lib/engine-choices";
import { engineBilling } from "../../shared/provider-accounts";

type ModelOption = InstanceInfo["models"]["options"][number];
const COMPACT_MODEL_COUNT = 5;

/** Which pane the open picker should move to as the provider's catalog
 * changes, or undefined to stay. With no official models (yet) it shows the
 * local pane on its own; when they arrive, a pane shown only for that reason
 * returns to them. A local pane the person opened, or a local model already
 * selected, stays. */
export function nextPickerPane(input: { pane: "main" | "custom"; noOfficial: boolean; autoCustom: boolean }): "main" | "custom" | undefined {
  if (input.noOfficial) return input.pane === "custom" ? undefined : "custom";
  return input.pane === "custom" && input.autoCustom ? "main" : undefined;
}

function modelLabel(instance: InstanceInfo | undefined, model: string): string {
  return instance?.models.options.find((option) => option.id === model)?.label ?? model;
}

function modelProvider(instance: InstanceInfo | undefined, model: string): string | undefined {
  return instance?.models.options.find((option) => option.id === model)?.provider;
}

export function engineStatus(instance: InstanceInfo): string {
  if (needsCli(instance)) return t("model.setupRequired");
  if (needsSignIn(instance)) return t("model.signInRequired");
  return instance.snapshot.version ?? t("model.ready");
}

/** The others capitalize cleanly; "xhigh" would read "Xhigh". */
export function effortLabel(level: EffortLevel): string {
  return level === "xhigh" ? "X-High" : level[0].toUpperCase() + level.slice(1);
}

/** How hard the bot thinks, for the engine it currently runs on. Rendered
 * both in the picker's popover and in the settings dialog's Model section so
 * the two cannot drift: one list of levels, one `setModel` dispatch.
 *
 * `undefined` ("Default") is not the `none` level — Default sends nothing and
 * lets the engine decide, `none` is a level the engine is told to use. Only
 * pi offers both, and dropping either would change what an existing bot
 * sends, so both stay and the tooltips say which is which. */
export function EffortRow({
  bot,
  threadId,
  updateBotDefault,
  className,
  label,
}: {
  bot: Bot;
  threadId?: string;
  updateBotDefault?: boolean;
  className?: string;
  label?: ReactNode;
}) {
  const { state, dispatch } = useStore();
  const selection = bot.modelSelection;
  const instance = state.instances.find((candidate) => candidate.instanceId === selection.instanceId);
  if (instance?.capabilities?.modelVariants) {
    return <ModelVariantRow bot={bot} threadId={threadId} updateBotDefault={updateBotDefault} className={className} label={label} />;
  }
  const levels = instance?.capabilities?.effortLevels;
  // An engine with no levels gets no control at all, not an empty one.
  if (!levels?.length) return null;

  return (
    <div className={className}>
      {label}
      {/* wraps rather than dividing a fixed width: pi offers Default plus six
          levels, which a segmented control would squeeze in the popover */}
      <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="Reasoning effort">
        {[undefined, ...levels].map((level) => (
          <button
            key={level ?? "default"}
            type="button"
            aria-pressed={selection.effort === level}
            title={
              level === undefined
                ? "Send no effort level and let the engine decide"
                : `Ask for ${effortLabel(level)} reasoning effort`
            }
            onClick={() => dispatch({ type: "setModel", botId: bot.id, threadId, ...(updateBotDefault ? { updateBotDefault: true } : {}), selection: { ...selection, effort: level } })}
            className={cn(
              "rounded-full border px-2.5 py-1 text-[12px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70",
              selection.effort === level
                ? "border-accent/60 bg-control text-ink"
                : "border-hairline/40 text-ink-secondary hover:bg-control/60 hover:text-ink",
            )}
          >
            {level === undefined ? "Default" : effortLabel(level)}
          </button>
        ))}
      </div>
    </div>
  );
}

function variantLabel(option: ModelVariantOption): string {
  return option.id === "default" ? "OpenCode default" : option.label;
}

/** ACP variant ids are opaque; their model/session declares the available choices. */
export function ModelVariantRow({ bot, threadId, updateBotDefault, className, label }: {
  bot: Bot;
  threadId?: string;
  updateBotDefault?: boolean;
  className?: string;
  label?: ReactNode;
}) {
  const { state, dispatch } = useStore();
  const selection = bot.modelSelection;
  const instance = state.instances.find((candidate) => candidate.instanceId === selection.instanceId);
  if (!instance?.capabilities?.modelVariants) return null;
  const session = state.modelVariantSessions[threadId ?? bot.threadId];
  const reported = session?.instanceId === selection.instanceId && session.model === selection.model ? session.variants : undefined;
  const options = reported?.options ?? instance.models.options.find((option) => option.id === selection.model)?.variants ?? [];
  if (!options.length && selection.variant === undefined) return null;
  const missing = selection.variant !== undefined && !options.some((option) => option.id === selection.variant);
  const unavailable = missing && reported !== undefined;
  const current = reported?.currentValue;
  const choose = (variant?: string) => {
    const { effort: _effort, variant: _variant, ...model } = selection;
    dispatch({ type: "setModel", botId: bot.id, threadId, ...(updateBotDefault ? { updateBotDefault: true } : {}),
      selection: { ...model, ...(variant !== undefined ? { variant } : {}) } });
  };
  return (
    <div className={className}>
      {label}
      {(selection.variant === undefined || missing) && (
        <p className="mt-2 text-[12px] text-ink-secondary">
          {unavailable ? `Saved variant “${selection.variant}” is unavailable. Choose an available variant.`
            : missing ? `Saved variant “${selection.variant}” has not been checked in this session.` : "No variant selected."}
          {current !== undefined && ` Session: ${variantLabel(options.find((option) => option.id === current) ?? { id: current, label: current })}.`}
        </p>
      )}
      {selection.variant !== undefined && (
        <button type="button" disabled={bot.busy} onClick={() => choose()}
          title="Send no variant selection; OpenCode keeps its session or configured setting"
          className="mt-2 block text-[12px] text-ink-secondary underline underline-offset-2 hover:text-ink disabled:opacity-50">
          Clear variant selection
        </button>
      )}
      {options.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="Reasoning variant">
          {options.map((option) => (
            <button
              key={option.id}
              type="button"
              disabled={bot.busy}
              aria-pressed={selection.variant === option.id}
              title={`Use ${variantLabel(option)} for this model`}
              onClick={() => choose(option.id)}
              className={cn(
                "rounded-full border px-2.5 py-1 text-[12px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 disabled:opacity-50",
                selection.variant === option.id ? "border-accent/60 bg-control text-ink" : "border-hairline/40 text-ink-secondary hover:bg-control/60 hover:text-ink",
              )}
            >
              {variantLabel(option)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Switching models must not carry an opaque variant from the previous model. */
export function modelSelectionForPick(selection: ModelSelection, instance: InstanceInfo, model: string): ModelSelection {
  const next: ModelSelection = { instanceId: instance.instanceId, model };
  if (instance.instanceId === selection.instanceId) {
    if (instance.capabilities?.modelVariants) {
      if (model === selection.model && selection.variant !== undefined) next.variant = selection.variant;
    } else if (selection.effort) next.effort = selection.effort;
  }
  return next;
}

/** A model's class, as a small badge beside its name. */
export function ClassBadge({ modelClass }: { modelClass: ModelClass }) {
  return (
    <span data-model-class-badge className="shrink-0 rounded bg-accent/10 px-1.5 py-px text-[10px] text-accent" title={t("modelClasses.badgeTitle", { name: modelClass })}>
      {modelClass}
    </span>
  );
}

/** Which view a click on the chip opens: a plain click offers the classes,
 * also when the current model has no class (Chibi pinned to an ungraded
 * model must still reach them); ⌘-click (Ctrl-click off macOS) opens every
 * provider and model. A workspace with no class choice, and the settings
 * dialog's contained picker, always open the models. */
export function pickerModeForClick(input: { metaKey: boolean; ctrlKey: boolean; classed: boolean; contained: boolean }): "classes" | "models" {
  if (!input.classed || input.contained || input.metaKey || input.ctrlKey) return "models";
  return "classes";
}

/** The "⌘" or "Ctrl" a hint names, for this platform. */
export const modifierKeyName = (mac: boolean) => (mac ? "⌘" : "Ctrl");

/** The model chip's plain-click menu: "Automatic (by tier: Plata)" and the
 * four classes, each with the model its ladder would run this bot on now
 * (GET /api/bots/:id/model-classes). Choosing one puts the bot or thread on
 * that class (setModelClass); the current mode is checked, and a pinned bot
 * or thread checks none. */
export function ClassMenu({ choices, mode, mac, onChoose, onMore, disabled }: {
  /** Null while the server is asked. */
  choices: BotClassChoices | null;
  mode?: EngineMode;
  mac: boolean;
  onChoose: (modelClass: ModelClass | null) => void;
  onMore: () => void;
  disabled?: boolean;
}) {
  const moveFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-class-item]:not(:disabled)")];
    if (!items.length) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? (at + 1) % items.length : (at <= 0 ? items.length : at) - 1;
    items[next]?.focus();
  };
  const automatic = choices?.options.find((option) => option.modelClass === choices.tierClass);
  const row = (key: string, name: string, detail: string | undefined, ready: boolean, checked: boolean, title: string | undefined, choose: () => void) => (
    <button
      key={key}
      type="button"
      data-class-item={key}
      role="menuitemradio"
      aria-checked={checked}
      disabled={disabled || (choices !== null && !ready)}
      title={title}
      onClick={() => choices && choose()}
      className={cn(
        "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-control/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70",
        "disabled:cursor-not-allowed disabled:hover:bg-transparent",
        checked && "bg-control",
      )}
    >
      <span className="min-w-0">
        <span className={cn("block text-[13px]", choices !== null && !ready ? "text-ink-secondary/60" : "text-ink")}>{name}</span>
        <span className="block truncate text-[11.5px] text-ink-secondary">
          {choices === null ? t("modelClasses.loading") : detail ?? t("modelClasses.choiceNothingReady")}
        </span>
      </span>
      {checked && <Check size={14} className="shrink-0 text-accent" />}
    </button>
  );
  return (
    <div data-class-menu role="menu" aria-label={t("modelClasses.menuLabel")} onKeyDown={moveFocus} className="flex min-h-0 flex-1 flex-col p-1.5">
      <div className="min-h-0 flex-1 overflow-y-auto">
      {choices && row("tier", t("modelClasses.choiceAutomatic"), automatic?.label && t("modelClasses.autoDetail", { name: choices.tierClass, model: automatic.label }), true, mode?.kind === "tier",
        t("botModel.mode.automaticHint"), () => onChoose(null))}{choices && !choices.disabled && <FreeModelsToggle on={choices.includeFree} disabled={disabled} />}
      {(choices?.options ?? (["Mezcal", "Plata", "Reposado", "Añejo"] as const).map((modelClass) => ({ modelClass, label: undefined, selection: undefined })))
        .map((option) => row(option.modelClass, option.modelClass, option.label, Boolean(option.selection),
          mode?.kind === "class" && mode.modelClass === option.modelClass, t("modelClasses.choiceTitle", { name: option.modelClass }),
          () => onChoose(option.modelClass)))}
      {mode?.kind === "pinned" && <p className="px-2.5 pt-1 text-[11px] text-ink-secondary">{t("modelClasses.choicePinned")}</p>}
      </div>
      {/* Outside the scroller: the way to every model stays in view. */}
      <button
        type="button"
        data-class-more
        onClick={onMore}
        className="mt-1 flex w-full shrink-0 items-center justify-between gap-2 rounded-lg border-t border-hairline/40 px-2.5 py-2 text-left text-[12.5px] text-ink-secondary hover:bg-control/60 hover:text-ink"
      >
        <span>{t("modelClasses.moreModels")}</span>
        <span className="flex items-center gap-1 text-[11px]">
          {t("modelClasses.clickHint", { key: modifierKeyName(mac) })}
          <ChevronRight size={13} />
        </span>
      </button>
    </div>
  );
}

/** "Save as default" pins the thread's model as the bot's default; "Reset
 * to default" puts the thread and the bot back on Automatic, the tier's
 * ladder, clearing any pin or class (setModelClass with null). */
export function DefaultActions({ bot, profile, threadId, automatic, className }: {
  /** The bot as this thread sees it. */
  bot: Bot;
  /** The bot's stored profile, for its default and pin. */
  profile: Bot;
  threadId?: string;
  /** The thread and the bot already follow the tier. */
  automatic: boolean;
  className?: string;
}) {
  const { dispatch } = useStore();
  const selection = bot.modelSelection;
  const alreadyDefault = profile.enginePin === true && profile.modelSelection.instanceId === selection.instanceId && profile.modelSelection.model === selection.model
    && profile.modelSelection.effort === selection.effort && profile.modelSelection.variant === selection.variant;
  const button = "whitespace-nowrap rounded-lg px-1.5 py-1 text-[12px] text-ink-secondary hover:bg-control/60 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent";
  return (
    <div data-model-defaults className={cn("flex items-center", className)}>
      <button type="button" data-model-save-default disabled={Boolean(bot.busy) || alreadyDefault} title={t("model.saveDefaultTitle")} className={button}
        onClick={() => dispatch({ type: "setModel", botId: bot.id, threadId: threadId ?? bot.threadId, updateBotDefault: true, selection })}>
        {t("model.saveDefault")}
      </button>
      <button type="button" data-model-reset-default disabled={Boolean(bot.busy) || automatic} title={t("model.resetDefaultTitle")} className={button}
        onClick={() => dispatch({ type: "setModelClass", botId: bot.id, threadId: threadId ?? bot.threadId, modelClass: null, updateBotDefault: true })}>
        {t("model.resetDefault")}
      </button>
    </div>
  );
}

function ModelRow({
  option,
  current,
  defaultId,
  onPick,
  modelClass,
  effort,
  blocked,
}: {
  option: ModelOption;
  current: boolean;
  defaultId: string;
  onPick: () => void;
  modelClass?: ModelClass;
  /** The effort the bot asks for, shown on the current model: "GPT-6 Astra (Medium)". */
  effort?: EffortLevel;
  /** Why this bot cannot use the model here: the row stays, greyed, with the reason. */
  blocked?: string;
}) {
  return (
    <button
      type="button"
      data-model-option={option.id}
      onClick={onPick}
      disabled={Boolean(blocked) && !current}
      title={blocked}
      className={cn(
        "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-ink hover:bg-control/60",
        "disabled:cursor-not-allowed disabled:text-ink-secondary/60 disabled:hover:bg-transparent",
        current && "bg-control",
        blocked && "flex-wrap",
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate">{option.label}{current && effort ? ` (${effortLabel(effort)})` : ""}</span>
        {modelClass && <ClassBadge modelClass={modelClass} />}
        {option.provider && (
          <span
            className="shrink-0 rounded bg-inset px-1.5 py-px text-[10px] text-ink-secondary"
            title={t("model.provider", { name: option.provider })}
          >
            {option.provider}
          </span>
        )}
        {option.id === defaultId && (
          <span className="shrink-0 rounded bg-inset px-1.5 py-px text-[10px] text-ink-secondary">Default</span>
        )}
        {option.loaded && (
          <span className="shrink-0 rounded bg-accent/10 px-1.5 py-px text-[10px] text-accent">Loaded</span>
        )}
      </span>
      {current && <Check size={14} className="shrink-0 text-accent" />}
      {blocked && <span className="w-full text-[11.5px] leading-snug text-ink-secondary">{blocked}</span>}
    </button>
  );
}

function ModelSearch({
  value,
  onChange,
  onEscape,
  local,
}: {
  value: string;
  onChange: (value: string) => void;
  onEscape: () => void;
  local: boolean;
}) {
  return (
    <div className="shrink-0 px-2 pb-2">
      <div className="flex items-center gap-2 rounded-lg border border-hairline/40 bg-inset px-2.5 py-1.5 focus-within:border-accent/60">
        <Search size={13} className="shrink-0 text-ink-secondary" />
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            onEscape();
          }}
          placeholder={t("model.search")}
          aria-label={local ? t("model.searchLocal") : t("model.search")}
          className="w-full bg-transparent text-[12.5px] text-ink placeholder:text-ink-secondary focus:outline-none"
        />
      </div>
    </div>
  );
}

/** A rail entry's key: one engine, or one host of a harness. */
export const railKeyOf = (instance: InstanceInfo) => (instance as Partial<RailInstance>).railKey ?? instance.instanceId;

/** The name every list shows (shared/engine-choices.ts): the rail entry's,
 * else the server's, else (an older server) the provider and the account,
 * since two accounts of one provider can share a name ("Work"). */
export function engineName(instance: Pick<InstanceInfo, "displayName" | "providerAccount" | "label"> & { railLabel?: string }): string {
  if (instance.railLabel) return instance.railLabel;
  if (instance.label) return instance.label;
  const provider = instance.providerAccount?.label;
  return provider && !instance.displayName.toLowerCase().includes(provider.toLowerCase())
    ? `${provider} · ${instance.displayName}` : instance.displayName;
}

export function ModelEngineRail({ instances, selectedInstance, claudeInstance, onSelect }: {
  instances: InstanceInfo[];
  selectedInstance?: InstanceInfo;
  claudeInstance?: InstanceInfo;
  onSelect: (instance: InstanceInfo) => void;
}) {
  const firstClaude = instances.find((instance) => instance.driverKind === "claudeAgent" && instance.claudeAccount?.isDefault)
    ?? instances.find((instance) => instance.driverKind === "claudeAgent");
  const providers = instances.filter((instance) => instance.driverKind !== "claudeAgent" || instance === firstClaude);
  const { subscription, custom: local } = splitEngineRail(providers);
  const railButton = (instance: InstanceInfo) => {
    const claude = instance.driverKind === "claudeAgent";
    const target = claude ? claudeInstance ?? instance : instance;
    const selected = claude ? selectedInstance?.driverKind === "claudeAgent" : selectedInstance !== undefined && railKeyOf(instance) === railKeyOf(selectedInstance);
    const label = claude ? "Claude" : engineName(instance);
    const attention = needsCli(target) || needsSignIn(target) || Boolean(target.snapshot.update);
    const managedBy = target.policy ? t("policy.managedBy", { organization: target.policy.organizationName }) : undefined;
    return (
      <button
        type="button"
        key={railKeyOf(instance)}
        onClick={() => onSelect(target)}
        aria-label={managedBy ? `${label} · ${managedBy}` : label}
        aria-pressed={selected}
        title={`${label} · ${managedBy ?? engineStatus(target)}`}
        className={cn("relative flex size-9 items-center justify-center rounded-lg", selected ? "bg-control ring-1 ring-hairline/50" : "hover:bg-control/60", managedBy && "opacity-40")}
      >
        <InstanceProviderMark instance={target} size={18} />
        {attention && <span className="absolute bottom-0.5 right-0.5 size-1.5 rounded-full bg-warning ring-2 ring-panel" />}
      </button>
    );
  };
  return (
    <div className="flex w-14 shrink-0 flex-col gap-1 overflow-y-auto border-r border-hairline/40 bg-panel p-2">
      {subscription.length > 0 && <EngineGroupLabel className="px-0 pb-0.5 pt-0.5 text-center text-[9px]">Cloud</EngineGroupLabel>}
      {subscription.map(railButton)}
      {local.length > 0 && <EngineGroupLabel className="px-0 pb-0.5 pt-2 text-center text-[9px]">Local</EngineGroupLabel>}
      {local.map(railButton)}
    </div>
  );
}

export function ClaudeAccountSelect({ accounts, selectedId, onSelect }: {
  accounts: InstanceInfo[];
  selectedId: string;
  onSelect: (instance: InstanceInfo) => void;
}) {
  return (
    <label className="mt-2 flex min-w-0 items-center gap-2 text-[12px] text-ink-secondary">
      <span>{t("model.account")}:</span>
      <select
        aria-label={t("model.account")}
        value={selectedId}
        onChange={(event) => {
          const account = accounts.find((instance) => instance.instanceId === event.target.value);
          if (account) onSelect(account);
        }}
        className="min-w-0 flex-1 rounded-lg border border-hairline/40 bg-inset px-2 py-1.5 text-[12px] text-ink focus:border-accent/60 focus:outline-none"
      >
        {accounts.map((account) => <option key={account.instanceId} value={account.instanceId}>{engineName(account)}</option>)}
      </select>
    </label>
  );
}

export function ModelPicker({
  bot,
  threadId,
  className,
  contained = false,
  label,
}: {
  bot: Bot;
  threadId?: string;
  className?: string;
  /** Expand the menu in-flow under the trigger so it cannot overflow a
   * narrow parent (the Agent profile sidebar). */
  contained?: boolean;
  label?: ReactNode;
}) {
  const { state, dispatch, refreshInstances, refreshModels: refreshInstanceModels } = useStore();
  const classes = useModelClasses();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"classes" | "models">("models");
  const mac = isMacPlatform();
  const [railId, setRailId] = useState<string | null>(null);
  const [pane, setPane] = useState<"main" | "custom">("main");
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [scope, setScope] = useState<"bot" | "thread">("thread");
  const [pendingSwitch, setPendingSwitch] = useState<PendingModelSwitch | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const refreshingRef = useRef(false);
  const lastClaudeIdRef = useRef<string | null>(null);
  // True while the local pane is showing only because the provider listed no
  // official models yet; see nextPickerPane.
  const autoCustomRef = useRef(false);
  const choosePane = useCallback((next: "main" | "custom", auto = false) => {
    autoCustomRef.current = auto && next === "custom";
    setPane(next);
  }, []);

  const selection = bot.modelSelection;
  const active = state.instances.find((instance) => instance.instanceId === selection.instanceId);
  // A subscription bot is offered its own account's models only (shared/subscription-bots.ts).
  // One rail entry per provider, and per host of a harness that reaches
  // several companies, each with only its own models (shared/engine-choices.ts).
  const pickerInstances = railInstances(subscriptionPickerInstances(bot, configuredModelInstances(state.instances)));
  const selectedVariantLabel = selection.variant === undefined ? undefined : variantLabel(
    active?.models.options.find((option) => option.id === selection.model)?.variants?.find((option) => option.id === selection.variant)
      ?? { id: selection.variant, label: selection.variant },
  );
  const activeOption = active?.models.options.find((option) => option.id === selection.model);
  const activeClass = classOfModel(classes, active?.driverKind, selection.model, activeOption?.custom || active?.access === "custom");
  // The chip names the class and effort; the effort is the one the bot asks
  // for, else the one the model id itself names (gemini-3.8-flash-medium).
  const chipClass = activeClass && selectedVariantLabel === undefined
    ? classChipLabel(activeClass.modelClass, selection.effort ?? activeClass.effort) : undefined;
  const claudeAccounts = pickerInstances.filter((instance, index, all) => instance.driverKind === "claudeAgent" && all.findIndex((other) => other.instanceId === instance.instanceId) === index); // one per account, not per rail host
  const multipleClaudeAccounts = state.instances.filter((instance) => instance.driverKind === "claudeAgent").length > 1;
  // A classed chip names only the class, at every width: no provider mark,
  // no account, no model. The model is in the tooltip and the open picker.
  const showActiveAccount = chipClass === undefined && multipleClaudeAccounts && active?.driverKind === "claudeAgent";
  const foldsNarrow = !contained && active !== undefined && chipClass === undefined;
  const claudeRailInstance = claudeAccounts.find((instance) => instance.instanceId === lastClaudeIdRef.current)
    ?? claudeAccounts.find((instance) => instance.instanceId === selection.instanceId) ?? claudeAccounts[0];
  const railInstance = (railId === null ? undefined : pickerInstances.find((instance) => instance.railKey === railId))
    ?? railEntryFor(pickerInstances, selection.instanceId, selection.model) ?? pickerInstances[0];
  const displayedInstanceId = railInstance?.railKey;
  const hasOfficialModels = Boolean(railInstance?.models.options.some((option) => !option.custom));
  const customOnly = isCustomOnly(railInstance);
  useEffect(() => {
    const noOfficial = customOnly || !hasOfficialModels;
    if (railId !== null && railId !== displayedInstanceId) {
      // A refresh can remove the provider being browsed. Reset its list, not
      // the saved model selection or the pane chosen when reopening the menu.
      choosePane(noOfficial ? "custom" : "main", true);
      setQuery("");
      setShowAll(false);
      return;
    }
    setPane((current) => {
      const next = nextPickerPane({ pane: current, noOfficial, autoCustom: autoCustomRef.current });
      if (!next) return current;
      autoCustomRef.current = next === "custom";
      return next;
    });
  }, [railId, displayedInstanceId, hasOfficialModels, customOnly, choosePane]);

  const refreshLocalInstances = useCallback(() => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    void refreshInstances()
      .catch(() => {
        // Keep the last known catalog when the app is temporarily offline.
      })
      .finally(() => {
        refreshingRef.current = false;
        setRefreshing(false);
      });
  }, [refreshInstances]);

  const refreshModels = useCallback(() => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    const instanceId = railInstance?.instanceId;
    void refreshInstances()
      .then(() => instanceId ? refreshInstanceModels(instanceId) : undefined)
      .catch(() => {
        // Keep the last known catalog when the app is temporarily offline.
      })
      .finally(() => {
        refreshingRef.current = false;
        setRefreshing(false);
      });
  }, [railInstance?.instanceId, refreshInstanceModels, refreshInstances]);

  useEffect(() => {
    if (open) refreshLocalInstances();
  }, [open, refreshLocalInstances]);

  useEffect(() => {
    if (bot.busy) setOpen(false);
  }, [bot.busy]);

  useEffect(() => {
    if (!open) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      const clickedNode = event.target instanceof Node ? event.target : null;
      if (!rootRef.current?.contains(clickedNode)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (query) setQuery("");
      else if (mode === "models" && pane === "custom" && railInstance?.models.options.some((option) => !option.custom)) choosePane("main");
      else setOpen(false);
    };
    window.addEventListener("mousedown", closeOnOutsideClick);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("mousedown", closeOnOutsideClick);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [open, mode, pane, query, railInstance, choosePane]);

  const resetList = () => {
    setQuery("");
    setShowAll(false);
  };

  const openFor = (instance: InstanceInfo | undefined) => {
    const official = instance?.models.options.filter((option) => !option.custom) ?? [];
    const selectedIsCustom = instance?.models.options.some(
      (option) => option.id === selection.model && option.custom,
    );
    if (selectedIsCustom) choosePane("custom");
    else choosePane(isCustomOnly(instance) || official.length === 0 ? "custom" : "main", true);
    resetList();
  };

  const selectRail = (instance: InstanceInfo) => {
    if (instance.driverKind === "claudeAgent") lastClaudeIdRef.current = instance.instanceId;
    setRailId(railKeyOf(instance));
    const official = instance.models.options.filter((option) => !option.custom);
    choosePane(isCustomOnly(instance) || official.length === 0 ? "custom" : "main", true);
    resetList();
  };

  // The class choice applies where a model choice would: this thread, or
  // the thread and the bot's default.
  const classThreadId = threadId ?? bot.threadId;
  const classForBot = !threadId || scope === "bot";
  const [classChoices, setClassChoices] = useState<BotClassChoices | null>(null);
  const [classRevision, setClassRevision] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    // No class choice (an older server, a hosted workspace) sends the class
    // menu to the models.
    api<BotClassChoices>(`/api/bots/${encodeURIComponent(bot.id)}/model-classes?threadId=${encodeURIComponent(classThreadId)}`)
      .then((next) => {
        if (!live) return;
        setClassChoices(next);
        if (next.disabled) setMode("models");
      }, () => { if (live) { setClassChoices(null); setMode("models"); } });
    return () => { live = false; };
  }, [open, bot.id, classThreadId, selection.instanceId, selection.model, bot.modelClass, bot.enginePin, classRevision]);
  const classMode = classChoices && (classForBot ? classChoices.bot : classChoices.thread ?? classChoices.bot);
  const chooseClass = (modelClass: ModelClass | null) => {
    if (bot.busy) return;
    dispatch({ type: "setModelClass", botId: bot.id, threadId: classThreadId, modelClass, updateBotDefault: classForBot,
      onSaved: () => setClassRevision((revision) => revision + 1) });
    setOpen(false);
  };

  const applySwitch = (pending: PendingModelSwitch) => {
    dispatch({ type: "setModel", botId: pending.botId, threadId: pending.threadId, selection: pending.selection,
      updateBotDefault: pending.updateBotDefault, ...(pending.ask ? { resetApprovalToAsk: true } : {}) });
    if (pending.catchUp) markModelCatchUp(pending.threadId, pending.name);
  };

  const pick = (instance: InstanceInfo, model: string) => {
    if (bot.busy || instance.policy) return; if (isAtomicAuto(model)) return chooseClass(null); // one choice: Atomic Engine (Auto)
    const nextSelection = modelSelectionForPick(selection, instance, model);
    const updateBotDefault = !threadId || scope === "bot";
    const profile = state.bots.find((candidate) => candidate.id === bot.id) ?? bot;
    const targets = updateBotDefault ? [currentTaskBot(profile, threadId ?? bot.threadId), profile] : [bot];
    const ask = targets.some((target) => modelSwitchNeedsAsk(approvalModeFor(target),
      state.instances.find((candidate) => candidate.instanceId === target.modelSelection.instanceId)?.driverKind,
      instance.driverKind));
    const catchUp = Boolean(threadId) && switchNeedsCatchUp(selection.instanceId, instance.instanceId, bot.messages?.length ?? 0);
    const pending = { botId: bot.id, threadId: threadId ?? bot.threadId, selection: nextSelection, updateBotDefault,
      name: modelLabel(instance, model), ask, catchUp };
    if (ask || catchUp) setPendingSwitch(pending); else applySwitch(pending);
    setOpen(false);
  };

  const classesView = mode === "classes";
  // Reset is idle when the thread and the bot already follow the tier.
  const automatic = classChoices ? classChoices.bot.kind === "tier" && (classChoices.thread ?? classChoices.bot).kind === "tier"
    : bot.enginePin !== true && !bot.modelClass;
  const profile = state.bots?.find((candidate) => candidate.id === bot.id) ?? bot;
  const official = railInstance?.models.options.filter((option) => !option.custom) ?? [];
  const custom = railInstance?.models.options.filter((option) => option.custom) ?? [];
  const currentModel = selection.instanceId === railInstance?.instanceId ? selection.model : undefined;
  const filteredOfficial = filterCustomModels(official, query);
  const compactOfficial = railInstance
    ? suggestedModels(official, railInstance.models.default, currentModel, COMPACT_MODEL_COUNT)
    : [];
  const shownOfficial = query ? filteredOfficial : showAll ? official : compactOfficial;
  const filteredCustom = filterCustomModels(custom, query);
  // Local models (host::model rows) this bot cannot use on this engine stay
  // listed, greyed with the reason; an engine with none points at the
  // engines that list them, instead of an empty pane.
  const localBlock = railInstance ? localModelBlock(bot, railInstance) : undefined;
  const localRows = custom.filter((option) => option.id.includes("::"));
  const localElsewhere = railInstance && localRows.length === 0
    ? enginesRunningLocalModels(bot, pickerInstances.filter((instance) => instance.instanceId !== railInstance.instanceId)) : [];
  const localElsewhereLine = localElsewhere.length && railInstance
    ? t("model.localElsewhere", { engine: railInstance.displayName, engines: localElsewhere.join(", ") }) : undefined;
  const { pinned, rest } = partitionCustomModels(filteredCustom);
  const blocked = railInstance
    ? pane === "custom"
      ? needsCli(railInstance)
      : needsCli(railInstance) || needsSignIn(railInstance)
    : false;
  const canOpenCustom = Boolean(railInstance && !needsCli(railInstance));
  const canReturnToOfficial = official.length > 0 && !isCustomOnly(railInstance);

  const renderRow = (option: ModelOption) => (
    <ModelRow
      key={option.id}
      option={option}
      current={selection.instanceId === railInstance?.instanceId && selection.model === option.id}
      defaultId={railInstance?.models.default ?? ""}
      onPick={() => railInstance && pick(railInstance, option.id)}
      modelClass={classOfModel(classes, railInstance?.driverKind, option.id, option.custom || railInstance?.access === "custom")?.modelClass}
      effort={selection.effort}
      blocked={localBlock && option.custom && option.id.includes("::") ? t(localBlock) : undefined}
    />
  );

  const trigger = (
    <button data-tour="model"
      type="button"
      disabled={Boolean(bot.busy)}
      onClick={(event) => {
        if (bot.busy) return;
        if (active?.driverKind === "claudeAgent") lastClaudeIdRef.current = active.instanceId;
        const initial = railEntryFor(pickerInstances, selection.instanceId, selection.model) ?? pickerInstances[0];
        const nextMode = pickerModeForClick({ metaKey: event.metaKey, ctrlKey: event.ctrlKey, classed: classChoices?.disabled !== true, contained });
        // ⌘-click on an open class menu moves it to the models instead of closing it.
        const switching = open && nextMode !== mode;
        setRailId(initial?.railKey ?? null);
        setMode(nextMode);
        setOpen((wasOpen) => {
          const next = switching || !wasOpen;
          if (next) openFor(initial);
          return next;
        });
      }}
      aria-expanded={open && !bot.busy}
      aria-haspopup="dialog"
      className={cn(
        "flex items-center gap-1.5 rounded-full border border-hairline/40 bg-control/60 py-1 pl-2 pr-2.5 text-[13px] text-ink hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-control/60",
        // in a narrow chat header fold to a rounded square with just the
        // provider mark; the model name rides the tooltip (a bot with no
        // resolved engine keeps its label — the mark is what would hide it).
        // Multiple Claude accounts keep their name even in the compact chip.
        foldsNarrow && !showActiveAccount && COMPACT_SQUARE,
      )}
      title={
        bot.busy
          ? t(threadId ? "model.threadBusy" : "model.busy")
          : active
          ? `${engineName(active)} · ${modelLabel(active, selection.model)}${
              modelProvider(active, selection.model) ? ` · ${modelProvider(active, selection.model)}` : ""
            }${selectedVariantLabel ? ` · ${selectedVariantLabel}` : selection.effort ? ` · ${effortLabel(selection.effort)} effort` : ""}${
              activeClass ? ` · ${activeClass.modelClass}` : ""}${
              chipClass !== undefined && !contained ? `\n${t("modelClasses.chipHint", { key: modifierKeyName(mac) })}` : ""}`
          : selection.model
      }
    >
      {active && chipClass === undefined && <InstanceProviderMark instance={active} size={14} />}
      {!contained && showActiveAccount && (
        <span data-model-account-compact className="hidden max-w-20 truncate @max-4xl/chathead:inline">{active.displayName}</span>
      )}
      <span className={cn("flex min-w-0 items-center gap-1", foldsNarrow && "@max-4xl/chathead:hidden")}>
        <span className="max-w-[160px] truncate">
          {showActiveAccount && (
            <span data-model-account className="text-ink-secondary">{active.displayName} · </span>
          )}
          {chipClass !== undefined ? (
            // The class stays put when failover moves a turn to another
            // model of the same class; the model is in the tooltip and the
            // open picker.
            <span data-model-class>{chipClass}</span>
          ) : (
            <>
              {modelLabel(active, selection.model)}
              {active && modelProvider(active, selection.model) && (
                <span className="text-ink-secondary"> · {modelProvider(active, selection.model)}</span>
              )}
            </>
          )}
        </span>
        {active && engineBilling(active) === "free" && <span data-model-free className="shrink-0 text-ink-secondary">· {t("model.free")}</span>}
        {/* outside the truncating span: a long model name must not be what
            hides the effort the header exists to surface */}
        {selectedVariantLabel !== undefined ? (
          <span data-model-variant className="max-w-[120px] truncate text-ink-secondary">· {selectedVariantLabel}</span>
        ) : chipClass === undefined && selection.effort && (
          <span data-model-effort className="shrink-0 text-ink-secondary">
            · {effortLabel(selection.effort)}
          </span>
        )}
      </span>
      <ChevronDown
        size={14}
        className={cn(
          "text-ink-secondary transition-transform",
          open && "rotate-180",
          foldsNarrow && "@max-4xl/chathead:hidden",
        )}
      />
    </button>
  );

  return (
    <div ref={rootRef} className={cn(contained ? "w-full" : "relative", className)}>
      {contained ? (
        <div className="flex items-center justify-between gap-4">
          {label}
          {trigger}
        </div>
      ) : (
        trigger
      )}

      {open && !bot.busy && (
        <div
          data-model-picker-content
          role="dialog"
          aria-label={t("model.choose")}
          className={cn(
            "flex overflow-hidden rounded-2xl border border-hairline/50 bg-card",
            contained
              ? "relative mt-3 w-full max-h-[min(420px,50dvh)]"
              : cn("absolute right-0 top-full z-30 mt-2 max-w-[calc(100vw-2rem)] shadow-2xl shadow-black/50",
                classesView
                  ? "w-[300px] max-h-[min(480px,calc(100dvh-7rem))]"
                  : "h-[min(480px,calc(100dvh-7rem))] w-[420px]"),
          )}
        >
          {!classesView && pickerInstances.length > 0 && <ModelEngineRail instances={pickerInstances} selectedInstance={railInstance} claudeInstance={claudeRailInstance} onSelect={selectRail} />}

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {!classesView && active && activeClass && (
              <div data-model-current className="flex shrink-0 items-center gap-2 border-b border-hairline/40 px-3 py-2 text-[12px] text-ink-secondary">
                <span className="min-w-0 truncate">
                  {t("modelClasses.now", { model: `${modelLabel(active, selection.model)}${selection.effort ? ` (${effortLabel(selection.effort)})` : ""}` })}
                </span>
                <ClassBadge modelClass={activeClass.modelClass} />
              </div>
            )}
            {threadId && (
              <div className="shrink-0 border-b border-hairline/40 px-3 py-2">
                <div role="group" aria-label="Apply model changes to" className="flex gap-1">
                  {(["thread", "bot"] as const).map((value) => (
                    <button key={value} type="button" aria-pressed={scope === value} onClick={() => setScope(value)}
                      className={cn("rounded-lg px-2 py-1 text-[12px]", scope === value ? "bg-control text-ink" : "text-ink-secondary hover:bg-control/60")}>
                      {value === "bot" ? "Thread + bot default" : "Only this thread"}
                    </button>
                  ))}
                </div>
                <p className="mt-1 text-[11px] text-ink-secondary">
                  {scope === "bot" ? "This thread, groups, and new threads. Other existing threads keep their model." : "Other threads and groups keep their model."}
                </p>
              </div>
            )}
            {classesView ? (
              <>
                <div className="flex min-h-0 flex-1 flex-col">
                  <ClassMenu choices={classChoices} mode={classMode ?? undefined} mac={mac} onChoose={chooseClass} onMore={() => setMode("models")}
                    disabled={Boolean(bot.busy)} />
                </div>
                <EffortRow
                  bot={bot}
                  threadId={threadId}
                  updateBotDefault={Boolean(threadId && scope === "bot")}
                  className="shrink-0 border-t border-hairline/40 px-4 py-3"
                  label={<span className="text-[12.5px] font-medium text-ink">{active?.capabilities?.modelVariants ? "Reasoning" : "Effort"}</span>}
                />
              </>
            ) : railInstance ? (
              <>
                <div className="shrink-0 px-4 pb-2 pt-3.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="truncate text-[14px] font-semibold text-ink">{railInstance.driverKind === "claudeAgent" ? "Claude" : engineName(railInstance)}</div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        data-model-refresh
                        disabled={refreshing}
                        onClick={refreshModels}
                        aria-label={
                          refreshing
                            ? t("model.refreshing", { name: railInstance.displayName })
                            : t("model.refresh", { name: railInstance.displayName })
                        }
                        title={t("model.refreshTitle")}
                        className="flex size-6 items-center justify-center rounded-md text-ink-secondary hover:bg-control hover:text-ink disabled:cursor-wait disabled:opacity-70"
                      >
                        {refreshing ? (
                          <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <RefreshCw size={12} aria-hidden="true" />
                        )}
                      </button>
                      <span
                        className={cn(
                          "shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium",
                          blocked ? "bg-warning/10 text-warning" : "bg-success/10 text-success",
                        )}
                      >
                        {pane === "custom" && !blocked ? t("model.localModels") : engineStatus(railInstance)}
                      </span>
                    </div>
                  </div>
                  {railInstance.driverKind === "claudeAgent" && (
                    <ClaudeAccountSelect accounts={claudeAccounts} selectedId={railInstance.instanceId} onSelect={selectRail} />
                  )}
                  {railInstance.snapshot.authenticated && railInstance.snapshot.account && (
                    <p className="mt-1 break-words text-[11px] text-ink-secondary">
                      {[railInstance.snapshot.account.email, railInstance.snapshot.account.organization].filter(Boolean).join(" · ")}
                    </p>
                  )}
                  <div className="mt-0.5 text-[11.5px] text-ink-secondary">
                    {pane === "custom" ? t("model.localHint") : t(threadId && scope === "thread" ? "model.chooseThreadHint" : "model.chooseHint")}
                  </div>
                </div>

                {pane === "custom" && canReturnToOfficial && (
                  <button
                    type="button"
                    onClick={() => {
                      choosePane("main");
                      resetList();
                    }}
                    className="mx-2 mb-1 flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[12px] text-ink-secondary hover:bg-control/60"
                  >
                    <ChevronLeft size={13} /> {t("model.backTo", { name: railInstance.displayName })}
                  </button>
                )}

                {railInstance.policy ? (
                  // The organisation does not allow this engine: shown, never pickable.
                  <div data-policy-blocked className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-1 text-[12.5px] leading-relaxed text-ink-secondary">
                    <p className="font-medium text-ink">{t("policy.managedBy", { organization: railInstance.policy.organizationName })}</p>
                    <p className="mt-1">{t("policy.modelBlocked", { organization: railInstance.policy.organizationName })}</p>
                  </div>
                ) : blocked ? (
                  <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-1">
                    <EngineSetup instance={railInstance} intent={pane === "custom" ? "inject" : "cloud"} />
                    {railInstance.claudeAccount && needsSignIn(railInstance) && pane !== "custom" && (
                      <p className="mt-2 text-[11.5px] leading-relaxed text-ink-secondary">
                        {railInstance.claudeAccount.signInShell === "powershell" && `${t("engines.account.powershell")} `}
                        {t("engines.account.signInHint")}
                      </p>
                    )}
                    <p className="mt-2 text-center text-[11.5px] text-ink-secondary/70">
                      {pane === "main" && official.length > 0
                        ? official.length === 1
                          ? t("model.afterSetupOne")
                          : t("model.afterSetupMany", { count: official.length })
                        : t("model.localSoon")}
                    </p>
                  </div>
                ) : (
                  <>
                    {((pane === "main" && official.length > COMPACT_MODEL_COUNT) ||
                      (pane === "custom" && custom.length > COMPACT_MODEL_COUNT)) && (
                      <ModelSearch
                        value={query}
                        local={pane === "custom"}
                        onChange={(value) => {
                          setQuery(value);
                          if (value) setShowAll(true);
                        }}
                        onEscape={() => {
                          if (query) setQuery("");
                          else if (pane === "custom" && canReturnToOfficial) choosePane("main");
                        }}
                      />
                    )}

                    <div data-model-options-scroll className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
                      {pane === "main" ? (
                        <>
                          <EngineGroupLabel className="px-2 pb-1 pt-0.5">
                            {query
                              ? t("model.results", { count: filteredOfficial.length })
                              : showAll
                                ? t("model.allModels", { count: official.length })
                                : t("model.suggested")}
                          </EngineGroupLabel>
                          {shownOfficial.map(renderRow)}
                          {shownOfficial.length === 0 && (
                            <div className="px-2 py-5 text-center text-[12.5px] text-ink-secondary">
                              {t("model.noMatch", { query: query.trim() })}
                            </div>
                          )}
                          {!query && !showAll && official.length > compactOfficial.length && (
                            <button
                              type="button"
                              onClick={() => setShowAll(true)}
                              className="mt-1 flex w-full items-center justify-between rounded-lg border-t border-hairline/40 px-2.5 py-2 text-[12.5px] font-medium text-ink-secondary hover:bg-control/60 hover:text-ink"
                            >
                              {t("model.showAll", { count: official.length })} <ChevronDown size={13} />
                            </button>
                          )}
                          {!query && showAll && official.length > COMPACT_MODEL_COUNT && (
                            <button
                              type="button"
                              onClick={() => setShowAll(false)}
                              className="mt-1 w-full rounded-lg px-2.5 py-2 text-[12px] text-ink-secondary hover:bg-control/60 hover:text-ink"
                            >
                              {t("model.showSuggested")}
                            </button>
                          )}
                          {railInstance.snapshot.update && (
                            <EngineUpdateNotice update={railInstance.snapshot.update} instance={railInstance} className="mx-1 mt-2" />
                          )}
                        </>
                      ) : (
                        <>
                          {pinned.length > 0 && (
                            <EngineGroupLabel className="px-2 pb-1 pt-0.5">{t("model.loadedNow")}</EngineGroupLabel>
                          )}
                          {pinned.map(renderRow)}
                          {pinned.length > 0 && rest.length > 0 && (
                            <div className="mx-2 my-2 border-t border-hairline/40" role="separator" />
                          )}
                          {rest.map(renderRow)}
                          {localElsewhereLine && !query ? (
                            <div data-local-elsewhere className="mx-1 mt-1 rounded-xl border border-dashed border-hairline/50 px-3 py-3 text-[11.5px] leading-relaxed text-ink-secondary">
                              {localElsewhereLine}
                            </div>
                          ) : custom.length === 0 && (
                            <div className="mx-1 rounded-xl border border-dashed border-hairline/50 px-3 py-5 text-center">
                              <div className="text-[12.5px] font-medium text-ink">{t("model.noLocal")}</div>
                              <div className="mt-1 text-[11.5px] leading-relaxed text-ink-secondary">
                                {t("model.noLocalHint")}
                              </div>
                            </div>
                          )}
                          {custom.length > 0 && filteredCustom.length === 0 && (
                            <div className="px-2 py-5 text-center text-[12.5px] text-ink-secondary">
                              {t("model.noMatch", { query: query.trim() })}
                            </div>
                          )}
                        </>
                      )}

                      {/* Models are the primary content. Secondary controls
                          follow them in this same scroller so they cannot
                          collapse the suggested rows out of view. */}
                      {!contained && (
                        <EffortRow
                          bot={bot}
                          threadId={threadId}
                          updateBotDefault={Boolean(threadId && scope === "bot")}
                          className="mx-[-0.5rem] mt-2 border-t border-hairline/40 px-4 py-3"
                          label={<span className="text-[12.5px] font-medium text-ink">{active?.capabilities?.modelVariants ? "Reasoning" : "Effort"}</span>}
                        />
                      )}

                      {pane === "main" && custom.length > 0 && (
                        <button
                          type="button"
                          aria-label={t("model.useLocalCount", { count: custom.length })}
                          disabled={!canOpenCustom}
                          onClick={() => {
                            choosePane("custom");
                            resetList();
                          }}
                          className="mx-[-0.5rem] flex w-[calc(100%+1rem)] items-center justify-between gap-2 border-t border-hairline/40 px-4 py-3 text-left text-[12.5px] font-medium text-ink hover:bg-control/60 disabled:cursor-not-allowed disabled:text-ink-secondary/40 disabled:hover:bg-transparent"
                        >
                          <span>{t("model.useLocal")}</span>
                          <span className="flex items-center gap-2">
                            <span className="rounded-full bg-inset px-2 py-0.5 text-[10.5px] text-ink-secondary">
                              {t("model.available", { count: custom.length })}
                            </span>
                            <ChevronRight size={14} className="text-ink-secondary" />
                          </span>
                        </button>
                      )}
                      {pane === "main" && custom.length === 0 && localElsewhereLine && (
                        <div data-local-elsewhere className="mx-[-0.5rem] border-t border-hairline/40 px-4 py-3 text-[12.5px] text-ink-secondary/70">
                          <div className="font-medium">{t("model.useLocal")}</div>
                          <div className="mt-0.5 text-[11.5px] leading-snug text-ink-secondary">{localElsewhereLine}</div>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </>
            ) : (
              <div className="px-4 py-5 text-[13px] text-ink-secondary">{t("model.noProviders")}</div>
            )}
            {/* One footer row: the popover's height is spent on the model list. */}
            <div className="flex shrink-0 items-center justify-between border-t border-hairline/40 pr-1.5">
              <button type="button" onClick={() => {
                setOpen(false);
                dispatch({ type: "toggleAppSettings", open: true, section: "engines" });
              }} className="min-w-0 flex-1 truncate py-2 pl-4 pr-1 text-left text-[12px] text-ink-secondary hover:bg-control/60 hover:text-ink">
                {t("settings.engines.title")}
              </button>
              {!classesView && !contained && <DefaultActions bot={bot} profile={profile} threadId={threadId} automatic={automatic} className="shrink-0" />}
            </div>
          </div>
        </div>
      )}
      <ModelSwitchConfirm pending={pendingSwitch} onCancel={() => setPendingSwitch(null)} onConfirm={(pending) => {
        if (!bot.busy && pending.botId === bot.id && pending.threadId === (threadId ?? bot.threadId)) applySwitch(pending);
        setPendingSwitch(null);
      }} />
    </div>
  );
}
