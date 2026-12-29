// What the approval level picker lists, and which row is the one in force.
//
// GOD MODE is the level that does not ask. It is always the first row, so a
// person never has to wonder where it went: checked while it is in force,
// selectable where this client may grant it, and otherwise shown with the one
// reason it cannot be chosen here and where it can be turned on.
//
// Who may grant it is not decided here. The server refuses a Full grant that
// does not arrive over the packaged desktop app's private channel
// (server/index.ts, "approval-trusted-mode-set"), and an engine without a Full
// of its own cannot be given one as a bot level (shared/approval-mode.ts). This
// file only says so in words.
import { supportsApprovalMode, type ApprovalMode } from "../../shared/approval-mode";
import { t } from "@/lib/i18n";
import {
  approvalModeOptions, approvalModeOptionsFor, approvalModeSelectionRequiresLocalDesktop, type ApprovalModeOption,
} from "./approval-mode-options";

/** Why GOD MODE is in force: the workspace switch, or this bot's own level. */
export type GodModeSource = "workspace" | "own";

export interface ApprovalMenuRow extends ApprovalModeOption {
  /** The level in force right now. At most one row. */
  checked: boolean;
  /** The saved level that applies again once workspace GOD MODE is off. */
  fallback: boolean;
  /** Choosing this row changes the level. */
  selectable: boolean;
  /** Why GOD MODE cannot be chosen here, and where it can be turned on. */
  reason?: string;
  /** Tooltip for a row that is locked on this client. */
  hint?: string;
}

export interface ApprovalMenuModel {
  rows: ApprovalMenuRow[];
  godMode: GodModeSource | null;
  /** One sentence on why GOD MODE is on and where to turn it off. */
  note?: string;
  /** Custom is hidden on this client; the line that says where it lives. */
  footer?: string;
}

export interface ApprovalMenuInput {
  driverKind: string;
  providerName: string;
  /** The saved level of this bot or conversation. */
  mode: ApprovalMode;
  /** Workspace GOD MODE covers this bot or conversation. */
  workspaceGodMode: boolean;
  /** The workspace switch is on, even where a person picked another level. */
  workspaceOn?: boolean;
  /** This client may grant GOD MODE and Custom: the packaged desktop app on
   * the computer running the workspace. */
  trustedModesAvailable: boolean;
  /** False on a shared workspace, which refuses GOD MODE altogether. */
  godModeAvailable?: boolean;
}

/** Where the workspace GOD MODE switch is, in the reader's words. */
function settingsPlace(): string {
  return `${t("settings.section.general")} > ${t("settings.tab.basics")}`;
}

export function approvalMenuModel(input: ApprovalMenuInput): ApprovalMenuModel {
  const { driverKind, providerName, mode, workspaceGodMode, trustedModesAvailable, godModeAvailable = true, workspaceOn = false } = input;
  const godMode: GodModeSource | null = workspaceGodMode ? "workspace" : mode === "full" ? "own" : null;
  const locked = approvalModeSelectionRequiresLocalDesktop(mode, trustedModesAvailable);
  const engineHasFull = supportsApprovalMode(driverKind, "full");
  // The workspace switch is GOD MODE on every engine, so the row carries that
  // name. As a bot's own level it carries the engine's name for it.
  const full = (godMode === "workspace" ? undefined : approvalModeOptionsFor(driverKind).find((option) => option.mode === "full"))
    ?? approvalModeOptions().find((option) => option.mode === "full")!;
  const fullReason = godMode
    ? undefined
    : !godModeAvailable
      ? t("settings.godMode.unavailable")
      : !engineHasFull && !workspaceOn
        ? t("approvalMode.godMode.engineUnsupported", { provider: providerName, place: settingsPlace() })
        : !trustedModesAvailable
          ? t("approvalMode.godMode.needsDesktop")
          : undefined;
  const rows: ApprovalMenuRow[] = [
    {
      ...full,
      checked: godMode !== null,
      fallback: false,
      selectable: godMode === null && fullReason === undefined && !locked,
      reason: fullReason,
    },
    ...approvalModeOptionsFor(driverKind, trustedModesAvailable)
      .filter((option) => option.mode !== "full")
      .map((option) => ({
        ...option,
        checked: godMode === null && option.mode === mode,
        fallback: godMode === "workspace" && option.mode === mode,
        selectable: !locked,
        hint: locked ? t("approvalMode.customLocalOnly") : undefined,
      })),
  ];
  return {
    rows,
    godMode,
    note: godMode === "workspace"
      ? t("approvalMode.godMode.workspaceNote", { place: settingsPlace() })
      : godMode === "own" ? t("approvalMode.godMode.ownNote", { level: full.label }) : undefined,
    footer: trustedModesAvailable
      ? undefined
      : locked ? t("approvalMode.customLocalOnlyDot") : driverKind === "codex" ? t("approvalMode.trustedLocalOnly") : undefined,
  };
}
