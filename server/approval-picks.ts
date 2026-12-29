// Levels a person picked, and the bypass default they win over.
// Workspace GOD MODE covers every bot and thread except where someone picked
// a level (`approvalPicked`); picking GOD MODE there clears the pick.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { ApprovalMode, ApprovalPick } from "../shared/approval-mode.ts";

interface PickedRecord extends ApprovalPick {
  approvalMode?: ApprovalMode;
}

/** What a workspace that never chose starts with, or undefined to leave it.
 * Only the desktop app: elsewhere GOD MODE could be turned off but never on.
 * Someone who made Manual the level for new bots (setup, or the bot defaults)
 * did choose. */
export function initialGodMode(
  cfg: { godMode?: boolean; newBotDefaults?: { profile: { approvalMode?: ApprovalMode } } | null },
  desktop: boolean,
): boolean | undefined {
  if (!desktop || cfg.godMode !== undefined) return undefined;
  return cfg.newBotDefaults?.profile.approvalMode !== "ask";
}

/** The new-bot editor used to save Auto whether or
 * not anyone picked it, so that Auto is dropped from the saved defaults. On
 * this computer Auto was always confirmed, so it stays. Undefined when there
 * is nothing to drop. */
export function withoutStockAuto<T extends { profile: { approvalMode?: ApprovalMode; computer?: string | null } }>(defaults: T | null | undefined): T | undefined {
  if (defaults?.profile.approvalMode !== "auto" || defaults.profile.computer === "local") return undefined;
  const { approvalMode: _stock, ...profile } = defaults.profile;
  return { ...defaults, profile };
}

/** Drops it once per workspace, whatever GOD MODE is set to: a later Auto in
 * the saved defaults is somebody's choice. */
export function dropStockAutoOnce<T extends Parameters<typeof withoutStockAuto>[0]>(marker: string, defaults: T, save: (next: NonNullable<T>) => void): void {
  if (existsSync(marker)) return;
  const next = withoutStockAuto(defaults);
  if (next) save(next as NonNullable<T>);
  mkdirSync(dirname(marker), { recursive: true, mode: 0o700 });
  writeFileSync(marker, "done\n", { mode: 0o600 });
}

/** Did a person pick this level? A phone's choice from before picks were
 * saved counts, unless it was GOD MODE. */
export const levelPicked = (record: ApprovalPick, phone: ApprovalMode | undefined): boolean =>
  record.approvalPicked ?? (phone !== undefined && phone !== "full");

/** What a bot held to a picked level passes to a thread it opens for itself:
 * the same level, so opening a thread is no way around it. Undefined when
 * nobody picked one. A bot it creates starts on Manual instead. */
export function openerPick(opener: PickedRecord, phone: ApprovalMode | undefined) {
  if (!levelPicked(opener, phone)) return undefined;
  const own = opener.approvalMode;
  const approvalMode: ApprovalMode = own === "auto" || own === "edits" ? own : "ask";
  return { approvalMode, approvalPicked: true, autoApprove: approvalMode === "auto", alwaysAllow: [] as string[] };
}

/** Once, when GOD MODE becomes the default: a level Atomic does not give a
 * bot by itself was put there by a person, who keeps it. That is Accept edits
 * and Custom anywhere, and Manual saved on a bot (a thread's Manual is often
 * only a copy of the bot's at the time). A bot on this computer started on
 * Manual by itself, so that one says nothing. */
export function keepPickedApprovalModes(bots: Iterable<PickedRecord & { computer?: string; tasks?: PickedRecord[] }>): void {
  for (const bot of bots) {
    if (bot.approvalMode === "ask" && bot.computer !== "local") bot.approvalPicked ??= true;
    for (const record of [bot, ...(bot.tasks ?? [])]) {
      if (record.approvalPicked === undefined && (record.approvalMode === "edits" || record.approvalMode === "custom")) record.approvalPicked = true;
    }
  }
}
