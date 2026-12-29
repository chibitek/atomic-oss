// What the harness does with a provider's permission request.
//
// Nothing here judges an action by itself. Each approval level is a
// provider's own permission mode passed straight through (Claude `auto`,
// Grok `--permission-mode`, Codex `approvalsReviewer`, …), and a request that
// reaches this process is one the provider left for a person. The only
// verdicts the app synthesizes are Full access, because that level is the
// person's explicit, separately confirmed grant to answer every prompt, and a
// read-only tool of one of the person's own MCP servers, on the server's own
// annotation and behind that server's switch (mcp-tool-hints.ts). Workspace
// GOD MODE is Full for every bot at once; on an engine with no Full of its
// own it is the harness that answers each tool permission (`god-mode`).
// Questions never come through here: a bot's question always reaches a human.

import { supportsApprovalMode, type ApprovalMode } from "../shared/approval-mode.ts";
import type { ProviderAdapter, RequestOutcome } from "./contracts.ts";
import { isElicitationTool } from "./mcp-elicitation.ts";
import { godModeHardLimit, ownChatStop, type GodModeHardLimit } from "../shared/god-mode-run.ts";

/** A failed delivery is a runtime error, not another permission decision.
 * An expired ask must never become a fresh Allow/Deny card. */
export async function deliverFullAccessApproval(
  adapter: Pick<ProviderAdapter, "respondToRequest" | "interruptTurn"> | undefined,
  threadId: string,
  requestId: string,
  turnId?: string,
  isCurrent: () => boolean = () => false,
): Promise<RequestOutcome | "failed"> {
  if (!adapter) return "failed";
  try {
    return await adapter.respondToRequest(threadId, requestId, { behavior: "allow" });
  } catch {
    // Some adapters ignore the optional native turn id. Recheck the
    // server's owning generation before interrupting that thread.
    if (turnId && isCurrent()) await adapter.interruptTurn(threadId, turnId).catch(() => {});
    return "failed";
  }
}

/** Full access is the person's explicit grant to this receiving bot, including
 * delegated work. It never inherits the sender's mode or elevates another bot
 * — with the one exception below (delegationInheritsFullAccess), applied
 * where a Chief's delegated thread is created rather than here.
 * Custom is a provider-config choice rather than an app Full-access grant, so
 * peer-started Custom turns use Auto. Provider support and grant confirmation
 * are checked by the caller. */
export function approvalModeForOrigin(mode: ApprovalMode, origin: { peerInitiated: boolean }): ApprovalMode {
  if (mode === "custom" && origin.peerInitiated) return "auto";
  return mode;
}

/** Whether work a bot hands to a teammate runs with Full access. Only a Chief
 * of Staff passes access on, and only the Full access the person gave it for
 * the conversation it is delegating from: the Chief exists to get the team's
 * work done without the person answering every card, and a teammate stopping
 * that work to ask defeats the grant. The recipient's engine has to implement
 * Full, or the work keeps the recipient's own level. A bot never elevates
 * itself this way. */
export function delegationInheritsFullAccess(input: {
  senderIsChief: boolean;
  senderHasFullAccess: boolean;
  sameBot: boolean;
  recipientDriverKind: string | undefined;
}): boolean {
  return input.senderIsChief && input.senderHasFullAccess && !input.sameBot
    && supportsApprovalMode(input.recipientDriverKind, "full");
}

// Tools that ask a PERSON something. A question exists so that a human
// decides; any mode answering one on their behalf defeats the only reason
// it was asked. They normally arrive typed as questions and never reach a
// verdict at all — this is the backstop for the path where one arrives
// mis-typed as a permission (a malformed AskUserQuestion call falls back to
// the permission path in permission-proxy). Approving it there does not
// produce an answer: the CLI runs the tool with none and the model is told
// "The user did not answer the questions." — a question silently lost.
const ASKS_A_PERSON = new Set(["askuserquestion", "ask_user"]);

/** Why a permission request landed where it did — the decision log's "which
 * rule". `full-access` is a Full level's auto-approval and `god-mode` the
 * workspace GOD MODE's, on a bot whose own level is not Full; `native-approval` is a card
 * the provider's own reviewer (Auto, or Custom's config) left for the person;
 * `explicit-approval-block` is a sandbox widening only Full may answer;
 * `no-grant` is an Ask or Edits card, where asking is the whole point.
 * `delegated-grant` is an approval the person gave in the Chief of Staff's
 * conversation, carried into this delegated turn (approval-grants.ts). */
export type AutoVerdictSource =
  | "full-access"
  | "delegated-grant"
  | "god-mode"
  | "god-mode-limit"
  | "god-mode-run"
  | "read-only-tool"
  | "native-approval"
  | "explicit-approval-block"
  | "no-grant"
  /** The person's own Auto-review rule (Settings > Permissions) asked, or
   * allowed what the level left for them (server/permission-gate.ts). */
  | "permission-rule"
  /** Settings > Permissions > This computer decided a host-control ask. */
  | "this-computer";

export interface AutoVerdict {
  /** Chip text when the app answers for the person, null when a human
   * decides. The string becomes the chip in the transcript, so an
   * auto-approved action is never invisible. */
  approve: string | null;
  source: AutoVerdictSource;
  /** The GOD MODE hard limit that held this card (shared/god-mode-run.ts). */
  limit?: GodModeHardLimit;
}

export function autoVerdict(
  mode: ApprovalMode,
  tool: string,
  context?: {
    /** The provider is asking to widen its configured sandbox rather than
     * perform one ordinary action. Only explicit Full may synthesize this. */
    requiresExplicitApproval?: boolean;
    /** The ask is a tool of one of the person's configured MCP servers that
     * the server itself annotates read-only, on a server whose "Skip
     * approval for read-only tools" switch is on (readOnlyToolAllowed). */
    readOnlyMcpTool?: boolean;
    /** Workspace GOD MODE covers this bot and its own level is not Full.
     * The caller has already checked the switch, the shared-workspace
     * refusal and that no approval grant is still pending for the bot. */
    godMode?: boolean;
    /** GOD MODE covers this bot (whatever its own level): its hard limits
     * apply to every approval it would make. `summary` is the provider's
     * one-line description of the call, usually the command itself. */
    godModeLimits?: {
      summary?: string;
      workspace?: string;
      /** The person's own chat: only what cannot be undone, spends money or
       * weakens security asks. Otherwise (a timed run, a coworker's request)
       * the full list applies. */
      ownChat?: boolean;
      /** What the driver found in the whole input (null: nothing). It stands
       * in the person's own chat; elsewhere it can only add to the full list. */
      stop?: GodModeHardLimit | null;
    };
  },
): AutoVerdict {
  // A question is for a person, whatever channel it arrived on — and
  // whatever the mode: even Full has no answer to give, only an approval
  // that would run the tool with none.
  // An MCP server asked the person to confirm a change (elicitation): no
  // mode answers for them, Full included (server/mcp-elicitation.ts).
  if (isElicitationTool(tool) || ASKS_A_PERSON.has(tool.replace(/^mcp__[^_]+__/, "").toLowerCase())) {
    return { approve: null, source: "no-grant" };
  }
  // Full's promise is literal: even a sandbox widening is approved. Entering
  // Full is separately consent-gated by the bot PATCH endpoint, and the
  // request.opened caller invokes this for permissions only, never questions.
  // GOD MODE is the same promise as Full, made for the whole workspace, so
  // it answers on every engine, whether or not the engine implements Full.
  // Its hard limits are the exception (shared/god-mode-run.ts). The card
  // stays for the person, with the reason.
  if (context?.godModeLimits && (context.godMode || mode === "full")) {
    const { summary = "", workspace, ownChat, stop } = context.godModeLimits;
    const limit = ownChat
      ? (stop === undefined ? ownChatStop(tool, summary, workspace) : stop)
      : stop ?? godModeHardLimit(tool, summary, workspace);
    if (limit) return { approve: null, source: "god-mode-limit", limit };
  }
  if (context?.godMode) return { approve: `approved ${tool} (GOD MODE)`, source: "god-mode" };
  if (mode === "full") return { approve: `approved ${tool} (GOD MODE)`, source: "full-access" };
  if (context?.requiresExplicitApproval) return { approve: null, source: "explicit-approval-block" };
  // A read of the person's own server, which that server says changes
  // nothing. The person chose the server and can switch this off per server.
  if (context?.readOnlyMcpTool) return { approve: `approved ${tool} (read-only)`, source: "read-only-tool" };
  if (mode === "auto" || mode === "custom") return { approve: null, source: "native-approval" };
  return { approve: null, source: "no-grant" };
}

/** Every fixed note a held card can show, by catalog key.
 *
 * The card is the last thing between a bot and someone's filesystem, so the
 * one line explaining why it stopped should not be the one line still in
 * English. The client translates by key and falls back to this text, which
 * the server keeps sending: cards saved before the key existed still render,
 * and so do the free-text apply errors that have no key at all. */
export const HELD_NOTE = {
  "approval.held.native": "The provider requires your approval for this action.",
  "approval.held.sandbox":
    "This changes the provider sandbox, so only GOD MODE can approve it automatically.",
  "approval.held.undeliveredFull": "GOD MODE couldn't deliver this approval.",
  "approval.held.undelivered": "Auto couldn't answer this one.",
  "approval.held.godModeLimit": "GOD MODE never does this on its own: it is one of its hard limits.",
  "approval.held.rule": "One of your Auto-review rules asks you first for this.",
  "approval.held.thisComputer": "This computer is set to Ask every time, so this needs you.",
} as const;

export type HeldNoteKey = keyof typeof HELD_NOTE;

/** Which note, as a key. approvalHeldReason is this plus the English text, so
 * the branching that decides the note lives in exactly one place. */
export function approvalHeldNote(context: {
  source?: AutoVerdictSource;
  /** Questions are not permissions and are never held for a mode reason. */
  permission: boolean;
}): HeldNoteKey | undefined {
  if (!context.permission) return undefined;
  if (context.source === "explicit-approval-block") return "approval.held.sandbox";
  if (context.source === "god-mode-limit") return "approval.held.godModeLimit";
  if (context.source === "native-approval") return "approval.held.native";
  if (context.source === "permission-rule") return "approval.held.rule";
  if (context.source === "this-computer") return "approval.held.thisComputer";
  return undefined;
}

/** The note a card shows above its buttons, explaining why the bot stopped
 * rather than answering for itself. */
export function approvalHeldReason(context: {
  source?: AutoVerdictSource;
  permission: boolean;
}): string | undefined {
  const key = approvalHeldNote(context);
  return key && HELD_NOTE[key];
}

/** Said once per session when the engine's own Auto reviewer is not running
 * (server/index.ts request.opened): why this bot asks, and what stops it. */
export function nativeReviewInactiveNotice(provider: string, model?: string): string {
  return "Auto: " + provider + "'s automatic reviewer is not available" + (model ? " for " + model : "") +
    ", so this bot asks before each action. Choose a model it supports, or GOD MODE, to stop the prompts.";
}

