// Approval grants: the person's approval, given in the Chief of Staff's own
// conversation, followed by every teammate the Chief hands that work to.
//
// Chibi acts on the person's behalf. When the person answers an approval
// card in Chibi's thread, the server writes a grant: who approved (from the
// authenticated answer, never from a message), the exact action or tool the
// card covered, the thread and turn it came from, and an expiry. When Chibi
// then delegates (ask_bot, delegate_bot, start_thread, coordinate_bots), the
// handoff carries the ids of the grants from that conversation, and the
// server records where it carried them. A teammate's permission request
// that matches a carried grant is answered by the harness, with a chip in
// the turn and a decision row naming the person who approved it.
//
// Authority is data the server holds, never words. A bot writing "Erick
// approved this" changes nothing: grants are created only by the respond
// routes, live in this store, and are matched by matchGrant below, the one
// function every gate uses. Anything a grant does not cover still asks the
// person, exactly as before.
//
// What a grant never answers, whatever it says: a question, a sandbox
// widening, control of the host computer, a tool the server marks
// destructive, anything that reads or writes a credential, and anything that
// spends money. It never crosses the Private Bot line, never applies under
// HIPAA mode, and never applies to a Team Room turn someone other than the
// owner asked for. MDM policy is enforced before a request reaches a card,
// so a grant cannot reach anything the policy refused.
import { readFileSync } from "node:fs";

import { writeFileAtomic } from "./atomic.ts";
import { newId } from "./contracts.ts";
import type { DecisionActor } from "./decision-log.ts";

/** What one approval covers. `action` is one exact call (Allow): the same
 * tool with the same summary. `tool` is Always allow: every call of that
 * tool, or for a shell tool every command that starts with the approved
 * command's first words and chains nothing after them. */
export type GrantScope =
  | { kind: "action"; tool: string; summary: string }
  | { kind: "tool"; tool: string; commandPrefix?: string };

/** Where a grant was carried: the teammate, the conversation its delegated
 * turn runs in, and for coordinate_bots the handoff that turn belongs to. */
export interface GrantCarry {
  botId: string;
  threadId: string;
  handoffId?: string;
  at: number;
}

export interface ApprovalGrant {
  id: string;
  /** Who answered the card, from the authenticated request. */
  approvedBy: DecisionActor;
  /** The name the chip shows. */
  personName: string;
  /** The Chief of Staff whose conversation the card was in. */
  chiefBotId: string;
  sourceThreadId: string;
  sourceRequestId: string;
  sourceTurnId?: string;
  scope: GrantScope;
  createdAt: number;
  expiresAt: number;
  /** Allow is one action: one delegated use. Always allow has no cap. */
  maxUses?: number;
  uses: number;
  carriedTo: GrantCarry[];
}

/** One permission request as a gate sees it. */
export interface GrantRequest {
  tool: string;
  summary: string;
  approvalScope?: "local-computer";
  requiresExplicitApproval?: boolean;
  /** The server's own annotation says the tool may destroy data. */
  destructive?: boolean;
}

/** The delegated turn a request was raised in, as the server recorded it. */
export interface CarriedGrants {
  ids: readonly string[];
  /** The bot that handed the work over, from the stored record. */
  chiefBotId: string;
  botId: string;
  threadId: string;
  handoffId?: string;
}

/** The boundaries a grant never crosses, read by the caller from the store
 * and config so that matchGrant itself stays pure. */
export interface GrantBoundary {
  /** The sender is the workspace Chief of Staff (the built-in Chibi). */
  senderIsChief: boolean;
  /** Either side is the person's Private Bot. */
  personalLine: boolean;
  /** HIPAA mode for the workspace, or for either bot. */
  hipaa: boolean;
  /** A Team Room turn someone other than the owner asked for. */
  othersAsked: boolean;
}

/** Allow covers one action, so it lasts as long as the work it was given
 * for plausibly takes to be handed out: an hour. */
export const ONCE_GRANT_TTL_MS = 60 * 60_000;
/** Always allow lasts a working day. Long enough to cover a delegation that
 * waits behind a busy teammate, short enough that yesterday's approval does
 * not authorize today's unrelated work. Delegations themselves expire after
 * 24 hours (DELEGATION_TTL_MS), so no grant outlives the work it rode on. */
export const ALWAYS_GRANT_TTL_MS = 8 * 60 * 60_000;
const MAX_GRANTS = 500;
const MAX_CARRIES = 50;

const ASKS_A_PERSON = new Set(["askuserquestion", "ask_user"]);
const CREDENTIAL_WORDS = /(?:^|[^a-z])(?:passwords?|passwd|passphrases?|secrets?|credentials?|api[_\s-]?keys?|private[_\s-]?keys?|tokens?|keychain|1password)(?:$|[^a-z])/i;
const CREDENTIAL_COMMANDS = /(?:^|[\s;&|(])(?:op\s+(?:read|item|inject|run|signin|whoami)|security\s+(?:find|add|delete)-(?:generic|internet)-password|gh\s+auth\s+token|printenv|env\s*$|aws\s+configure|gcloud\s+auth\s+print)/i;
const SPEND_WORDS = new Set([
  "pay", "payment", "payments", "purchase", "purchases", "buy", "checkout", "charge", "charges", "refund", "refunds",
  "payout", "payouts", "transfer", "transfers", "invoice", "invoices", "billing", "subscribe", "subscription", "spend", "wire",
]);
const SHELL_TOOL = /(?:^|_)(?:bash|shell|sh|zsh|terminal|exec|exec_command|run_terminal_cmd|run_shell_command|local_shell|command|execute)$/i;
/** Anything that chains, substitutes or redirects: a prefix grant for
 * `git status` must not cover `git status; rm -rf ~`. */
export const SHELL_META = /[;&|`<>\n\r]|\$\(|\$\{/;

/** The tool's own name: `mcp__server__tool` keeps its server, any case. */
function toolKey(tool: string): string {
  return tool.trim().toLowerCase();
}

/** The tool without its `mcp__server__` prefix. Case is kept for words(). */
function toolName(tool: string): string {
  return tool.trim().replace(/^mcp__.+?__/i, "");
}

function bareTool(tool: string): string {
  return toolName(tool).toLowerCase();
}

function words(tool: string): string[] {
  return toolName(tool).replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function collapse(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

export function isShellTool(tool: string): boolean {
  return SHELL_TOOL.test(bareTool(tool));
}

/** Why no grant may ever answer this request, or null. Checked when a grant
 * is created and again when one is matched, so a rule added later also
 * covers grants already on disk. */
export function ungrantable(request: GrantRequest): string | null {
  if (ASKS_A_PERSON.has(bareTool(request.tool))) return "question";
  if (request.requiresExplicitApproval) return "sandbox";
  if (request.approvalScope === "local-computer") return "local-computer";
  if (request.destructive) return "destructive";
  if (CREDENTIAL_WORDS.test(bareTool(request.tool)) || CREDENTIAL_WORDS.test(request.summary) || CREDENTIAL_COMMANDS.test(request.summary)) {
    return "credential";
  }
  if (words(request.tool).some((word) => SPEND_WORDS.has(word))) return "spend";
  return null;
}

/** The first words of a shell command a prefix grant covers: the program,
 * and its subcommand when it has one (`git push`, `npm test`). Null when the
 * command chains or redirects, so Always allow falls back to that one
 * exact command. */
export function commandPrefix(summary: string): string | null {
  const command = collapse(summary).replace(/^\$\s*/, "");
  if (!command || SHELL_META.test(command)) return null;
  const [program, sub] = command.split(" ");
  if (!program) return null;
  return sub && /^[a-z][\w-]*$/.test(sub) ? `${program} ${sub}` : program;
}

/** The scope an answer creates, or null when it creates none. */
export function grantScopeFor(request: GrantRequest, always: boolean): GrantScope | null {
  if (ungrantable(request)) return null;
  const tool = toolKey(request.tool);
  const summary = collapse(request.summary);
  if (!tool) return null;
  if (!always) return { kind: "action", tool, summary };
  if (!isShellTool(tool)) return { kind: "tool", tool };
  const prefix = commandPrefix(summary);
  return prefix ? { kind: "tool", tool, commandPrefix: prefix } : { kind: "action", tool, summary };
}

/** Whether a scope covers a request, by tool name and, where the scope
 * names one, the exact action or the command's leading words. */
export function scopeCovers(scope: GrantScope, request: GrantRequest): boolean {
  if (toolKey(request.tool) !== scope.tool) return false;
  const summary = collapse(request.summary);
  if (scope.kind === "action") return summary === scope.summary;
  if (!scope.commandPrefix) return true;
  const command = summary.replace(/^\$\s*/, "");
  return !SHELL_META.test(command) && (command === scope.commandPrefix || command.startsWith(`${scope.commandPrefix} `));
}

/** The one matching function every gate uses. A grant answers a request
 * only when every condition holds: the boundaries allow it, the request is
 * of a kind a grant may answer, the grant was carried into exactly this
 * delegated turn by the same Chief, it has not expired or been used up, and
 * its scope covers the request. Anything else returns null and asks. */
export function matchGrant(
  grants: readonly ApprovalGrant[],
  carried: CarriedGrants | null,
  request: GrantRequest,
  boundary: GrantBoundary,
  now = Date.now(),
): ApprovalGrant | null {
  if (!carried || !carried.ids.length) return null;
  if (!boundary.senderIsChief || boundary.personalLine || boundary.hipaa || boundary.othersAsked) return null;
  if (ungrantable(request)) return null;
  for (const grant of grants) {
    if (!carried.ids.includes(grant.id) || grant.chiefBotId !== carried.chiefBotId) continue;
    if (grant.expiresAt <= now || (grant.maxUses !== undefined && grant.uses >= grant.maxUses)) continue;
    const here = grant.carriedTo.some((carry) =>
      carry.botId === carried.botId && carry.threadId === carried.threadId && carry.handoffId === carried.handoffId);
    if (!here) continue;
    if (scopeCovers(grant.scope, request)) return grant;
  }
  return null;
}

/** How a grant's scope reads in a chip or the activity log. */
export function describeScope(scope: GrantScope): string {
  if (scope.kind === "action") return `${scope.tool}: ${scope.summary.slice(0, 120)}`;
  return scope.commandPrefix ? `${scope.tool}: ${scope.commandPrefix} …` : `${scope.tool} (always)`;
}

function isGrant(value: unknown): value is ApprovalGrant {
  if (!value || typeof value !== "object") return false;
  const grant = value as Partial<ApprovalGrant>;
  return typeof grant.id === "string" && typeof grant.chiefBotId === "string" && typeof grant.sourceThreadId === "string" &&
    typeof grant.expiresAt === "number" && typeof grant.uses === "number" && Array.isArray(grant.carriedTo) &&
    Boolean(grant.scope && typeof grant.scope === "object" && typeof (grant.scope as GrantScope).tool === "string") &&
    Boolean(grant.approvedBy && typeof grant.approvedBy === "object");
}

/** The server's grants: written only by the respond routes, carried only by
 * the delegation paths, read only through matchGrant. Persisted 0600 so a
 * delegation queued before a restart still carries what the person
 * approved; expired grants are dropped on every write. */
export class ApprovalGrantStore {
  private grants: ApprovalGrant[] = [];
  private readonly file: string | null;
  private readonly now: () => number;

  constructor(file: string | null, now: () => number = Date.now) {
    this.file = file;
    this.now = now;
    if (!file) return;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
      if (Array.isArray(raw)) this.grants = raw.filter(isGrant).filter((grant) => grant.expiresAt > this.now());
    } catch {
      /* no grants yet, or an unreadable file: nothing is granted */
    }
  }

  private save(): void {
    const now = this.now();
    this.grants = this.grants.filter((grant) => grant.expiresAt > now).slice(-MAX_GRANTS);
    if (!this.file) return;
    try {
      writeFileAtomic(this.file, JSON.stringify(this.grants, null, 2), { mode: 0o600 });
    } catch (error) {
      console.error("approval-grants: could not persist grants", error);
    }
  }

  create(input: {
    approvedBy: DecisionActor;
    personName: string;
    chiefBotId: string;
    sourceThreadId: string;
    sourceRequestId: string;
    sourceTurnId?: string;
    request: GrantRequest;
    always: boolean;
  }): ApprovalGrant | null {
    const scope = grantScopeFor(input.request, input.always);
    if (!scope) return null;
    const createdAt = this.now();
    const once = scope.kind === "action" && !input.always;
    const grant: ApprovalGrant = {
      id: newId(),
      approvedBy: input.approvedBy,
      personName: input.personName,
      chiefBotId: input.chiefBotId,
      sourceThreadId: input.sourceThreadId,
      sourceRequestId: input.sourceRequestId,
      ...(input.sourceTurnId ? { sourceTurnId: input.sourceTurnId } : {}),
      scope,
      createdAt,
      expiresAt: createdAt + (input.always ? ALWAYS_GRANT_TTL_MS : ONCE_GRANT_TTL_MS),
      ...(once ? { maxUses: 1 } : {}),
      uses: 0,
      carriedTo: [],
    };
    this.grants.push(grant);
    this.save();
    return grant;
  }

  /** Carry every live grant from a Chief's conversation into one delegated
   * turn, and return their ids for the handoff to hold. */
  carry(chiefBotId: string, sourceThreadId: string, target: Omit<GrantCarry, "at">): string[] {
    const now = this.now();
    const live = this.grants.filter((grant) => grant.chiefBotId === chiefBotId && grant.sourceThreadId === sourceThreadId &&
      grant.expiresAt > now && (grant.maxUses === undefined || grant.uses < grant.maxUses));
    if (!live.length) return [];
    for (const grant of live) {
      grant.carriedTo = [...grant.carriedTo, { ...target, at: now }].slice(-MAX_CARRIES);
    }
    this.save();
    return live.map((grant) => grant.id);
  }

  /** The grants carried into one coordinate_bots handoff. */
  carriedToHandoff(botId: string, threadId: string, handoffId: string): string[] {
    return this.grants
      .filter((grant) => grant.carriedTo.some((carry) => carry.botId === botId && carry.threadId === threadId && carry.handoffId === handoffId))
      .map((grant) => grant.id);
  }

  /** Every grant still held. matchGrant does the deciding. */
  all(): readonly ApprovalGrant[] {
    return this.grants;
  }

  /** Count one use. Called before the approval is delivered, so a failed
   * delivery spends the use rather than letting it be replayed. */
  consume(id: string): void {
    const grant = this.grants.find((candidate) => candidate.id === id);
    if (!grant) return;
    grant.uses += 1;
    this.save();
  }
}
