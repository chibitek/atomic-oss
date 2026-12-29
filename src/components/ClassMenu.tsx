import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { Check, ChevronRight } from "lucide-react";
import type { BotClassChoices, EngineMode, ModelClass } from "../../shared/engine-tiers";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { FreeModelsToggle } from "./FreeModelsToggle";

/** The model chip's plain-click menu: "Automatic (by tier: Plata)" and the
 * four classes, each with the model its ladder would run this bot on now
 * (GET /api/bots/:id/model-classes). Choosing one puts the bot or thread on
 * that class (setModelClass); the current mode is checked, and a pinned bot
 * or thread checks none. */
export function ClassMenu({ choices, mode, mac, onChoose, onMore, onModelDetails, children, disabled }: {
  /** Null while the server is asked. */
  choices: BotClassChoices | null;
  mode?: EngineMode;
  mac: boolean;
  onChoose: (modelClass: ModelClass | null) => void;
  onMore: () => void;
  onModelDetails?: () => void;
  children?: ReactNode;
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
        disabled={disabled}
        data-class-item="more"
        role="menuitem"
        onClick={onMore}
        className="mt-1 flex w-full shrink-0 items-center justify-between gap-2 rounded-lg border-t border-hairline/40 px-2.5 py-2 text-left text-[12.5px] text-ink-secondary hover:bg-control/60 hover:text-ink"
      >
        <span>{t("modelClasses.moreModels")}</span>
        <span className="flex items-center gap-1 text-[11px]">
          {t("modelClasses.clickHint", { key: (mac ? "⌘" : "Ctrl") })}
          <ChevronRight size={13} />
        </span>
      </button>
      {children}
      {onModelDetails && <button type="button" role="menuitem" data-class-item="details" onClick={onModelDetails}
        className="flex w-full shrink-0 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-ink-secondary hover:bg-control/60 hover:text-ink">
        Model details
      </button>}
    </div>
  );
}
