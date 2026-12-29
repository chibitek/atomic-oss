// The person's Auto-review rules and This computer setting, applied where a
// provider's permission request reaches the harness (server/index.ts,
// request.opened). Deterministic code, per the Code-first lock: a rule
// matches by the kind of action and the words it names, never by a model.
//
// Precedence, whatever the order rules are listed in:
//   1. a Block rule, then This computer "Never allow"  -> declined, no card
//   2. an Ask rule, then This computer "Ask every time" -> a card, even under
//      Full access, GOD MODE or a delegated grant
//   3. This computer "Always allow", then an Allow rule -> approved, with a
//      chip naming the rule, only when the bot's own level left a card
// Allow never answers what no grant may answer (approval-grants.ungrantable:
// questions, sandbox widening, destructive, credential or spending actions),
// never a GOD MODE hard limit, never a chained shell command, and never a
// Team Room turn someone other than the owner asked for. Controlling this
// computer is answered automatically only by This computer's own Always allow.
import { godModeHardLimit } from "../shared/god-mode-run.ts";
import { textMatches, type PermissionRule, type PermissionSettings, type RuleAction } from "../shared/permission-settings.ts";
import type { AutoVerdict } from "./auto-approve.ts";
import { isShellTool, SHELL_META, ungrantable, type GrantRequest } from "./approval-grants.ts";
import { appendDecision } from "./decision-log.ts";
import type { ProviderAdapter } from "./contracts.ts";

export interface GateRequest extends GrantRequest {
  /** The connected app (MCP server) the tool belongs to, when known. */
  mcpServer?: string;
}

export type GateSource = "permission-rule" | "this-computer";

export type GateOutcome =
  | { kind: "block" | "ask" | "allow"; source: GateSource; rule?: PermissionRule }
  | null;

const EDIT_TOOL = /(?:^|_)(?:edit|multiedit|write|notebookedit|apply_patch|patch|write_file|edit_file|create_file|delete_file|str_replace(?:_editor)?|replace|move_file|rename_file)$/i;
const READ_TOOL = /(?:^|_)(?:read|read_file|view|glob|grep|ls|list|list_dir|list_directory|search|find|file_search|codebase_search|search_files)$/i;
const WEB_TOOL = /(?:^|_)(?:webfetch|websearch|web_fetch|web_search|fetch|browse|browser|open_url|http_get)$/i;

function bare(tool: string): string {
  return tool.trim().replace(/^mcp__.+?__/i, "").toLowerCase();
}

/** The kinds of action one request is. A request can be several (an MCP
 * app's shell tool is both "app" and "shell"). */
export function actionKinds(request: GateRequest): Set<RuleAction> {
  const kinds = new Set<RuleAction>(["any"]);
  const name = bare(request.tool);
  if (request.approvalScope === "local-computer") kinds.add("computer");
  if (request.mcpServer || /^mcp__/i.test(request.tool.trim())) kinds.add("app");
  if (isShellTool(request.tool)) kinds.add("shell");
  if (EDIT_TOOL.test(name)) kinds.add("edit");
  if (READ_TOOL.test(name)) kinds.add("read");
  if (WEB_TOOL.test(name)) kinds.add("web");
  return kinds;
}

function appName(request: GateRequest): string {
  if (request.mcpServer) return request.mcpServer.toLowerCase();
  return /^mcp__(.+?)__/i.exec(request.tool.trim())?.[1]?.toLowerCase() ?? "";
}

export function ruleCovers(rule: PermissionRule, request: GateRequest, kinds = actionKinds(request)): boolean {
  if (!rule.enabled || !kinds.has(rule.action)) return false;
  if (rule.app && appName(request) !== rule.app.toLowerCase()) return false;
  return textMatches(rule.match, request.tool + " " + request.summary);
}

/** Why an Allow may not answer this request, or null when it may. */
function allowRefusal(request: GateRequest, kinds: Set<RuleAction>): string | null {
  const reason = ungrantable(request);
  if (reason) return reason;
  if (godModeHardLimit(request.tool, request.summary)) return "hard-limit";
  if (kinds.has("shell") && SHELL_META.test(request.summary.replace(/^\$\s*/, ""))) return "chained-command";
  return null;
}

export function evaluatePermissionGate(
  settings: PermissionSettings,
  request: GateRequest,
  options: { allowPermitted: boolean },
): GateOutcome {
  // A question is for a person; no rule answers or declines one.
  if (ungrantable(request) === "question") return null;
  const kinds = actionKinds(request);
  const matching = settings.rules.filter((rule) => ruleCovers(rule, request, kinds));
  const first = (decision: PermissionRule["decision"]) => matching.find((rule) => rule.decision === decision);
  const hostControl = kinds.has("computer");
  const block = first("block");
  if (block) return { kind: "block", source: "permission-rule", rule: block };
  if (hostControl && settings.localExecution === "never") return { kind: "block", source: "this-computer" };
  const ask = first("ask");
  if (ask) return { kind: "ask", source: "permission-rule", rule: ask };
  if (hostControl && settings.localExecution === "ask") return { kind: "ask", source: "this-computer" };
  if (!options.allowPermitted) return null;
  if (hostControl) {
    // Only the person's own This computer choice answers for host control.
    if (settings.localExecution !== "always" || request.requiresExplicitApproval) return null;
    if (godModeHardLimit(request.tool, request.summary)) return null;
    return { kind: "allow", source: "this-computer" };
  }
  const allow = first("allow");
  if (allow && !allowRefusal(request, kinds)) return { kind: "allow", source: "permission-rule", rule: allow };
  return null;
}

/** The verdict the rest of request.opened works with. An Ask holds the card
 * whatever the bot's level; an Allow answers only a card the level left for
 * the person, and never a GOD MODE hard limit or a sandbox widening. */
export function applyPermissionGate(own: AutoVerdict, gate: GateOutcome, tool: string): AutoVerdict {
  if (!gate || gate.kind === "block") return own;
  if (gate.kind === "ask") return { approve: null, source: gate.source };
  if (own.approve || own.source === "god-mode-limit" || own.source === "explicit-approval-block") return own;
  const why = gate.rule ? "your rule: " + JSON.stringify(gate.rule.description.slice(0, 80)) : "This computer: Always allow";
  return { approve: "approved " + tool + " (" + why + ")", source: gate.source };
}

/** What the transcript says a delivery failure lost. */
export function grantLabel(source: string): string {
  if (source === "read-only-tool") return "the read-only approval";
  if (source === "delegated-grant") return "the approval given to the Chief of Staff";
  if (source === "permission-rule") return "your Auto-review rule";
  if (source === "this-computer") return "This computer's Always allow";
  return "GOD MODE";
}

export function blockMessage(gate: NonNullable<GateOutcome>): string {
  return gate.rule
    ? "Declined by the person's Auto-review rule " + JSON.stringify(gate.rule.description) + ". Do not retry it; skip that step and say so."
    : "This computer is set to Never allow, so bots may not control it. Do not retry; skip that step and say so.";
}

/** Decline a blocked request without a card, and say so in the transcript
 * and the decision log. The provider's answer is awaited before the chip. */
export function declineForPermissionGate(input: {
  gate: NonNullable<GateOutcome>;
  adapter: Pick<ProviderAdapter, "respondToRequest"> | undefined;
  threadId: string;
  requestId: string;
  tool: string;
  summary: string;
  bot?: { id: string; name: string };
  dataDir: string;
  note: (text: string, ok: boolean) => void;
}): void {
  const { gate, adapter, threadId, requestId, tool, summary } = input;
  const label = gate.rule ? "Blocked by your rule " + JSON.stringify(gate.rule.description.slice(0, 80)) : "Blocked: This computer is set to Never allow";
  const deliver = adapter ? adapter.respondToRequest(threadId, requestId, { behavior: "deny", message: blockMessage(gate) }) : Promise.resolve("unavailable" as const);
  void deliver.then(
    (outcome) => input.note(label + ": " + (summary || tool).slice(0, 120), outcome !== "unavailable"),
    () => input.note("error: could not deliver " + label.toLowerCase() + " to the provider", false),
  );
  appendDecision(input.dataDir, {
    threadId, requestId, botId: input.bot?.id, botName: input.bot?.name, tool, summary,
    decision: "auto-denied", source: gate.source, rule: gate.rule?.description ?? "this-computer:never",
  });
}
