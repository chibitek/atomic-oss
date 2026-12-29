// Settings > Permissions (docs/chibitek/permissions.md): the person's own
// Auto-review rules and how bots may use This computer. Plain data shared by
// the server's permission gate (server/permission-gate.ts), its store and
// routes, and the Settings tab. Everything here is deterministic code, per
// the Code-first lock: a rule's plain-English sentence is the person's label,
// and the fields beside it (what kind of action, which words) are what match.

export const RULE_DECISIONS = ["allow", "ask", "block"] as const;
export type RuleDecision = (typeof RULE_DECISIONS)[number];

/** The kinds of action a rule can be about. "computer" is controlling the
 * person's real desktop (approvalScope "local-computer"); "app" is a tool of
 * a connected app (an MCP server). */
export const RULE_ACTIONS = ["any", "shell", "edit", "read", "web", "app", "computer"] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];

/** "Open files and run tasks here". approval-level keeps what each bot's
 * own approval level does today, so upgrading changes nothing until the
 * person picks one of the other three. */
export const LOCAL_EXECUTION_MODES = ["approval-level", "always", "ask", "never"] as const;
export type LocalExecutionMode = (typeof LOCAL_EXECUTION_MODES)[number];

export interface PermissionRule {
  id: string;
  decision: RuleDecision;
  /** The person's own sentence, shown in Settings and on the chip. */
  description: string;
  action: RuleAction;
  /** Words the action must contain (tool name or command/summary), case
   * insensitive, where * stands for anything. Empty matches every action
   * of the kind. */
  match: string;
  /** For action "app": the connected app (MCP server) name. Empty means any. */
  app: string;
  enabled: boolean;
}

export interface PermissionSettings {
  version: 1;
  rules: PermissionRule[];
  localExecution: LocalExecutionMode;
}

export const MAX_RULES = 100;
export const MAX_DESCRIPTION = 300;
export const MAX_MATCH = 200;
const RULE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const DEFAULT_PERMISSION_SETTINGS: PermissionSettings = Object.freeze({
  version: 1,
  rules: [],
  localExecution: "approval-level",
}) as PermissionSettings;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function oneLine(value: string): string {
  const printable = Array.from(value, (char) => {
    const code = char.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029 ? " " : char;
  }).join("");
  return printable.replace(/\s+/g, " ").trim();
}

/** Validates and normalizes a settings document. Returns the reason as a
 * string when it is not one. Unknown keys are refused so a typo can never
 * silently drop a rule. */
export function parsePermissionSettings(raw: unknown): PermissionSettings | string {
  if (!isRecord(raw)) return "send a permissions object";
  for (const key of Object.keys(raw)) if (!["version", "rules", "localExecution"].includes(key)) return "unknown field: " + key;
  if (raw.version !== undefined && raw.version !== 1) return "unsupported permissions version";
  const localExecution = raw.localExecution ?? "approval-level";
  if (!LOCAL_EXECUTION_MODES.includes(localExecution as LocalExecutionMode)) return "choose a valid option for This computer";
  if (!Array.isArray(raw.rules ?? [])) return "rules must be a list";
  const list = (raw.rules ?? []) as unknown[];
  if (list.length > MAX_RULES) return "at most " + MAX_RULES + " rules";
  const rules: PermissionRule[] = [];
  const ids = new Set<string>();
  for (const [index, item] of list.entries()) {
    const where = "rule " + (index + 1) + ": ";
    if (!isRecord(item)) return where + "not an object";
    for (const key of Object.keys(item)) if (!["id", "decision", "description", "action", "match", "app", "enabled"].includes(key)) return where + "unknown field " + key;
    if (typeof item.id !== "string" || !RULE_ID.test(item.id) || ids.has(item.id)) return where + "needs a unique id";
    ids.add(item.id);
    if (!RULE_DECISIONS.includes(item.decision as RuleDecision)) return where + "choose Allow, Ask or Block";
    if (!RULE_ACTIONS.includes((item.action ?? "any") as RuleAction)) return where + "choose what it applies to";
    if (typeof item.description !== "string") return where + "describe the rule";
    const description = oneLine(item.description);
    if (!description) return where + "describe the rule";
    if (description.length > MAX_DESCRIPTION) return where + "keep the description under " + MAX_DESCRIPTION + " characters";
    const match = oneLine(typeof item.match === "string" ? item.match : "");
    if (match.length > MAX_MATCH) return where + "keep the matching words under " + MAX_MATCH + " characters";
    const app = oneLine(typeof item.app === "string" ? item.app : "").slice(0, 120);
    if (item.enabled !== undefined && typeof item.enabled !== "boolean") return where + "enabled must be true or false";
    rules.push({
      id: item.id,
      decision: item.decision as RuleDecision,
      description,
      action: (item.action ?? "any") as RuleAction,
      match,
      app,
      enabled: item.enabled !== false,
    });
  }
  return { version: 1, rules, localExecution: localExecution as LocalExecutionMode };
}

/** How strict This computer is: higher asks the person more. approval-level
 * sits above always because it never synthesizes an approval of its own. */
const LOCAL_STRICTNESS: Record<LocalExecutionMode, number> = { always: 0, "approval-level": 1, ask: 2, never: 3 };

function sameRule(a: PermissionRule, b: PermissionRule): boolean {
  return a.id === b.id && a.decision === b.decision && a.description === b.description &&
    a.action === b.action && a.match === b.match && a.app === b.app;
}

/** Whether going from current to next lets any action run with less asking.
 * Such a change is a grant, like Full access or GOD MODE: it must come over
 * the desktop app's private bridge with a native confirmation, never the
 * loopback HTTP API a bot's own shell can reach. Tightening (adding Ask or
 * Block, removing or turning off an Allow, a stricter This computer) is
 * open to any Administrator client. Reordering never loosens: Block always
 * beats Ask, and Ask beats Allow, whatever the order. */
export function loosensPermissions(current: PermissionSettings, next: PermissionSettings): boolean {
  if (LOCAL_STRICTNESS[next.localExecution] < LOCAL_STRICTNESS[current.localExecution]) return true;
  const before = new Map(current.rules.map((rule) => [rule.id, rule]));
  const after = new Map(next.rules.map((rule) => [rule.id, rule]));
  for (const rule of next.rules) {
    if (rule.decision !== "allow" || !rule.enabled) continue;
    const old = before.get(rule.id);
    if (!old || !old.enabled || !sameRule(old, rule)) return true;
  }
  for (const rule of current.rules) {
    if (rule.decision === "allow" || !rule.enabled) continue;
    const kept = after.get(rule.id);
    if (!kept || !kept.enabled || !sameRule(kept, rule)) return true;
  }
  return false;
}

/** Case-insensitive "contains", where * in the pattern stands for anything.
 * An empty pattern matches everything. */
export function textMatches(pattern: string, text: string): boolean {
  const words = pattern.trim().toLowerCase();
  if (!words) return true;
  const haystack = text.toLowerCase();
  const parts = words.split("*").map((part) => part.trim()).filter(Boolean);
  let from = 0;
  for (const part of parts) {
    const at = haystack.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return true;
}

const DECISION_WORDS: Array<[RuleDecision, RegExp]> = [
  ["block", /^(?:block|never|don'?t|do not|stop|deny|refuse|forbid|no\b)/i],
  ["ask", /^(?:ask|always ask|check with me|confirm|prompt|require approval)/i],
  ["allow", /^(?:allow|always allow|let|auto[- ]?approve|approve|ok to|okay to|it'?s fine to|you can|bots can)/i],
];

const ACTION_WORDS: Array<[RuleAction, RegExp]> = [
  ["computer", /\b(?:my (?:computer|mac|screen|desktop)|this computer|click|mouse|keyboard|screen|cua)\b/i],
  ["shell", /\b(?:shell|terminal|commands?|run(?:ning)?|bash|zsh|scripts?|git|npm|pnpm|sudo|rm)\b/i],
  ["edit", /\b(?:edit(?:s|ing)?|writ(?:e|es|ing)|chang(?:e|es|ing)|modif(?:y|ies)|delet(?:e|es|ing)) (?:files?|code)\b|\bfile (?:edits?|changes?)\b/i],
  ["read", /\b(?:read(?:s|ing)?|open(?:s|ing)?|view(?:s|ing)?|search(?:es|ing)?) (?:files?|code|folders?)\b/i],
  ["web", /\b(?:web|internet|browse|browsing|websites?|fetch|urls?|online)\b/i],
  ["app", /\b(?:apps?|connectors?|mcp|integrations?|slack|notion|gmail|github|stripe|vercel|supabase)\b/i],
];

const KNOWN_APPS = ["slack", "notion", "gmail", "github", "stripe", "vercel", "supabase"];

/** Prefills a rule from the person's sentence ("Never run git push",
 * "Always ask before editing files", "Allow reading files"). Deterministic
 * keyword matching, not a model: the person sees and can change every field
 * it picks before saving. Quoted or backticked words become the match. */
export function suggestRuleFromText(text: string): Pick<PermissionRule, "decision" | "action" | "match" | "app"> {
  const sentence = oneLine(text);
  const decision = DECISION_WORDS.find(([, pattern]) => pattern.test(sentence))?.[0] ?? "ask";
  const action = ACTION_WORDS.find(([, pattern]) => pattern.test(sentence))?.[0] ?? "any";
  const quoted = /[\u0060"\u201c\u2018']([^\u0060"\u201d\u2019']{1,200})[\u0060"\u201d\u2019']/.exec(sentence)?.[1]?.trim();
  let match = quoted ?? "";
  if (!match && action === "shell") {
    const command = /\b(?:run(?:ning)?|commands? like|execute)\s+(.+)$/i.exec(sentence)?.[1];
    if (command && !/^(?:commands?|scripts?|shell|terminal|any)\b/i.test(command)) match = command.replace(/[.!]+$/, "").trim();
  }
  const app = action === "app" ? KNOWN_APPS.find((name) => new RegExp("\\b" + name + "\\b", "i").test(sentence)) ?? "" : "";
  return { decision, action, match: match.slice(0, MAX_MATCH), app };
}
