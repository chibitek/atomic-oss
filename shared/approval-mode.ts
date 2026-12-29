/** The approval levels exposed by the app. Each one is a provider's own
 * permission mode, passed through: OpenMausBot never decides a permission
 * itself (Full access aside, which answers residual prompts because that is
 * what the person granted). The order is the order the selector shows. */
export const APPROVAL_MODES = ["ask", "edits", "auto", "full", "custom", "plan"] as const;

export type ApprovalMode = (typeof APPROVAL_MODES)[number];
export interface ApprovalPick {
  /** A person picked this level, so workspace GOD MODE leaves it alone. On a
   * thread, false means they picked GOD MODE there whatever the bot's own
   * pick, and missing means it follows the bot. */
  approvalPicked?: boolean;
}

export interface WorkModeWire extends ApprovalPick {
  workMode?: ApprovalMode;
  workModeWorkspaceOverride?: boolean;
  /** Workspace GOD MODE reaches this bot, so each of its conversations runs in
   * it unless a person picked a level there (approvalPicked). */
  workspaceBypass?: boolean;
}

/** Only providers with an implemented permission mapping may expose a level.
 * `edits` (auto-accept edits) exists where the engine has such a mode:
 * Claude and Grok `acceptEdits`, Antigravity `auto_edit`, Qwen `auto-edit`,
 * Gemini `auto_edit`, Mistral Vibe `accept-edits`. Codex's Ask already runs `workspace-write`, so an edits
 * level would change nothing there. */
export function supportsApprovalMode(driverKind: string | undefined, mode: ApprovalMode): boolean {
  if (mode === "plan") return ["atomicEngine", "codex", "claudeAgent", "grok", "openai-compat", "minimax", "mistral", "ollamaCloud"].includes(driverKind ?? "");
  if (mode === "custom") return driverKind === "codex";
  if (mode === "edits") return ["claudeAgent", "grokAgent", "antigravityAgent", "qwenAgent", "geminiAgent", "vibeAgent"].includes(driverKind ?? "");
  if (mode !== "full") return true;
  // The chat-completions family has no provider-side reviewer, so Full is
  // implemented in the harness: createOpenAIChatRuntime answers its own tool
  // gate instead of opening a card. Without this a bot on one of these
  // engines could never stop asking — not by its own level, and not through
  // a Chief's delegated Full access either.
  //
  // No engine runs its own never-ask mode under Full: it asks, and Atomic
  // answers at once except for GOD MODE's own stops (shared/god-mode-run.ts
  // ownChatStop). Engines missing here (pi,
  // custom ACP engines such as Atomic Engine) have no auto-approve switch;
  // GOD MODE still covers them: the harness answers their tool permission
  // requests (server/index.ts godModeCovers).
  return ["codex", "claudeAgent", "antigravityAgent", "cursorAgent", "grokAgent", "opencodeGo", "qwenAgent", "geminiAgent",
    "kimiAgent", "droidAgent", "hermesAgent", "museCode", "vibeAgent",
    "openai-compat", "grok", "minimax", "mistral", "ollamaCloud"].includes(driverKind ?? "");
}

/** A Full/Custom grant belongs to one provider's tool semantics. Other
 * modes carry across only when the destination actually implements them.
 * Adapted from tahodev's provider-switch guard in PR #1120.
 *
 * `workspaceGrant`: the Full comes from workspace GOD MODE, which the person
 * turned on for every bot and every engine (the harness answers permission
 * requests itself), not from a grant made on one provider. It carries
 * anywhere, so a turn may start on or fail over to any engine. Without this
 * a thread under GOD MODE was held to the kind of engine it last ran on:
 * Chibi's turn tried only two dead OpenCode Go accounts while its own Claude
 * account was ready (Erick, 2026-11-14). */
export function modelSwitchNeedsAsk(
  mode: ApprovalMode,
  fromDriver: string | undefined,
  toDriver: string | undefined,
  workspaceGrant = false,
): boolean {
  if (workspaceGrant) return false;
  return !supportsApprovalMode(toDriver, mode) ||
    ((mode === "full" || mode === "custom") && fromDriver !== toDriver);
}

export function hasNativeAutoReview(driverKind: string | undefined): boolean {
  // Qwen Code's `--approval-mode auto` is an LLM classifier that approves
  // safe actions and blocks risky ones — a reviewer, not a rubber stamp.
  // Muse Code's Auto is its own on-request mode with its approval judge.
  // Mistral Vibe's `smart-approve` classifies each tool call and asks only
  // for the risky ones.
  return ["codex", "claudeAgent", "cursorAgent", "grokAgent", "qwenAgent", "museCode", "vibeAgent"].includes(driverKind ?? "");
}

export function isApprovalMode(value: unknown): value is ApprovalMode {
  return typeof value === "string" && (APPROVAL_MODES as readonly string[]).includes(value);
}

/** Resolve the durable mode without turning the legacy Auto bit into Full
 * access. Records written before approvalMode existed keep their exact old
 * behavior: autoApprove=true is safe Auto; everything else asks. Unknown
 * persisted values also fail closed to that legacy behavior. */
export function approvalModeFor(bot: {
  approvalMode?: unknown;
  autoApprove?: unknown;
  /** Server-only two-phase grant marker. Until Electron confirms it, the
   * stored elevated selection is deliberately executable only as Ask. */
  approvalGrant?: unknown;
  threadId?: string;
}): ApprovalMode {
  const grant = bot.approvalGrant;
  const otherThread = grant && typeof grant === "object" && "threadOnly" in grant && grant.threadOnly === true &&
    "threadId" in grant && typeof grant.threadId === "string" && typeof bot.threadId === "string" && grant.threadId !== bot.threadId;
  if (grant && !otherThread) return "ask";
  if (isApprovalMode(bot.approvalMode)) return bot.approvalMode;
  return bot.autoApprove === true ? "auto" : "ask";
}

/** A private late-grant recovery may revoke an elevated mode even after a
 * turn began. It can only move to the fail-closed Ask mode; ordinary changes
 * remain blocked while the bot is working. */
export function isEmergencyApprovalDowngrade(
  current: ApprovalMode,
  next: ApprovalMode,
): boolean {
  return next === "ask" && (current === "full" || current === "custom");
}
