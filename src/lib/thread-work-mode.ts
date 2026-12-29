// The approval level in force in one conversation: its own level or its bot's,
// or GOD MODE when the workspace switch reaches it and nobody picked a level.
import { approvalModeFor, type ApprovalMode, type ApprovalPick, type WorkModeWire } from "../../shared/approval-mode";

interface Levels extends ApprovalPick {
  approvalMode?: ApprovalMode;
  autoApprove?: boolean;
}

export function threadWorkMode(bot: Levels & WorkModeWire, task: Levels) {
  const approvalMode = task.approvalMode ?? (task.autoApprove === undefined ? bot.approvalMode : undefined);
  const autoApprove = task.autoApprove ?? bot.autoApprove;
  const level = approvalModeFor({ approvalMode, autoApprove });
  // An older server says only whether the whole bot is covered.
  const covered = bot.workspaceBypass === undefined
    ? Boolean(bot.workModeWorkspaceOverride)
    : bot.workspaceBypass && level !== "plan" && !(task.approvalPicked ?? bot.approvalPicked);
  return { approvalMode, autoApprove, workMode: covered ? "full" as const : level, workModeWorkspaceOverride: covered };
}
