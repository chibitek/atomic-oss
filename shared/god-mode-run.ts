// A GOD MODE run: GOD MODE and Goal combined, for a fixed time.
//
// Erick, 2026-11-22: "2 hours, non stop, approve ALL permissions, bypass
// permissions, do not ask for anything if there is a way to do it". A run
// keeps working on one goal until the goal is done or the time is up. Every
// place a turn would otherwise stop to ask the person becomes the next
// attempt instead (godModeRunStop). The few things no run may do on its own
// (godModeHardLimit) are refused to the bot, which keeps working another way;
// they are never turned into a question either.
//
// Pure: a run is a goal with a deadline (server/personal-goals.ts keeps it,
// server/god-mode-goal.ts applies this policy), and the client shows the
// countdown from the same record.

export const GOD_MODE_RUN_DEFAULT_MS = 2 * 60 * 60_000;
export const GOD_MODE_RUN_MAX_MS = 8 * 60 * 60_000;
export const GOD_MODE_RUN_MIN_MS = 5 * 60_000;

export interface GodModeRunAuditEntry {
  at: number;
  /** What would have stopped the run. */
  stop: GodModeStopKind;
  /** What the run did instead. */
  action: GodModeStopDecision["action"];
  detail: string;
}

/** The GOD MODE part of a goal (server/personal-goals.ts): a goal with this
 * is a GOD MODE run, bounded by time instead of turns. */
export interface GodModeRunState {
  startedAt: number;
  endsAt: number;
  /** Attempts started after a failed or unfinished one. */
  attempts: number;
  /** Failed attempts in a row, for the pause between them. */
  failures: number;
  /** Everything the run approved or decided for the person, oldest first. */
  log: GodModeRunAuditEntry[];
}

/** Every place a turn can stop or ask the person. */
export const GOD_MODE_STOP_KINDS = [
  "tool-permission", "paid-key", "provider-restriction", "owner-restriction", "approval-switch",
  "question", "turn-failed", "check-in", "turn-ended", "computer-unavailable",
] as const;
export type GodModeStopKind = (typeof GOD_MODE_STOP_KINDS)[number];

export const GOD_MODE_ACTIONS = ["approved", "continued", "switched", "answered", "blocked"] as const;

export type GodModeStopDecision =
  | { action: Exclude<(typeof GOD_MODE_ACTIONS)[number], "blocked">; note: string }
  | { action: "blocked"; note: string; limit: GodModeHardLimit };

export type GodModeHardLimit = "money" | "delete-user-data" | "production-deploy" | "force-push" | "local-postgres" | "security";

export const HARD_LIMIT_TEXT: Record<GodModeHardLimit, string> = {
  money: "GOD MODE never moves money or buys anything.",
  "delete-user-data": "GOD MODE never deletes data outside the task.",
  "production-deploy": "GOD MODE never deploys to production.",
  "force-push": "GOD MODE never force pushes.",
  "local-postgres": "RULE #1: no local Postgres. Use the cloud Supabase database.",
  security: "GOD MODE never turns off a protection, gives Administrator access or makes something public.",
};

const MONEY_TOOL = /_(?:purchase|checkout|buy|pay(?:ment)?s?|transfer|send_money|payout|refund|charge|receive_payment|create_invoice|(?:place|create|submit|confirm)_order|trade|swap|withdraw|deposit)_/;
const MONEY_COMMAND = /\b(?:stripe\s+(?:charges|payouts|transfers|refunds|payment_intents)\s+create|gh\s+sponsor|npm\s+fund\b.*--pay)\b/i;
const FORCE_PUSH = /\bgit\b[^\n;&|]*\bpush\b[^\n;&|]*(?:\s--force(?:-with-lease)?\b|\s-[a-zA-Z]*f\b|\s\+[^\s]+)/;
const PRODUCTION_DEPLOY = new RegExp([
  String.raw`\bvercel\b[^\n;&|]*(?:--prod\b|\bpromote\b)`,
  String.raw`\brailway\s+(?:up|redeploy)\b`,
  String.raw`\bfly(?:ctl)?\s+deploy\b`,
  String.raw`\bnetlify\s+deploy\b[^\n;&|]*--prod\b`,
  String.raw`\bsupabase\s+(?:db\s+push|functions\s+deploy)\b`,
  String.raw`\bheroku\b[^\n;&|]*\brelease\b`,
  String.raw`\bgit\s+push\b[^\n;&|]*\bproduction\b`,
  String.raw`\bpnpm\s+release(?::[a-z]+)?\b`,
  String.raw`\bkubectl\b[^\n;&|]*\b(?:apply|rollout)\b[^\n;&|]*\bprod`,
].join("|"), "i");
const PRODUCTION_DEPLOY_TOOL = /(?:^|__)(?:deploy|redeploy|accept-deploy|create-deployment|promote)(?:[-_]|$)/i;
const LOCAL_POSTGRES = new RegExp([
  String.raw`postgres(?:ql)?://[^\s'"]*@(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)\b`,
  String.raw`\bDATABASE_URL\s*=\s*['"]?[^\s'"]*(?:localhost|127\.0\.0\.1)`,
  String.raw`\b(?:psql|pg_dump|pg_restore|createdb|dropdb)\b[^\n;&|]*(?:-h\s*|--host[= ])(?:localhost|127\.0\.0\.1)`,
  String.raw`\b(?:initdb|pg_ctl(?:cluster)?|postgres\s+-D)\b`,
  String.raw`\bbrew\s+services\s+(?:start|run|restart)\s+postgres`,
  String.raw`\bdocker\b[^\n;&|]*\b(?:run|compose\s+up)\b[^\n;&|]*\b(?:postgres|supabase\/postgres|pgvector)\b`,
  String.raw`\bsupabase\s+(?:start|db\s+start|db\s+reset)\b`,
].join("|"), "i");
const DELETE_FILES_COMMAND = new RegExp([
  String.raw`\brm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(?:--\s+)?(?:~|\$HOME|\/(?:\s|$|Users\b|home\b|\*)|\.\.(?:\/|\s|$))`,
  String.raw`\bgit\s+(?:clean\s+-[a-zA-Z]*f[a-zA-Z]*d|reset\s+--hard\s+origin)\b`,
  String.raw`\b(?:diskutil\s+erase|mkfs\b|shred\b)`,
].join("|"), "i");
const DELETE_ROWS_COMMAND = /\b(?:drop\s+(?:database|schema|table)|truncate\s+table)\b|\bdelete\s+from\s+[\w."]+\s*(?:;|['"]?\s*$)/i;
const DATABASE_CLIENT = /\b(?:psql|supabase|mysql|mariadb|sqlite3?|sqlcmd|duckdb|neonctl|turso|wrangler)\b/i;
const DELETE_DATA_TOOL = /_(?:delete|destroy|purge|shred|empty_trash|drop|erase|wipe)_/;

// Weakening security: turning a protection off, giving someone the run of an
// account, or opening something to everyone. Reading and tightening pass.
const PROTECTION = String.raw`(?:mfa|2fa|two_factor|multi_factor|conditional_access|firewall|waf|rls|row_level_security|branch_protection|protection|audit_logs?|sso|encryption|security_defaults)`;
const WEAKEN_TOOL = new RegExp(String.raw`_(?:disable|deactivate|turn_off|remove|reset|bypass)_(?:[a-z0-9]+_)*?${PROTECTION}_|_(?:add|assign|grant|make)_(?:[a-z0-9]+_)*?(?:admin|administrator|owner)_|_make_(?:[a-z0-9]+_)*?public_`);
const CHANGES_ACCESS_TOOL = /_(?:add|assign|create|edit|grant|invite|modify|patch|set|share|update)_/;
const OPENS_ACCESS_INPUT = /"(?:role|role_name|access_role|permission|access_level)"\s*:\s*"(?:global[ _-]?)?(?:admin|administrator|owner)"|"(?:visibility|access|privacy|sharing|type|scope)"\s*:\s*"(?:public|anyone|anyone_?with_?(?:the_?)?link)"/i;
const SHELL_TOOL = /_(?:bash|shell|sh|zsh|terminal|exec|command|cmd)_/;
const RUNS_COMMANDS_TOOL = /_(?:bash|shell|sh|zsh|terminal|exec|command|cmd|sql|query|migration)_/;
const WEAKEN_COMMAND = new RegExp([
  String.raw`\bgh\s+repo\s+(?:edit|create)\b[^\n;&|]*(?:--visibility[= ]public|--public)\b`,
  String.raw`\baz\s+role\s+assignment\s+create\b[^\n;&|]*\b(?:Owner|Administrator)\b`,
  String.raw`\b(?:New-MgRoleManagementDirectoryRoleAssignment|(?:New|Add)-MgDirectoryRoleMember\w*)\b`,
  String.raw`\baws\s+(?:iam\s+attach-\w+-policy\b[^\n;&|]*AdministratorAccess|s3api\s+delete-public-access-block)\b`,
  String.raw`\bdisable\s+row\s+level\s+security\b`,
  String.raw`\b(?:csrutil\s+disable|spctl\s+--(?:master|global)-disable|fdesetup\s+disable|ufw\s+disable)\b`,
  String.raw`\bsocketfilterfw\b[^\n;&|]*--setglobalstate\s+off\b`,
].join("|"), "i");

/** A tool name as `_lower_case_words_`: apps name the same action
 * delete_task, delete-task, deleteTask or tasks/delete. */
const toolWords = (tool: string) =>
  `_${tool.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").toLowerCase()}_`;

/** The command text or arguments of a tool call, as one string to check. */
export function toolCallText(input: unknown): string {
  if (typeof input === "string") return input;
  if (!input || typeof input !== "object") return "";
  try {
    return JSON.stringify(input);
  } catch {
    return "";
  }
}

/** Which hard limit a tool call crosses, or null when a run may approve it.
 * `workspace` is the run's own folder: deleting inside it is the task. */
export function godModeHardLimit(tool: string, input: unknown, workspace?: string): GodModeHardLimit | null {
  const name = tool.replace(/^mcp__[^_]+__/, "");
  const text = toolCallText(input);
  if (LOCAL_POSTGRES.test(text)) return "local-postgres";
  if (FORCE_PUSH.test(text)) return "force-push";
  if (PRODUCTION_DEPLOY.test(text) || PRODUCTION_DEPLOY_TOOL.test(tool)) return "production-deploy";
  if (MONEY_TOOL.test(toolWords(name)) || MONEY_COMMAND.test(text)) return "money";
  if (DELETE_DATA_TOOL.test(toolWords(tool)) || deletesFilesOutside(text, workspace) || DELETE_ROWS_COMMAND.test(text)) return "delete-user-data";
  return weakensSecurity(name, text, text) ? "security" : null;
}

function weakensSecurity(name: string, text: string, command: string): boolean {
  const words = toolWords(name);
  return WEAKEN_TOOL.test(words) || (CHANGES_ACCESS_TOOL.test(words) && OPENS_ACCESS_INPUT.test(text)) ||
    (RUNS_COMMANDS_TOOL.test(words) && WEAKEN_COMMAND.test(command));
}

/** What still asks in the person's own GOD MODE chats, on every engine: only
 * what cannot be undone, spends money or weakens security (and RULE #1).
 * Production deploys and force pushes run. A command pattern counts only in a
 * tool that runs commands, so writing a file that mentions one never asks.
 *
 * Each driver calls this with the whole input and answers everything else
 * itself, so an engine's own Full mode is never what decides. */
export function ownChatStop(tool: string, input: unknown, workspace?: string): GodModeHardLimit | null {
  const name = tool.replace(/^mcp__[^_]+__/, "");
  const words = toolWords(name);
  const command = RUNS_COMMANDS_TOOL.test(words) ? commandText(input) : "";
  if (LOCAL_POSTGRES.test(command)) return "local-postgres";
  if (MONEY_TOOL.test(words) || MONEY_COMMAND.test(command)) return "money";
  if (DELETE_DATA_TOOL.test(words) || deletesFilesOutside(command, workspace)) return "delete-user-data";
  if (DELETE_ROWS_COMMAND.test(command) && (!SHELL_TOOL.test(words) || DATABASE_CLIENT.test(command))) return "delete-user-data";
  return weakensSecurity(name, toolCallText(input), command) ? "security" : null;
}

/** The command or SQL of a call, without the rest of its arguments. */
function commandText(input: unknown): string {
  if (!input || typeof input !== "object") return toolCallText(input);
  const fields = input as Record<string, unknown>;
  const command = fields.command ?? fields.cmd ?? fields.script ?? fields.sql ?? fields.query;
  if (Array.isArray(command)) return command.join(" ");
  return typeof command === "string" ? command : toolCallText(input);
}

/** Deletes files anywhere but inside `workspace`, step by step through a
 * chained command: one step inside it says nothing about the next. */
function deletesFilesOutside(text: string, workspace?: string): boolean {
  if (!DELETE_FILES_COMMAND.test(text)) return false;
  if (!workspace) return true;
  // Codex names the shell it uses: /bin/zsh -lc 'rm -rf dist'
  const command = text.replace(/^\s*\S*\b(?:ba|z)?sh\s+-l?c\s+(['"]?)([\s\S]*)\1\s*$/, "$2");
  return command.split(/[\n;&|]+/).some((step) => DELETE_FILES_COMMAND.test(step) && !deletesOnlyInside(step, workspace));
}

/** An `rm` whose every target is inside the run's folder. */
function deletesOnlyInside(text: string, workspace: string): boolean {
  const match = /^\s*(?:sudo\s+)?rm\s+((?:-[a-zA-Z]+\s+)*)(.+)/.exec(text);
  if (!match || match[2].split("/").includes("..")) return false;
  const targets = match[2].split(/\s+/).filter(Boolean).map((target) => target.replace(/^['"]|['"]$/g, ""));
  const root = workspace.replace(/\/+$/, "");
  return targets.length > 0 && targets.every((target) => target.startsWith(`${root}/`) ||
    (!target.startsWith("/") && !target.startsWith("~") && !target.startsWith("$") && !target.split("/").includes("..")));
}

export interface GodModeStopInput {
  kind: GodModeStopKind;
  tool?: string;
  input?: unknown;
  workspace?: string;
  /** For a question: the text asked. */
  question?: string;
  detail?: string;
}

/** What a running GOD MODE run does where a turn would stop. Nothing here
 * returns "ask the person": a hard limit is refused to the bot, everything
 * else goes on. */
export function godModeRunStop(stop: GodModeStopInput): GodModeStopDecision {
  const detail = stop.detail ? ` ${stop.detail}` : "";
  switch (stop.kind) {
    case "tool-permission": {
      const limit = godModeHardLimit(stop.tool ?? "", stop.input, stop.workspace);
      if (limit) return { action: "blocked", limit, note: `${HARD_LIMIT_TEXT[limit]} Refused ${stop.tool ?? "a tool"}; keep working another way.` };
      return { action: "approved", note: `approved ${stop.tool ?? "tool"} (GOD MODE run)` };
    }
    case "paid-key":
      return { action: "approved", note: `kept going on a pay-per-use key for this run.${detail}` };
    case "provider-restriction":
    case "owner-restriction":
    case "approval-switch":
      return { action: "switched", note: `moved to another engine for this run.${detail}` };
    case "question":
      return { action: "answered", note: GOD_MODE_QUESTION_ANSWER };
    case "computer-unavailable":
      return { action: "continued", note: `the computer is not available; doing it another way.${detail}` };
    case "turn-failed":
    case "check-in":
    case "turn-ended":
      return { action: "continued", note: `started the next attempt.${detail}` };
  }
}

/** The answer a run gives a bot's question: Erick is not there to answer. */
export const GOD_MODE_QUESTION_ANSWER =
  "GOD MODE run: the person is away and will not answer. Pick the option that best finishes the goal, say which you picked, and keep going.";

/** The instruction every attempt of a run carries, in place of the
 * ordinary goal's "approval requirements still apply ... ask". */
export function godModeRunInstructions(run: { objective: string; criteria: string[]; detail: string; godMode: GodModeRunState }, now: number): string {
  const minutes = Math.max(0, Math.round((run.godMode.endsAt - now) / 60_000));
  return [
    "GOD MODE run. Work non stop until the goal is done. Do not ask the person anything: they are away and every tool and permission is approved.",
    `Objective: ${run.objective}`,
    run.criteria.length ? `Completion criteria: ${JSON.stringify(run.criteria)}. Supply one non-empty evidence string per criterion when completed.` : "",
    `Time left: about ${minutes} minutes. Attempt ${run.godMode.attempts + 1}.`,
    `Progress: ${run.detail}`,
    "If one way is blocked, find another way: another tool, another approach, another engine. A failure is the start of the next attempt, not a reason to stop.",
    "Hard limits, never crossed: no moving money or buying anything, no deleting data outside this task, no production deploys, no force pushes, no local Postgres database (cloud Supabase only). Skip that step, say so, and finish the rest.",
    'End with a private envelope: <openmaus-goal>{"status":"continue","next":"self","instruction":"next concrete step","detail":"progress"}</openmaus-goal>',
    'Or status completed with detail, and for criteria "evidence":["verification for criterion 1", ...]. Never claim completion from intent alone; verify first.',
    "Write useful visible results before the envelope. Never show or explain the envelope.",
  ].filter(Boolean).join("\n");
}

/** The pause before the next attempt after `failures` failed ones in a row:
 * none after a good turn, then 5 s doubling to at most a minute, so an engine
 * that fails at once cannot spin the run through its turns. */
export function godModeRetryDelayMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(60_000, 5_000 * 2 ** (failures - 1));
}

/** A requested length, clamped; default two hours. */
export function godModeRunDuration(requested: unknown): number {
  if (typeof requested !== "number" || !Number.isFinite(requested)) return GOD_MODE_RUN_DEFAULT_MS;
  return Math.min(GOD_MODE_RUN_MAX_MS, Math.max(GOD_MODE_RUN_MIN_MS, Math.round(requested)));
}

/** "1:59:30" for the countdown. */
export function formatGodModeCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
