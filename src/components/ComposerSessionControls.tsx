import { useState } from "react";

import { approvalModeFor, type ApprovalMode, type WorkModeWire } from "../../shared/approval-mode";
import type { GoalRun } from "@/lib/composer-goal";
import { godModeEnabled } from "@/lib/feature-flags";
import { useStore } from "@/state/store";
import { ApprovalModeSelector } from "./ApprovalModeSelector";
import { ComposerFullAccessBadge } from "./ComposerFullAccessBadge";
import { ComposerGoalControl } from "./ComposerGoalControl";

interface SessionBot extends WorkModeWire {
  id: string;
  threadId: string;
  name: string;
  busy?: boolean;
  approvalMode?: ApprovalMode;
  autoApprove?: boolean;
}

/** Full access is on for this conversation: the server's effective level for
 * it (workspace GOD MODE or the bot's own level), never the workspace switch
 * read on its own. */
export function composerFullAccess(bot: WorkModeWire & { approvalMode?: ApprovalMode; autoApprove?: boolean }): boolean {
  return bot.workMode ? bot.workMode === "full" : approvalModeFor(bot) === "full";
}

/** The send a Goal control command makes: the one a typed message makes. */
export function goalCommandSend(bot: { id: string; threadId: string }, text: string, onError?: () => void) {
  return { type: "send" as const, botId: bot.id, text, sendId: crypto.randomUUID(), threadId: bot.threadId, onError };
}

/** A bot conversation's controls at the head of the composer row: the Goal
 * control, the approval level picker as an icon, and, only while full access
 * is on, the amber bolt that says so. The picker checks GOD MODE whenever full
 * access is on and says which of the two turned it on: the workspace switch
 * (`workModeWorkspaceOverride`) or this conversation's own level. */
export function ComposerSessionControls({ bot, goalRun, goals, sendGoal, engine, draftText, onDraftText, onSelectMode, trustedModesAvailable }: {
  bot: SessionBot;
  goalRun?: GoalRun;
  /** Off where a send is not an ordinary chat send (Watch-Along). */
  goals: boolean;
  /** Where a Goal command goes instead of the bot's own conversation: the
   * Channel or Team Room this box writes to. Its Goals have no timed runs. */
  sendGoal?: (text: string, sendId: string, onError: () => void) => void;
  /** The bot's engine, when its approval level can be changed from here. */
  engine?: { displayName: string; driverKind: string };
  draftText: string;
  onDraftText: (next: string) => void;
  onSelectMode: (mode: ApprovalMode) => void;
  trustedModesAvailable: boolean;
}) {
  const { state, dispatch } = useStore();
  const fullAccess = composerFullAccess(bot);
  const [goalOpenSignal, setGoalOpenSignal] = useState(0);
  return (
    <>
      {goals && (
        <ComposerGoalControl
          botName={bot.name}
          busy={Boolean(bot.busy)}
          run={goalRun}
          inRoom={Boolean(sendGoal)}
          timedAvailable={!sendGoal && godModeEnabled(state.config)}
          draftText={draftText}
          onDraftText={onDraftText}
          onSend={(text, onError) => sendGoal ? sendGoal(text, crypto.randomUUID(), onError ?? (() => {})) : dispatch(goalCommandSend(bot, text, onError))}
          openSignal={goalOpenSignal}
        />
      )}
      {engine && (
        <ApprovalModeSelector
          approvalMode={bot.approvalMode}
          autoApprove={bot.autoApprove}
          providerName={engine.displayName}
          driverKind={engine.driverKind}
          onSelect={onSelectMode}
          disabled={Boolean(bot.busy)}
          trustedModesAvailable={trustedModesAvailable}
          godMode={fullAccess && Boolean(bot.workModeWorkspaceOverride)}
          godModeAvailable={state.config?.godMode?.available !== false}
          workspaceOn={godModeEnabled(state.config)}
          quietFullAccess
          onOpenGoal={goals ? () => setGoalOpenSignal((count) => count + 1) : undefined}
        />
      )}
      {fullAccess && <ComposerFullAccessBadge botName={bot.name} workspaceOverride={Boolean(bot.workModeWorkspaceOverride)} />}
    </>
  );
}
