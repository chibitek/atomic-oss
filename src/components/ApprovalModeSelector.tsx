import { useEffect, useRef, useState } from "react";

import { approvalModeFor, supportsApprovalMode, type ApprovalMode } from "../../shared/approval-mode";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { approvalMenuModel } from "./approval-mode-menu";
import { approvalModeOptions, approvalModeOptionsFor } from "./approval-mode-options";
import { ApprovalModeMenu } from "./ApprovalModeMenu";
import { COMPOSER_POPOVER_ANCHOR, COMPOSER_POPOVER_PANEL } from "./ComposerPopover";

export {
  approvalModeOptions, approvalModeOptionsFor, approvalModeSelectionRequiresLocalDesktop, type ApprovalModeOption,
} from "./approval-mode-options";

/** How much this bot may do on its own, shown beside the composer with the
 * current mode as its icon. Opens a menu that lists GOD MODE first and then
 * every other level, each with its label and description, marks the one in
 * force, and returns the chosen mode to the caller. Compact (icon-only) by
 * default; `wide` renders the labeled variant used on bot settings. */
export function ApprovalModeSelector({
  approvalMode,
  autoApprove,
  providerName,
  driverKind,
  onSelect,
  align = "left",
  menuDirection = "up",
  wide = false,
  showLabel = false,
  disabled = false,
  trustedModesAvailable = true,
  godMode = false,
  godModeAvailable = true,
  workspaceOn = false,
  quietFullAccess = false,
  onOpenGoal,
  defaultOpen = false,
}: {
  approvalMode?: ApprovalMode;
  autoApprove?: boolean;
  providerName: string;
  driverKind: string;
  onSelect: (mode: ApprovalMode) => void;
  align?: "left" | "right";
  menuDirection?: "up" | "down";
  wide?: boolean;
  /** Keep the active mode readable beside the composer's other tools. */
  showLabel?: boolean;
  disabled?: boolean;
  /** This client may grant GOD MODE and Custom: the packaged desktop app on
   * the computer running the workspace. Elsewhere GOD MODE is still listed,
   * with the reason it cannot be turned on here. */
  trustedModesAvailable?: boolean;
  /** Workspace GOD MODE covers this bot: it runs in GOD MODE whatever its own
   * level, on every engine (one without a Full of its own has each tool
   * permission answered by the harness), so the trigger and the checked row
   * show that. Choosing another row takes this bot or conversation out of
   * GOD MODE and into that level. */
  godMode?: boolean;
  /** False on a shared workspace, which refuses GOD MODE. */
  godModeAvailable?: boolean;
  /** The workspace switch is on, even where another level was picked here. */
  workspaceOn?: boolean;
  /** Composer: full access has its own amber badge beside this trigger
   * (ComposerFullAccessBadge), so the trigger stays a plain icon and only one
   * mark is lit. */
  quietFullAccess?: boolean;
  /** Composer: open the Goal control, which is what keeps a bot working turn
   * after turn. GOD MODE only stops the approval prompts. */
  onOpenGoal?: () => void;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const savedMode = approvalModeFor({ approvalMode, autoApprove });
  // Old Antigravity Auto settings still ask. Do not display or silently grant
  // the new Auto/full-access behavior until the user explicitly selects it.
  const mode = driverKind === "antigravityAgent" && savedMode === "auto" ? "ask" : savedMode;
  const allOptions = approvalModeOptions();
  const workspaceGodMode = godMode;
  const current = (workspaceGodMode ? allOptions.find((option) => option.mode === "full") : undefined)
    ?? approvalModeOptionsFor(driverKind).find((option) => option.mode === mode)
    ?? allOptions.find((option) => option.mode === mode)
    ?? allOptions[0];
  const menu = open
    ? approvalMenuModel({ driverKind, providerName, mode, workspaceGodMode, trustedModesAvailable, godModeAvailable, workspaceOn })
    : null;

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [open]);

  const CurrentIcon = current.Icon;
  const fullAccess = workspaceGodMode || mode === "full";
  const lit = fullAccess && !quietFullAccess;
  const hint = fullAccess ? "Full access active" : disabled ? t("approvalMode.busy") : wide ? undefined : current.chip;
  return (
    <div className={wide ? "relative flex w-full items-center" : COMPOSER_POPOVER_ANCHOR} ref={wrapperRef}>
      <button
        type="button"
        data-testid="approval-mode-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("approvalMode.triggerAria", { mode: current.label, provider: providerName })}
        disabled={disabled}
        title={hint}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          wide
            ? "flex h-10 w-full items-center justify-between rounded-lg border border-hairline/40 bg-inset px-3.5 text-[13px] text-ink hover:bg-raised"
            : cn(
                "flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full text-ink-secondary hover:bg-control hover:text-ink",
                // A trigger that carries text is as wide as that text. The
                // fixed icon box is only for the icon alone: text in it spills
                // over the neighbouring controls.
                showLabel ? "px-3 text-[13px]" : "w-8",
              ),
          lit && "border border-accent/50 bg-accent/15 font-semibold text-accent",
          disabled && (lit ? "cursor-not-allowed" : "cursor-not-allowed opacity-45 hover:bg-transparent hover:text-ink-secondary"),
        )}
      >
        {wide ? (
          <span className="flex min-w-0 items-center gap-2">
            <CurrentIcon size={14} className="shrink-0 opacity-70" />
            <span className="truncate">{current.label}</span>
          </span>
        ) : (
          <>
            <CurrentIcon size={16} className="shrink-0 opacity-80" aria-hidden="true" />
            {showLabel && <span className="whitespace-nowrap">{current.chip}{fullAccess ? ": Active" : ""}</span>}
          </>
        )}
        {wide && <span aria-hidden className="text-[11px] text-ink-secondary">⌄</span>}
      </button>

      {menu && (
        <ApprovalModeMenu
          model={menu}
          providerName={providerName}
          planUnavailable={!supportsApprovalMode(driverKind, "plan")}
          onSelect={onSelect}
          onClose={() => setOpen(false)}
          onOpenGoal={onOpenGoal}
          className={wide
            ? cn(
                "absolute z-40 w-full min-w-[340px] overflow-hidden rounded-2xl border border-hairline/40 bg-raised shadow-2xl",
                menuDirection === "up" ? "bottom-full mb-2" : "top-full mt-2",
                align === "right" ? "right-0" : "left-0",
              )
            // Beside the composer the menu is one of its popovers: it hangs
            // from the trigger in a wide composer and lines up with the pill
            // in a narrow one, so it never reaches past the composer.
            : cn(COMPOSER_POPOVER_PANEL, "w-[340px]")}
        />
      )}
    </div>
  );
}
