import { probeClaudeInstall } from "./claude-missing.ts";
import { releaseIdleThread } from "./release-idle-thread.ts";
import { claudeMcpControl, recoverClaudeMcpCatalog } from "./claude-mcp-recovery.ts";
import { sessionAllowKey } from "./session-allow-key.ts";
import { claudeStop, godModeHook } from "./god-mode-stops.ts";
import { claudePlanHook, planToolAllowed, PLAN_REFUSAL } from "../plan-policy.ts";
import { firstText } from "./claude-message.ts";
// Claude stream-json driver with resumable, reusable sessions.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, dirname, isAbsolute, normalize } from "node:path";

import { DATA_DIR, stripWorkspaceCredentialEnv } from "../config.ts";
import { writeFileAtomic } from "../atomic.ts";
import { augmentedPath } from "../env-path.ts";
import { brokerSocketPath, describeSpawnFailure, execCli, killCliTree, resolveCli, spawnFailureIsTransient, spawnCli } from "../procs.ts";
import { parseClaudeMcpList, parseClaudeMcpLocalNames } from "../claude-account-connectors.ts";
import type { ClaudeAccountConnectorsResult } from "../contracts.ts";
import { classifyResumeFailure, mayReplay, recoveryPromptFor } from "../resume-recovery.ts";
import { ClaudeLoginController } from "./claude-login-auth.ts";
import { choseAnthropicProfile, claudeAuthStatus, isolateAnthropicProfile } from "./claude-auth-status.ts";
export { claudeSignedIn } from "./claude-auth-status.ts";

import type {
  DriverCreateInput,
  ModelCatalog,
  ProviderDriver,
  ProviderInstance,
  ProviderSnapshot,
  RuntimeEvent,
  RuntimeEventListener,
  SendTurnInput,
  SteerOutcome,
} from "../contracts.ts";
import { gateServer, resultBudget } from "../mcp-gate-config.ts";
import { newEventId, newId } from "../contracts.ts";
import { askInputSummary, commandSummary, toolDetailPreview } from "../tool-summary.ts";
import {
  classifyError,
  computeBackoff,
  computeCredentialRefreshBackoff,
  CREDENTIAL_REFRESH_CONFLICT,
  interruptibleDelay, isModelAccessRefused,
  RETRY_MAX_ATTEMPTS,
} from "./retry.ts";
import {
  applyClaudeInject,
  decodeInjectId,
  mergeLocalInject,
  probeLocalInjects,
  resolveInjectId,
} from "./local-inject.ts";
import { appendNative } from "./native.ts";
import { SPAWNED_PROXIES } from "../proxy-paths.ts";
import { rtkRewrite } from "../rtk-rewrite.ts";
import { volatileNote, volatileSectionsOf, withNote, type DeliveredVolatile } from "./volatile-notes.ts";
import { extractMcpImages } from "../mcp-tool-images.ts";
import { claudeUserMessage, diagnosticClaudeUserMessage, type ClaudeUserMessage } from "./claude-stdin.ts";
import { createClaudeElicitations } from "./claude-elicitation.ts";
import {
  ASK_USER_QUESTION_TOOL,
  askQuestionSummary,
  parseAskQuestions,
  parseChoices,
  questionChoices,
  type AskQuestion,
} from "../../shared/ask-question.ts";
import { type ClaudeCliVersion, parseClaudeCliVersion, versionAtLeast } from "./claude-cli-version.ts";
import { modelsForClaudeCli } from "./claude-model-floors.ts";

const CONNECTOR_CACHE_MS = 5 * 60 * 1000;

/** Parent-session credentials/routing that a named account must not inherit.
 * Shared with terminal sign-in instructions so login and turns select alike. */
export const CLAUDE_ACCOUNT_ENV_KEYS = [
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
  "CLAUDE_CODE_OAUTH_SCOPES",
  "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
  "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CUSTOM_HEADERS",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
] as const;

/** Resolve the CLI's config location without changing HOME or Keychain. */
export function resolveClaudeConfigDir(configDir?: string, env: NodeJS.ProcessEnv = process.env): string {
  const home = env.HOME || env.USERPROFILE || homedir();
  const configured = configDir?.trim() || env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude");
  const expanded = configured === "~" ? home : configured.startsWith("~/") ? join(home, configured.slice(2)) : configured;
  if (!isAbsolute(expanded) || /[\p{Cc}\p{Cf}]/u.test(expanded)) {
    throw new Error("claude: configDir must be an absolute path or start with ~/");
  }
  return normalize(expanded);
}

/** Whether a stream frame is the CLI reporting that it has no login.
 *
 * The CLI flags its own api-error frames (`error`, `is_api_error_message`);
 * a model reply never carries them. Requiring that flag first is what keeps
 * an answer that merely discusses being logged out from being read as a
 * failure — the text classifier runs only once the CLI has already called
 * the frame an error, and covers CLI builds that flag the frame without
 * naming the reason.
 */
export function claudeAuthFailure(
  frame: { error?: unknown; is_api_error_message?: unknown },
  text: string,
): boolean {
  if (frame.is_api_error_message !== true && typeof frame.error !== "string") return false;
  return !isModelAccessRefused(text) && (frame.error === "authentication_failed" || classifyError({ text }).reason === "auth_failed");
}

/** Whether a stream frame is the CLI reporting that it lost a race to renew
 * the shared OAuth token ("Failed to refresh OAuth token: another Claude
 * Code process is refreshing it or exited mid-refresh ...").
 *
 * Every Claude process Atomic starts on one account shares that account's
 * login. Outside macOS (where it lives in the Keychain) the login is the
 * `.credentials.json` file in the config directory, renewed under a lock
 * file when the access token expires. Atomic keeps several processes alive
 * at once (each bot's thread, delegated teammates, the Primary Bot sweep),
 * so the first model call after expiry can land in several of them
 * together: one renews, the others give up with this message. On Windows a
 * process stopped with taskkill /F mid-renewal also leaves the lock behind.
 * It is not a sign-in failure and not a reply; the turn is launched again
 * on a fresh process, which reads the renewed token. Same api-error flag
 * requirement as claudeAuthFailure. */
export function claudeCredentialRefreshConflict(
  frame: { error?: unknown; is_api_error_message?: unknown },
  text: string,
): boolean {
  if (frame.is_api_error_message !== true && typeof frame.error !== "string") return false;
  return CREDENTIAL_REFRESH_CONFLICT.test(text);
}

/** The stop reason a CLI `result` frame settles the turn with. A failed
 * result carries the stop_reason of the CLI's own synthetic error message
 * ("stop_sequence"), a normal model stop that says nothing about what broke,
 * so a failure is named by terminal_reason or subtype instead. A successful
 * result keeps the model's own stop reason (end_turn, stop_sequence,
 * max_tokens, tool_use, pause_turn, refusal). */
export function claudeResultStopReason(o: { is_error?: unknown; stop_reason?: unknown; terminal_reason?: unknown; subtype?: unknown }): string | null {
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
  if (o.is_error !== true) return text(o.stop_reason) ?? text(o.terminal_reason);
  const subtype = text(o.subtype);
  return text(o.terminal_reason) ?? (subtype && subtype !== "success" ? subtype : null) ?? "error";
}

/** The CLI environment shared by auth probes and real turns.
 *
 * Subscription users can be billed pay-as-you-go if an inherited API key
 * leaks through, and a nested CLI must not inherit this session's identity.
 * Keeping the probe and turn environments identical prevents setup from
 * claiming an API-key login that the turn itself would deliberately remove.
 */
export function claudeEnvironment(
  model?: string | null,
  source: NodeJS.ProcessEnv = process.env,
  configDir?: string,
  instanceEnvironment: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source, PATH: augmentedPath(), NPM_CONFIG_LOGLEVEL: "error" };
  if (configDir?.trim()) {
    env.CLAUDE_CONFIG_DIR = resolveClaudeConfigDir(configDir, env);
    for (const key of CLAUDE_ACCOUNT_ENV_KEYS) {
      // Explicit custom endpoint settings still work; subscription OAuth
      // always belongs to this account's CLI-managed login, never its parent.
      if (key.startsWith("CLAUDE_CODE_OAUTH_") || key.endsWith("_FILE_DESCRIPTOR") || !Object.hasOwn(instanceEnvironment, key)) {
        delete env[key];
      }
    }
  } else if (env.CLAUDE_CONFIG_DIR) {
    env.CLAUDE_CONFIG_DIR = resolveClaudeConfigDir(undefined, env);
  }
  delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT;
  isolateAnthropicProfile(env, instanceEnvironment, DATA_DIR);
  // The harness process may hold workspace credentials (xai/box/voice keys,
  // env-injected at boot); none of them are this CLI's to see.
  stripWorkspaceCredentialEnv(env);
  const applied = applyClaudeInject(env, model);
  // A key set on purpose for this workspace (Settings → Connections, carried
  // in the instance environment) stays. One riding along in the parent's
  // env never does: it would flip a subscription login to pay-as-you-go.
  if (!applied.injected && !instanceEnvironment.ANTHROPIC_API_KEY) delete env.ANTHROPIC_API_KEY;
  return env;
}

/** Escape hatch back to the pre-isolation launch, where a bot inherited this
 * machine's Claude Code setup: its MCP servers and connectors, skills,
 * agents, hooks and personal CLAUDE.md. Set it only to recover a bot that
 * genuinely depended on a user- or local-scope MCP server; the supported way
 * to give a bot a server is the app's own `mcpServers` config or the bot
 * project's `.mcp.json`. */
function inheritsUserConfig(env: NodeJS.ProcessEnv): boolean {
  return env.OMB_CLAUDE_INHERIT_USER_CONFIG === "1";
}

/** The Engines-page warning while the escape hatch is set. The flag is a
 * footgun: it is invisible once exported, and what it costs — every Claude
 * bot re-reading this machine's own servers, skills, hooks and CLAUDE.md on
 * every model call — shows up only on the bill. Naming it where the person
 * looks when something is off is the whole point. */
export function claudeInheritWarning(env: NodeJS.ProcessEnv): ProviderSnapshot["warning"] | undefined {
  if (!inheritsUserConfig(env)) return undefined;
  return {
    title: "Bots inherit this machine's Claude Code setup",
    message:
      "OMB_CLAUDE_INHERIT_USER_CONFIG=1 is set on the Atomic process, so every Claude bot also loads this " +
      "computer's own MCP servers, connectors, skills, hooks and personal CLAUDE.md on every turn — often thousands " +
      "of extra tokens per model call, and tools nobody gave the bot. Unless a bot genuinely needs a server from " +
      "your user-scope Claude config, remove the variable and restart; add the server under Settings → MCP servers " +
      "or the bot project's .mcp.json instead.",
  };
}

/** Retain the selected CLI account's authentication without importing its
 * hooks, permissions, MCP servers or personal instructions. Explicit OMB
 * connections/local endpoints own their entire routing + credential pair. */
export function readClaudeAuthSettings(
  env: NodeJS.ProcessEnv,
  instanceEnvironment: NodeJS.ProcessEnv = {},
): { env?: Record<string, string>; apiKeyHelper?: string } {
  if (CLAUDE_ACCOUNT_ENV_KEYS.some((key) => instanceEnvironment[key])) return {};
  try {
    const settings = JSON.parse(readFileSync(join(resolveClaudeConfigDir(undefined, env), "settings.json"), "utf8"));
    const authEnv: Record<string, string> = {};
    for (const key of CLAUDE_ACCOUNT_ENV_KEYS) {
      if (!key.endsWith("_FILE_DESCRIPTOR") && typeof settings?.env?.[key] === "string") {
        authEnv[key] = settings.env[key];
      }
    }
    return {
      ...(Object.keys(authEnv).length ? { env: authEnv } : {}),
      ...(typeof settings?.apiKeyHelper === "string" && settings.apiKeyHelper.trim()
        ? { apiKeyHelper: settings.apiKeyHelper } : {}),
    };
  } catch {
    return {};
  }
}

/** MCP servers the bot's own project declares in `<cwd>/.mcp.json`.
 *
 * The CLI would find this file itself, but the harness launches it with
 * --strict-mcp-config, which makes the harness's config the only source.
 * The project file IS part of the bot's definition (its cwd is chosen per
 * bot), so it is forwarded verbatim — including `type: "http"`/`"sse"`
 * entries the harness never mounts itself, because the CLI, not this code,
 * is what has to understand them. A malformed file is ignored rather than
 * failing the turn: an unreadable project config must not brick a bot. */
function projectMcpServers(cwd: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(cwd, ".mcp.json"), "utf8"));
  } catch {
    return {};
  }
  const servers = (parsed as { mcpServers?: unknown } | null)?.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return {};
  const out: Record<string, unknown> = {};
  for (const [name, server] of Object.entries(servers as Record<string, unknown>)) {
    if (server && typeof server === "object" && !Array.isArray(server)) out[name] = server;
  }
  return out;
}

/** The CLI compacts its own session when it approaches a window. Left alone
 * that window is the model's, so a Sonnet 5 session runs to something near a
 * million tokens before anything happens — and every model call until then
 * re-reads the whole thing. The measured food-ordering thread sat at 330k
 * tokens per call and looked perfectly healthy to the CLI.
 *
 * So the harness picks the window instead. This delegates the actual
 * compaction to the CLI, which owns the session and already has a summarizer
 * for it; the harness only decides when it is worth paying for.
 *
 * OMB_CLAUDE_AUTOCOMPACT takes a token count, "auto" to hand the decision
 * back to the CLI, or "off" to pass nothing at all. The CLI rejects a window
 * outside 100k-1M as a hard argument error, so a configured value is clamped
 * rather than passed through: a mistyped setting must not fail every turn. */
export function autoCompactWindow(env: NodeJS.ProcessEnv): string | null {
  const raw = (env.OMB_CLAUDE_AUTOCOMPACT ?? "").trim().toLowerCase();
  if (raw === "off") return null;
  if (raw === "auto") return "auto";
  const parsed = raw ? Number(raw) : DEFAULT_AUTOCOMPACT_TOKENS;
  if (!Number.isFinite(parsed) || parsed <= 0) return String(DEFAULT_AUTOCOMPACT_TOKENS);
  return String(Math.min(1_000_000, Math.max(100_000, Math.floor(parsed))));
}

/** Generous for real work, and still a third of where a 1M-window session
 * would otherwise get to. With bot tool results gated (mcp-gate.ts) most
 * threads never reach it; this is the backstop for the ones that do. */
const DEFAULT_AUTOCOMPACT_TOKENS = 200_000;

/** The Claude CLI version that first accepted each flag the harness passes
 * for context control. An unknown flag is a hard argument error, so passing
 * one to an older CLI would fail every turn rather than degrade; each flag
 * is therefore only passed to a CLI known to accept it.
 *
 * Verified against the published binaries, not the changelog (which never
 * records `--autocompact`): `--strict-mcp-config` is present in 1.0.60 and
 * absent from 1.0.0; `--setting-sources` first appears in 1.0.125 (1.0.124
 * lacks it); `--autocompact` first appears in 2.1.221 (2.1.220 lacks it). */
export const CLAUDE_FLAG_FLOORS = {
  "--strict-mcp-config": [1, 0, 60],
  "--setting-sources": [1, 0, 125],
  "--autocompact": [2, 1, 221],
  // 2.1.267 is the first CLI that accepts it; below that the recorded prompt
  // simply is not refreshed, which is the pre-existing behaviour.
  "--system-prompt-snapshot": [2, 1, 267],
  // The oldest release the Claude Code changelog confirms has it, with the
  // one-path-per-flag form used here (2.1.76 made it repeatable). A CLI below
  // that runs without the bundled plugin rather than failing the turn.
  "--plugin-dir": [2, 1, 76],
} as const satisfies Record<string, ClaudeCliVersion>;

/** The newest floor above: a CLI at or past it accepts everything the
 * harness sends. Below it the engine still works, minus the flags the CLI
 * predates, and the Engines page suggests an update. */
export const CLAUDE_CONTEXT_CONTROL_MIN_VERSION: ClaudeCliVersion = CLAUDE_FLAG_FLOORS["--system-prompt-snapshot"];

/** Whether a CLI reporting `version` accepts `flag`. A version that could
 * not be parsed counts as current: every CLI that predates a floor prints a
 * plain "x.y.z (Claude Code)", so an unreadable version is far more likely
 * a newer wrapper than an old build, and withholding the flags from a modern
 * CLI would silently re-open the context leak this file exists to close. */
export function claudeCliSupports(version: ClaudeCliVersion | null, flag: keyof typeof CLAUDE_FLAG_FLOORS): boolean {
  return version === null || versionAtLeast(version, CLAUDE_FLAG_FLOORS[flag]);
}

/** The Engines-page notice for a CLI older than the newest floor. The engine
 * keeps working without the flags its CLI predates. */
export function claudeCliUpdate(version: string | null, cli: string): ProviderSnapshot["update"] | undefined {
  const parsed = parseClaudeCliVersion(version);
  if (!parsed || versionAtLeast(parsed, CLAUDE_CONTEXT_CONTROL_MIN_VERSION)) return undefined;
  const floor = CLAUDE_CONTEXT_CONTROL_MIN_VERSION.join(".");
  const missing = (Object.keys(CLAUDE_FLAG_FLOORS) as (keyof typeof CLAUDE_FLAG_FLOORS)[])
    .filter((flag) => !claudeCliSupports(parsed, flag));
  const effects = [
    ...(missing.includes("--autocompact") ? ["no compaction window picked by Atomic"] : []),
    ...(missing.includes("--setting-sources") ? ["bots still see this machine's own Claude Code setup"] : []),
    ...(missing.includes("--system-prompt-snapshot") ? ["coordinated resumed turns cannot refresh stale system prompts"] : []),
  ];
  return {
    title: "Update Claude Code for context controls",
    message:
      `Claude Code ${parsed.join(".")} predates ${floor}, so bots run without ${missing.join(", ")}: ` +
      `${effects.join("; ")}. Update it, then refresh Engines.`,
    command: cli === "claude" ? "claude update" : `${cli} update`,
  };
}

const DRIVER_KIND = "claudeAgent";

export interface ClaudeConfig {
  cli: string;
  /** Separate CLI-managed login/settings. Empty uses the normal CLI account. */
  configDir?: string;
  /** Company routing is supplied by the private desktop parent, never local discovery. */
  managed?: boolean;
  /** Operator-provided hosted catalog; absent for ordinary desktop accounts. */
  managedModels?: string[];
  permissionMode: "acceptEdits" | "auto" | "bypassPermissions";
  /** Available Claude built-ins. An empty list passes `--tools ""`. */
  tools?: string[];
  /** Claude tool patterns to deny after the available set is selected. */
  disallowedTools?: string[];
}

/** Claude Code built-ins that Atomic replaces with its own feature, denied
 * so their descriptions (9.6 KB, about 2.4k tokens, in CLI 2.1.281) stop
 * riding on every model call. Scheduling belongs to Atomic routines
 * (list_routines / propose_routine): a `-p` session ends with the turn, so a
 * CLI cron job or self-wakeup would never fire, and a bot promising one would
 * be wrong. Nothing else the CLI offers is removed. */
export const HARNESS_REPLACED_BUILTINS = ["CronCreate", "CronDelete", "CronList", "ScheduleWakeup"];

// model catalog ported from upstream packages/contracts/src/model.ts
export const STATIC_CLAUDE_MODELS: ModelCatalog = {
  default: "claude-sonnet-5",
  options: [
    { id: "claude-fable-5-1", label: "Claude Fable 5.1" },
    { id: "claude-fable-5", label: "Claude Fable 5" },
    { id: "claude-opus-5-6", label: "Claude Opus 5.6", contextWindow: 1_000_000 },
    { id: "claude-opus-5-5", label: "Claude Opus 5.5", contextWindow: 1_000_000 },
    { id: "claude-opus-5", label: "Claude Opus 5" },
    { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6", contextWindow: 1_000_000 },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", contextWindow: 1_000_000 },
    { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", contextWindow: 1_000_000 },
    { id: "claude-haiku-4-5", label: "Claude Haiku 4.5" },
  ],
};

const CLAUDE_MODEL_ID = /^[a-z0-9][a-z0-9._:/-]*$/i;

/** Rewrite a leftover API slug (`orcarouter/Qwen…`) to `host::model` when a
 *  local host is serving it, so the turn injects instead of asking for /login.
 *  Official cloud ids and already-encoded inject ids skip the probe. */
async function resolveClaudeTurnModel(
  model: string | null | undefined,
  env: Record<string, string | undefined>,
): Promise<string | null | undefined> {
  if (!model || decodeInjectId(model) || STATIC_CLAUDE_MODELS.options.some((option) => option.id === model)) {
    return model;
  }
  return resolveInjectId(model, await probeLocalInjects(env)) ?? model;
}

function extrasFromUnknown(value: unknown): Array<{ id: string; label: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === "string") {
      return CLAUDE_MODEL_ID.test(item) ? [{ id: item, label: item }] : [];
    }
    if (!item || typeof item !== "object") return [];
    const row = item as { id?: unknown; model?: unknown; slug?: unknown; name?: unknown; displayName?: unknown; label?: unknown };
    const id = [row.id, row.model, row.slug].find((candidate): candidate is string => typeof candidate === "string");
    if (!id || !CLAUDE_MODEL_ID.test(id)) return [];
    const label = [row.name, row.displayName, row.label].find((candidate): candidate is string => typeof candidate === "string");
    return [{ id, label: label || id }];
  });
}

/** Extra ids from ~/.claude/settings.json. Official cloud rows stay untagged.
 *  `model` is Claude Code's last-used slug, not a catalog — listing it as
 *  Custom put a non-inject id in the picker and the turn then had no
 *  ANTHROPIC_API_KEY ("Not logged in · Please run /login"). Live injects
 *  come from mergeLocalInject. */
export function readClaudeModelCatalog(env: Record<string, string | undefined> = process.env) {
  // A missing or unreadable settings.json is not fatal: an instance whose
  // environment sets ANTHROPIC_MODEL (a Claude Code install pointed at an
  // Anthropic-compatible host) still lists that model as Custom.
  let settings: Record<string, unknown> = {};
  try {
    settings = JSON.parse(readFileSync(join(resolveClaudeConfigDir(undefined, env), "settings.json"), "utf8")) as Record<string, unknown>;
  } catch {
    settings = {};
  }

  const extras = [
    ...extrasFromUnknown(settings.availableModels),
    ...extrasFromUnknown(settings.customModels),
    ...extrasFromUnknown(settings.extraModels),
  ];
  const nestedEnv = settings.env && typeof settings.env === "object" ? (settings.env as Record<string, unknown>) : {};
  const envModel = nestedEnv.ANTHROPIC_MODEL ?? env.ANTHROPIC_MODEL;
  if (typeof envModel === "string") extras.push(...extrasFromUnknown([envModel]));

  const options = STATIC_CLAUDE_MODELS.options.map((option) => ({ ...option }));
  const seen = new Set(options.map((option) => option.id));
  for (const extra of extras) {
    if (seen.has(extra.id)) continue;
    seen.add(extra.id);
    options.push({ id: extra.id, label: extra.label, custom: true });
  }
  return { default: STATIC_CLAUDE_MODELS.default, options };
}

// Resolved from the server root, never relative to this file: bundling inlines
// this module into an entry one directory up, so a `".."` here would climb too
// far. See server/proxy-paths.ts.
const PERM_PROXY_PATH = SPAWNED_PROXIES.permission;
const DWEB_PROXY_PATH = SPAWNED_PROXIES.dweb;
const HOOK_HELPER_PATH = SPAWNED_PROXIES.hook;
const RTK_HOOK_PATH = SPAWNED_PROXIES.rtkHook;
// in the packaged app process.execPath is the Electron binary — this env
// makes it behave as plain node for the spawned MCP proxies (harmless in dev)
const NODE_ENV_FLAG = { ELECTRON_RUN_AS_NODE: "1" };

function removePrivateTempDir(filePath: string | null | undefined): boolean {
  if (!filePath) return true;
  try {
    rmSync(dirname(filePath), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    return true;
  } catch {
    return false;
  }
}

// ── permission broker (ported from agentcal drivers/claude.js) ─────────
// Asks the user when acceptEdits does not cover a permission. Unanswered
// permission asks hold until a person answers or the turn ends; they do not
// auto-deny. Unanswered questions get "use your best judgment".
interface Ask {
  id: string;
  kind: "permission" | "question";
  tool: string;
  input: Record<string, unknown>;
  at: number;
}
type AskBehavior = "allow" | "deny" | "answer";
type AskResolutionSource = "user" | "timeout" | "system";

const QUESTION_TIMEOUT_NOTE = "Atomic: nobody answered in time. Use your best judgment and continue.";
const DUPLICATE_ASK_ID_NOTE = "Atomic: duplicate ask id — skipping this request.";

/** The system-source reply for an ask that outlives the turn — used both to
 * drain in-flight `pending` asks on close() and to answer one that arrives
 * on an already-closed broker (see the `closed` branch below). */
function systemEndedReply(kind: Ask["kind"]): { behavior: AskBehavior; message: string } {
  return kind === "question"
    ? { behavior: "answer", message: "Atomic: the turn is ending — wrap up." }
    : { behavior: "deny", message: "Atomic: the turn ended" };
}

/** The structured questions behind an ask, when it is one. Claude's own
 * AskUserQuestion carries them; everything else answers null and keeps the
 * plain summary/choices card. */
function askQuestions(ask: Ask): AskQuestion[] | null {
  return ask.tool === ASK_USER_QUESTION_TOOL ? parseAskQuestions(ask.input) : null;
}

/** One human-readable line for an ask — what the card subtitle shows. */
function askSummary(ask: Ask): string {
  const questions = askQuestions(ask);
  if (questions) return askQuestionSummary(questions).slice(0, 300);
  return askInputSummary(ask.input) ?? ask.tool ?? "tool";
}


/** Where the hook helper reads this thread's current turn token. Stable per
 * thread (so the CLI's environment can name it once) and private. */
export function hookTokenFile(threadId: string, botId?: string): string {
  const digest = createHash("sha256").update(`${botId ?? ""}\0${threadId}`).digest("hex").slice(0, 24);
  return join(DATA_DIR, "hook-tokens", `${digest}.token`);
}

/** The `hooks` block for the private --settings file: one command for each
 * event the harness observes. Claude Code runs it with the event JSON on
 * stdin and applies any hookSpecificOutput it prints. The command string is
 * a shell line, so both paths are quoted (this repo's own path has a space). */
export function claudeHookSettings(helperPath: string): Record<string, unknown> {
  // JSON quoting is not shell quoting: $(), backticks and $names still
  // expand inside double quotes on POSIX. Windows paths come through env
  // variables so their backslashes are not JSON-escaped into the command.
  const command = process.platform === "win32"
    ? '"%OMB_HOOK_NODE%" "%OMB_HOOK_HELPER%"'
    : [process.execPath, helperPath].map(path => `'${path.replace(/'/g, "'\\''")}'`).join(" ");
  const entry = [{ matcher: "", hooks: [{ type: "command", command, timeout: 5 }] }];
  return { PostToolUse: entry, PreCompact: entry, SessionStart: entry, Stop: entry };
}

/** The RTK add-on's PreToolUse hook: Bash only. Registered only for a turn
 * whose permission mode checks nothing (bypassPermissions), so no approval
 * ever sees the rewritten command. Every other mode rewrites after approval
 * instead (see `rtkInputOnAllow`). */
export function rtkHookSettings(helperPath: string): unknown[] {
  const command = process.platform === "win32"
    ? '"%OMB_RTK_NODE%" "%OMB_RTK_HOOK%"'
    : [process.execPath, helperPath].map(path => `'${path.replace(/'/g, "'\\''")}'`).join(" ");
  return [{ matcher: "Bash", hooks: [{ type: "command", command, timeout: 5 }] }];
}

/** The Bash input to run once a person (or Full access) has allowed `ask`:
 * the RTK form of the approved command, or undefined to run it as asked.
 * The approval itself always saw the command the model wrote. */
export function rtkInputOnAllow(
  ask: { tool?: unknown; input?: Record<string, unknown> },
  rtk: { command: string } | undefined,
  cwd: string | undefined,
  rewrite: typeof rtkRewrite = rtkRewrite,
): Record<string, unknown> | undefined {
  if (!rtk || ask.tool !== "Bash" || typeof ask.input?.command !== "string") return undefined;
  const command = rewrite(rtk.command, ask.input.command, { cwd });
  return command ? { ...ask.input, command } : undefined;
}

export function permissionSocketPath(threadId: string, botId?: string) {
  // The socket tag is a digest of the full thread id (prefixes collide) and
  // botId (#1017: maps are keyed on threadId alone). It stays 8 chars for the
  // 104-byte sun_path limit; Windows named pipes also cannot reuse a name
  // that a previous broker is still tearing down.
  const key = botId ? `${botId}\0${threadId}` : threadId;
  const prefix = threadId.replace(/[^\w-]/g, "").slice(0, 4);
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 4);
  return brokerSocketPath(DATA_DIR, `${prefix}${digest}`);
}

/** Paths the broker may bind, tried in order. Windows named pipes are never
 * unlinkable, and a hung CLI child from an earlier server process can hold a
 * name for minutes, so fresh suffixes let the new broker bind immediately.
 * POSIX gets a short temp fallback because macOS rejects Unix socket paths
 * longer than its small `sun_path` limit; a deep test HOME or long username
 * can otherwise make every approval silently unavailable. The proxy learns
 * the actual bound path from its argv, so either fallback is transparent. */
export function brokerSocketCandidates(threadId: string, botId?: string): string[] {
  const base = permissionSocketPath(threadId, botId);
  if (process.platform !== "win32") {
    const scope = createHash("sha256")
      .update(`${DATA_DIR}\0${process.pid}\0${botId ?? ""}\0${threadId}`)
      .digest("hex")
      .slice(0, 16);
    return [base, join(tmpdir(), `omb-perm-${scope}.sock`)];
  }
  return [
    base,
    `${base}-${randomBytes(3).toString("hex")}`,
    `${base}-${randomBytes(3).toString("hex")}`,
  ];
}

export async function createPermissionBroker(opts: {
  /** Candidate bind paths, tried in order; the first that listens wins. */
  socketPaths: string[];
  onAsk: (ask: Ask) => void;
  onResolve: (resolved: Ask & { behavior: AskBehavior; source: AskResolutionSource }) => void;
  isActive?: () => boolean;
  timeoutMs?: number;
  plan?: boolean;
  /** The input to run instead of the asked one once allowed (RTK). */
  inputOnAllow?: (ask: Ask) => Record<string, unknown> | undefined;
  /** "Always allow this session": the actions (sessionAllowKey) the person
   * allowed for the native session. A repeat is answered allow without a
   * card. Owned by the driver so it outlives one broker across --resume. */
  sessionAllows?: { has: (key: string) => boolean; add: (key: string) => void };
  /** Whether this ask may be remembered at all (desktop control may not). */
  canAllowForSession?: (ask: Ask) => boolean;
  /** A permission ask was held (timeout or an explicit hold) instead of denied. */
  onHold?: (ask: Ask) => void;
}) {
  const timeoutMs = opts.timeoutMs ?? 15 * 60_000;
  const pending = new Map<
    string,
    { ask: Ask; finish: (behavior: AskBehavior, message: string | undefined, source: AskResolutionSource, always?: boolean) => void; timer?: ReturnType<typeof setTimeout> }
  >();
  let holding = false;
  const holdAsk = (askId: string) => {
    const p = pending.get(askId);
    if (!p) return;
    if (p.timer) {
      clearTimeout(p.timer);
      p.timer = undefined;
    }
    holding = true;
    opts.onHold?.(p.ask);
  };
  // server.close() does not drop open connections. A late ask on a retained
  // proxy must not become a card for a turn the driver already forgot (#211).
  let closed = false;
  let boundPath = opts.socketPaths[0] ?? "";
  const connectionHandler = (conn: import("node:net").Socket) => {
    conn.on("error", () => {});
    let buf = "";
    conn.on("data", (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let msg: any;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.t !== "ask") continue;
        const askId = String(msg.id ?? newId());
        const kind = msg.kind === "question" ? ("question" as const) : ("permission" as const);
        if (closed) {
          // Closed: answer the connection (a silent drop hangs the proxy) and
          // do not open a card.
          try {
            conn.write(JSON.stringify({ t: "answer", id: askId, ...systemEndedReply(kind) }) + "\n");
          } catch {}
          continue;
        }
        // Between turns, late asks fail closed without opening a card.
        if (opts.isActive && !opts.isActive()) {
          try {
            conn.write(JSON.stringify({ t: "answer", id: askId, ...systemEndedReply(kind) }) + "\n");
          } catch {}
          continue;
        }
        // Duplicate ask ids would overwrite the first pending entry and
        // orphan its card. Reject before onAsk (proxy mints a fresh id).
        if (pending.has(askId)) {
          // askId is client-controlled; JSON.stringify escapes newlines and
          // control characters so it can't corrupt the log line or terminal.
          console.error(`permission broker on ${boundPath}: duplicate ask id ${JSON.stringify(askId)} — denying`);
          try {
            conn.write(JSON.stringify({ t: "answer", id: askId, behavior: "deny", message: DUPLICATE_ASK_ID_NOTE }) + "\n");
          } catch {}
          continue;
        }
        const ask: Ask = { id: askId, kind, tool: msg.tool ?? "tool", input: msg.input ?? {}, at: Date.now() };
        if (opts.plan && kind === "permission" && !planToolAllowed(ask.tool)) {
          const behavior = "deny";
          conn.write(JSON.stringify({ t: "answer", id: askId, behavior, source: "system", message: PLAN_REFUSAL }) + "\n");
          opts.onResolve({ ...ask, behavior, source: "system" }); continue;
        }
        const sessionKey = kind === "permission" && opts.sessionAllows && (opts.canAllowForSession?.(ask) ?? true)
          ? sessionAllowKey(ask)
          : null;
        // Asked and answered "Always allow this session" already: let it run.
        if (sessionKey && opts.sessionAllows?.has(sessionKey)) {
          const updatedInput = opts.inputOnAllow?.(ask);
          try {
            conn.write(
              JSON.stringify({ t: "answer", id: askId, behavior: "allow", source: "user", ...(updatedInput ? { updatedInput } : {}) }) + "\n",
            );
          } catch {}
          continue;
        }
        const finish = (behavior: AskBehavior, message: string | undefined, source: AskResolutionSource, always?: boolean) => {
          const current = pending.get(askId);
          if (!pending.delete(askId)) return;
          if (current?.timer) clearTimeout(current.timer);
          // The CLI never hands the proxy its suggested rules, so `always`
          // alone would allow just this once: the broker keeps the allow.
          if (always && behavior === "allow" && source === "user" && sessionKey) opts.sessionAllows?.add(sessionKey);
          try {
            // `always` still rides to the proxy, which hands back any
            // suggested rules a CLI does send as updatedPermissions.
            // `source` travels with the answer too: a proxy that cannot tell
            // the human's words from a timeout note would file the timeout
            // note as the human's words.
            const updatedInput = behavior === "allow" && kind === "permission" ? opts.inputOnAllow?.(ask) : undefined;
            conn.write(
              JSON.stringify({ t: "answer", id: askId, behavior, message, source, ...(always ? { always: true } : {}), ...(updatedInput ? { updatedInput } : {}) }) + "\n",
            );
          } catch {}
          opts.onResolve({ ...ask, behavior, source });
        };
        const entry: { ask: Ask; finish: typeof finish; timer?: ReturnType<typeof setTimeout> } = { ask, finish };
        if (!(kind === "permission" && holding)) {
          entry.timer = setTimeout(
            () =>
              kind === "question"
                ? finish("answer", QUESTION_TIMEOUT_NOTE, "timeout")
                : holdAsk(askId),
            timeoutMs,
          );
          entry.timer.unref?.();
        } else {
          opts.onHold?.(ask);
        }
        pending.set(askId, entry);
        opts.onAsk(ask);
      }
    });
  };
  // Bind the first candidate that will take a listener. Fail closed, with a
  // diagnostic, if none will — a silent miss used to deny every approval.
  let server: ReturnType<typeof createNetServer> | null = null;
  for (const [index, candidate] of opts.socketPaths.entries()) {
    const attempt = createNetServer(connectionHandler);
    try {
      unlinkSync(candidate);
    } catch {}
    let outcome = await new Promise<"listening" | (Error & { code?: string })>((resolve) => {
      attempt.once("listening", () => resolve("listening"));
      // SAFETY: net 'error' events carry syscall errors; the optional
      // `code` is only read defensively below.
      attempt.once("error", (error) => resolve(error as Error & { code?: string }));
      attempt.listen(candidate);
    });
    // A fallback under the shared OS temp root must not be connectable by
    // another local account. DATA_DIR is private already, but applying the
    // same mode to every POSIX socket keeps the rule simple and fail-closed.
    if (outcome === "listening" && process.platform !== "win32") {
      try {
        chmodSync(candidate, 0o600);
      } catch (error) {
        try {
          attempt.close();
        } catch {}
        try {
          unlinkSync(candidate);
        } catch {}
        outcome = error as Error & { code?: string };
      }
    }
    if (outcome === "listening") {
      if (index > 0) {
        console.error(`permission broker: ${opts.socketPaths[0]} is still held — bound fallback ${candidate}`);
      }
      boundPath = candidate;
      server = attempt;
      attempt.on("error", (error) => {
        console.error(`permission broker error on ${candidate}: ${error.message}`);
      });
      break;
    }
    try {
      attempt.close();
    } catch {}
    if (index === opts.socketPaths.length - 1) {
      console.error(`permission broker unavailable on ${candidate}: ${outcome.message}`);
      break;
    }
  }
  // Never hand the proxy an occupied candidate when every bind failed. That
  // could connect it to a stale (or unrelated) listener instead of this
  // broker, defeating the fail-closed boundary.
  if (!server) throw new Error("claude: permission broker could not bind a local socket");
  const drain = () => {
    for (const p of Array.from(pending.values())) {
      const { behavior, message } = systemEndedReply(p.ask.kind);
      p.finish(behavior, message, "system");
    }
  };
  return {
    answer(askId: string, behavior: AskBehavior, message?: string, always?: boolean): boolean {
      const p = pending.get(askId);
      if (!p) return false;
      if (p.ask.kind === "question" ? behavior !== "answer" : behavior === "answer") return false;
      p.finish(behavior, message, "user", always && behavior === "allow");
      return true;
    },
    pause() {
      drain();
    },
    hold() {
      holding = true;
      for (const id of Array.from(pending.keys())) holdAsk(id);
    },
    resumeHold() {
      holding = false;
    },
    isHolding() {
      return holding;
    },
    close() {
      closed = true;
      drain();
      try {
        server?.close();
      } catch {}
      try {
        unlinkSync(boundPath);
      } catch {}
    },
    /** Where the broker actually listens — argv for the proxy child must
     * use this, not the deterministic base, when a fallback was bound. */
    socketPath: boundPath,
  };
}

/** Nexus's Private Bot key tools, as the bundled `nexus` MCP server names
 * them. Denied to every bot. */
export const NEXUS_PRIVATE_SCOPE_TOOLS = [
  "mcp__nexus__private_scope_register",
  "mcp__nexus__private_scope_status",
  "mcp__nexus__private_scope_revoke",
] as const;

function decodeToolList(value: unknown, field: "tools" | "disallowedTools"): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`claude: ${field} must be an array of non-empty strings`);
  const decoded: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string" || !entry.trim()) {
      throw new Error(`claude: ${field} must be an array of non-empty strings`);
    }
    const normalized = entry.trim();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    decoded.push(normalized);
  }
  return decoded;
}

function decodeConfig(raw: unknown): ClaudeConfig {
  const o = (raw ?? {}) as Record<string, unknown>;
  const mode = o.permissionMode;
  if (mode !== undefined && mode !== "acceptEdits" && mode !== "auto" && mode !== "bypassPermissions") {
    throw new Error(`claude: invalid permissionMode ${JSON.stringify(mode)}`);
  }
  const tools = decodeToolList(o.tools, "tools");
  const disallowedTools = decodeToolList(o.disallowedTools, "disallowedTools");
  if (o.configDir !== undefined && typeof o.configDir !== "string") throw new Error("claude: configDir must be a string");
  const configDir = typeof o.configDir === "string" ? o.configDir.trim() : undefined;
  if (configDir) resolveClaudeConfigDir(configDir);
  if (o.managedModels !== undefined && (o.managed !== true || !Array.isArray(o.managedModels) || !o.managedModels.length || o.managedModels.some(model => typeof model !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(model)))) throw new Error("Invalid hosted Claude models.");
  return {
    cli: typeof o.cli === "string" ? o.cli : "claude",
    ...(configDir ? { configDir } : {}),
    ...(o.managed === true ? { managed: true } : {}),
    ...(o.managedModels ? { managedModels: o.managedModels as string[] } : {}),
    permissionMode: (mode as ClaudeConfig["permissionMode"]) ?? "acceptEdits",
    ...(tools !== undefined ? { tools } : {}),
    ...(disallowedTools !== undefined ? { disallowedTools } : {}),
  };
}

export const ClaudeDriver: ProviderDriver<ClaudeConfig> = {
  driverKind: DRIVER_KIND,
  metadata: { displayName: "Claude", supportsMultipleInstances: true },
  // npm on all three: the one recipe that is genuinely cross-platform. The
  // native installers differ per OS and would need verifying separately.
  install: {
    command: {
      darwin: "npm install -g @anthropic-ai/claude-code",
      linux: "npm install -g @anthropic-ai/claude-code",
      win32: "npm install -g @anthropic-ai/claude-code",
    },
    needsNode: true,
    docsUrl: "https://claude.com/claude-code",
    signInCommand: "claude",
  },
  models: STATIC_CLAUDE_MODELS,
  decodeConfig,
  defaultConfig: () => decodeConfig({}),

  async create(input: DriverCreateInput<ClaudeConfig>): Promise<ProviderInstance> {
    const { instanceId, config } = input;
    const environment = (model?: string | null) =>
      claudeEnvironment(config.managed ? undefined : model, { ...process.env, ...input.environment }, config.configDir, input.environment);
    const catalogEnv = environment();
    // An account with its own folder signs in there, never on a borrowed login (claudeOwnLogin).
    const namedAccount = Boolean(config.configDir?.trim()) && !choseAnthropicProfile(input.environment);
    // Say it once where a headless or source run reads its logs; the Engines
    // page carries the same warning for the desktop (claudeInheritWarning).
    if (inheritsUserConfig(catalogEnv)) {
      console.error(`claude (${instanceId}): OMB_CLAUDE_INHERIT_USER_CONFIG=1 — bots inherit this machine's Claude Code MCP servers, skills, hooks and CLAUDE.md on every turn; remove it unless a bot needs a user-scope server`);
    }
    let models = config.managedModels ? { default: config.managedModels[0], options: config.managedModels.map(id => ({ id, label: id })) } : STATIC_CLAUDE_MODELS;
    const refreshModels = async () => {
      if (config.managed) return;
      try {
        const resolved = await mergeLocalInject(readClaudeModelCatalog(catalogEnv), catalogEnv);
        if (resolved.options.length) models = resolved;
      } catch {
        // Keep the last usable catalog when settings.json is unreadable.
      }
    };
    await refreshModels();

    // Installed CLI version from snapshot(), so unknown flags are never
    // passed (CLAUDE_FLAG_FLOORS). Coordinated turns check first: the
    // snapshot-refresh flag is newer than the other context controls.
    let cliVersion: ClaudeCliVersion | null = null;
    let cliVersionChecked = false;
    const readCliVersion = (env: NodeJS.ProcessEnv): Promise<string | null> =>
      new Promise((resolve) => {
        execCli(config.cli, ["--version"], { timeout: 8000, env }, (err, stdout) =>
          resolve(err ? null : stdout.trim() || null),
        );
      });
    const listeners = new Set<RuntimeEventListener>();
    // one active turn per thread; a second send while busy is a caller bug
    const active = new Map<string, { stop: () => void; turnId: string; broker?: Awaited<ReturnType<typeof createPermissionBroker>> }>();

    // One live CLI process per thread, kept across turns. Under
    // --input-format stream-json the CLI settles a turn with `result` while
    // stdin stays open, takes the next user message on the same stdin as a
    // new turn, and folds a message that arrives MID-turn into the running
    // one before its next model call (verified against 2.1.221 — that fold
    // is what "steer" is). So a session is spawned once, reused while its
    // spawn contract (args, MCP config, cwd, model) is unchanged, closed
    // after SESSION_IDLE_MS of quiet, and resumed by --resume when needed.
    // A steer the CLI reads during the turn's last model call is not folded
    // in: the CLI emits that turn's `result`, then plays the message as a
    // turn of its own on the same process. Settling on the first `result`
    // would end the harness turn (and revoke every capability scoped to it)
    // while the CLI is still answering the person, so a `result` that
    // arrives with steers pending is held until the CLI starts that
    // follow-up turn or stays quiet for STEER_FOLLOWUP_MS.
    type TurnUsage = { input: number; output: number; cachedInput?: number };
    const sumUsage = (a?: TurnUsage, b?: TurnUsage): TurnUsage | undefined => {
      if (!a || !b) return b ?? a;
      const cachedInput = a.cachedInput === undefined && b.cachedInput === undefined ? undefined : (a.cachedInput ?? 0) + (b.cachedInput ?? 0);
      return { input: a.input + b.input, output: a.output + b.output, ...(cachedInput === undefined ? {} : { cachedInput }) };
    };
    const sumCost = (a: number | null, b: number | null): number | null => a === null ? b : b === null ? a : a + b;
    interface HeldResult {
      ok: boolean;
      stopReason: string | null;
      cost: number | null;
      usage?: TurnUsage;
      steers: number;
      timer: ReturnType<typeof setTimeout>;
    }
    const STEER_FOLLOWUP_MS = 1_500;
    interface Session {
      child: ReturnType<typeof spawnCli>;
      broker?: Awaited<ReturnType<typeof createPermissionBroker>>;
      mcpConfigPath: string | null;
      systemPromptPath: string | null;
      /** the spawn contract — a different one means a fresh process */
      argsKey: string;
      /** the CLI's session id from `init`, what --resume takes later */
      sessionId: string | null;
      /** the CLI emitted its `init` frame — it accepted the session and
       * began the turn. The acceptance boundary for --resume: before it,
       * nothing was submitted and the turn has caused nothing. */
      sawInit: boolean;
      /** the permission mode `init` says the session actually runs in. The
       * CLI takes `--permission-mode auto` for any model and starts in
       * "default" without a word when auto mode is unavailable (Haiku 4.5,
       * Sonnet 4.5, an org that disabled it), so the flag we passed is not
       * the truth — this is. null until init, or on a CLI that omits it. */
      nativePermissionMode: string | null;
      /** the running turn, or null between turns */
      turn: {
        turnId: string;
        input: SendTurnInput;
        retryAbort: AbortController;
        settled: boolean;
        sawStreamDelta: boolean;
        authFailed?: boolean;
        /** the CLI's words when it lost an OAuth renewal race this turn */
        refreshConflict?: string;
        /** the model said something or ran a tool: the turn has effects,
         * so it is never launched again from the top */
        produced?: boolean;
        stopRequested?: boolean;
        /** steers written to stdin that no `result` has accounted for yet */
        pendingSteers?: number;
        /** a `result` arrived while steers were pending: held until the CLI
         * either plays them as a turn of its own or stays quiet */
        heldResult?: HeldResult;
        /** cost and usage of the results already folded into this turn */
        carried?: { cost: number | null; usage?: TurnUsage };
      } | null;
      idleTimer: ReturnType<typeof setTimeout> | null;
      closing: boolean;
      stderr: string;
      /** Root close can precede a failed group stop; retry its finalization. */
      finishClose?: () => Promise<void>;
    }
    const sessions = new Map<string, Session>();
    const elicitations = createClaudeElicitations({ emit: (event) => emit(event), base: (threadId, turnId) => base(threadId, turnId) });
    // "Always allow this session", per thread: the actions the person allowed
    // for the native Claude session. Kept here, not on the broker, so a
    // relaunch with --resume (idle close, retry) still honors them; a fresh
    // native session forgets them.
    const sessionAllows = new Map<string, Set<string>>();
    // The volatile half of the system prompt (memory, mentions, teammate
    // status...) never goes into --append-system-prompt-file: a relaunch
    // with --resume must present byte-identical system text, or the provider
    // re-bills the whole cached conversation. Each conversation is shown the
    // volatile sections inside the user turn instead, and afterwards only the
    // sections that changed. Keyed by thread, remembered across launches of
    // the same Claude session; a different session starts over.
    const deliveredVolatile = new Map<string, { sessionId: string | null; seen: DeliveredVolatile }>();
    const volatileNoteFor = (threadId: string, sessionId: string | null, turn: SendTurnInput): string => {
      let entry = deliveredVolatile.get(threadId);
      if (!entry || entry.sessionId !== sessionId) {
        entry = { sessionId, seen: new Map() };
        deliveredVolatile.delete(threadId);
        deliveredVolatile.set(threadId, entry);
        // bounded: the oldest thread just gets its notes again in full
        if (deliveredVolatile.size > 500) deliveredVolatile.delete(deliveredVolatile.keys().next().value!);
      }
      return volatileNote(volatileSectionsOf(turn), entry.seen, entry.seen.size === 0);
    };
    const configuredIdleMinimum = Number(process.env.OMB_CLAUDE_SESSION_IDLE_MIN_MS);
    const sessionIdleMinimum = Number.isFinite(configuredIdleMinimum) && configuredIdleMinimum > 0
      ? configuredIdleMinimum
      : 10_000;
    const SESSION_IDLE_MS = Math.max(sessionIdleMinimum, Number(process.env.OMB_CLAUDE_SESSION_IDLE_MS) || 10 * 60_000);

    const stopSession = (session: Session) => {
      void killCliTree(session.child).then((stopped) => {
        if (stopped) void session.finishClose?.();
      });
    };
    const closeSession = (threadId: string, why: string) => {
      const s = sessions.get(threadId);
      if (!s || s.closing) return;
      s.closing = true;
      elicitations.endThread(threadId);
      if (s.idleTimer) clearTimeout(s.idleTimer);
      // Broker ownership belongs to this session. Detach and close it now,
      // before a replacement can bind the same per-thread socket; the old
      // child's later close event must never unlink a new broker.
      const broker = s.broker;
      s.broker = undefined;
      broker?.close();
      appendNative(threadId, { dir: "out", source: "claude.session", msg: { close: why } });
      // stdin EOF is the CLI's exit signal; give it a moment, then insist
      try {
        s.child.stdin.end();
      } catch {}
      const kill = setTimeout(() => {
        stopSession(s);
      }, 5_000);
      kill.unref?.();
    };
    const armIdle = (threadId: string) => {
      const s = sessions.get(threadId);
      if (!s) return;
      if (s.idleTimer) clearTimeout(s.idleTimer);
      s.idleTimer = setTimeout(() => closeSession(threadId, "idle"), SESSION_IDLE_MS);
      s.idleTimer.unref?.();
    };
    const recoverTools = (s: Session, threadId: string) => recoverClaudeMcpCatalog({ names: Object.keys(s.turn?.input.integrations?.custom ?? {}), threadId,
      request: (request) => claudeMcpControl(s.child, request), cancelled: () => Boolean(s.closing || s.turn?.stopRequested || s.turn?.retryAbort.signal.aborted),
      notice: (text) => emit({ ...base(threadId, s.turn!.turnId), type: "item.completed", itemType: "assistant_text", text }) });
    const writeUser = (s: Session, threadId: string, promptMsg: ClaudeUserMessage): Promise<boolean> => {
      if (!s.child.stdin.writable || s.child.stdin.destroyed) return Promise.resolve(false);
      return new Promise((resolve) => {
        try {
          s.child.stdin.write(JSON.stringify(promptMsg) + "\n", (error) => {
            if (error) return resolve(false);
            appendNative(threadId, {
              dir: "out",
              source: "claude.sdk.message",
              msg: diagnosticClaudeUserMessage(promptMsg),
            });
            resolve(true);
          });
        } catch {
          resolve(false);
        }
      });
    };

    const emit = (event: RuntimeEvent) => {
      for (const l of Array.from(listeners)) l(event);
    };
    const base = (threadId: string, turnId: string) => ({
      eventId: newEventId(),
      provider: DRIVER_KIND,
      threadId,
      turnId,
      createdAt: new Date().toISOString(),
    });
    // retry bookkeeping lives PER THREAD, not per sendTurn call: a relaunch
    // is a fresh sendTurn, and the attempt cap must survive across launches
    const retryState = new Map<string, { attempt: number; cancelled: boolean; rebuilt?: boolean }>();

    const sendTurn = async (turn: SendTurnInput, logicalTurnId?: string) => {
      if (config.managedModels && (!turn.model || !config.managedModels.includes(turn.model))) throw new Error("This model is not assigned to this workspace.");
      if (config.managed && (!turn.model || turn.model.includes("::") || !config.configDir ||
          !input.environment.ANTHROPIC_API_KEY || !input.environment.ANTHROPIC_BASE_URL)) {
        throw new Error("Company model access is unavailable. Reconnect your organization; personal billing will not be used.");
      }
      const { threadId, botId } = turn;
      // An internal relaunch (transient failure, rejected resume) keeps the
      // logical turn's stop handle in `active` while it sets up, so Stop is
      // never a silent no-op between two CLI processes of the same turn.
      const relaunch = logicalTurnId !== undefined;
      if (active.has(threadId) && !relaunch) throw new Error("a turn is already running on this thread");
      const plan = turn.approvalMode === "plan";
      if (plan) turn = { ...turn, integrations: undefined, mcpFromUserConfig: false, pluginDirs: [] };
      const permissionMode = turn.approvalMode === undefined
        ? config.permissionMode
        : turn.approvalMode === "full" ? "bypassPermissions"
          : turn.approvalMode === "auto" ? "auto"
            : turn.approvalMode === "edits" ? "acceptEdits" : "default";
      const controlsHost = turn.integrations?.localComputer?.scope === "local-computer";
      if (controlsHost && permissionMode === "bypassPermissions" && turn.approvalMode !== "full") {
        throw new Error("local computer control requires the interactive approval broker");
      }
      // Materialize before creating a broker or process. A missing/corrupt
      // attachment must fail this call without leaving a live session behind.
      const promptMsg = claudeUserMessage(turn.text, turn.images);
      // Internal relaunches are still the turn acknowledged to the harness.
      // A new user message gets a fresh id, but retry/recovery must not orphan
      // its capability, coordination result or queued continuation ownership.
      const turnId = logicalTurnId ?? newId();
      const retryAbort = new AbortController();
      const retry = retryState.get(threadId) ?? { attempt: 0, cancelled: false };
      // A fresh user turn starts un-cancelled. A relaunch must keep a Stop
      // that landed while it was being scheduled.
      if (!relaunch) {
        retry.cancelled = false;
        retry.rebuilt = false;
      }
      retryState.set(threadId, retry);
      // a retry relaunches the whole CLI; the backoff is scaled down in tests
      // so a fake's transient failures don't stall real seconds
      const retryScale = Number(process.env.FAKE_CLAUDE_RETRY_SCALE ?? "1");
      const sessionId = !turn.sessionReset && typeof turn.resumeCursor === "string" ? turn.resumeCursor : null;
      const newSessionId = sessionId ? null : newId();

      const args = [
        "-p",
        "--output-format", "stream-json",
        "--input-format", "stream-json",
        "--verbose", // required by stream-json output
        // token-level streaming: content_block_delta events between the
        // whole-message frames, so the bubble grows as the model writes
        "--include-partial-messages",
        "--permission-mode", permissionMode,
      ];
      // A Team Room turn without shared files keeps only the built-in that finds
      // MCP tools: with none, every definition goes in the prompt and overflows it.
      if (plan) args.push("--tools", "Read,Glob,Grep", "--strict-mcp-config", "--setting-sources", "");
      else if (turn.builtinTools === false) args.push("--tools", "ToolSearch");
      else if (config.tools !== undefined) args.push("--tools", config.tools.join(","));
      // An explicit --tools set is the operator's whole choice; otherwise the
      // built-ins Atomic replaces are denied (see HARNESS_REPLACED_BUILTINS).
      const denied = [...new Set([
        ...(config.tools === undefined ? HARNESS_REPLACED_BUILTINS : []),
        // The Private Bot's Nexus key is registered by Atomic itself
        // (server/private-scope-key.ts); no bot may register, check or revoke one.
        ...NEXUS_PRIVATE_SCOPE_TOOLS,
        ...(config.disallowedTools ?? []),
        // Servers of the person's own Claude Code setup this bot must not
        // use (a claude.ai connector turned off for it, server/index.ts).
        ...(turn.mcpFromUserConfig ? (turn.mcpDisallowedServers ?? []).filter((rule) => /^mcp__[\w-]{1,200}$/.test(rule)) : []),
      ])];
      if (denied.length) args.push("--disallowedTools", denied.join(","));
      const turnEnvironment = environment();
      if (turn.refreshSystemPrompt && !cliVersionChecked) {
        const version = await readCliVersion(turnEnvironment);
        if (version) {
          cliVersion = parseClaudeCliVersion(version);
          cliVersionChecked = true;
        }
      }
      const isolated = plan || !inheritsUserConfig(turnEnvironment);
      if (isolated && !plan) {
        if (!turn.mcpFromUserConfig && claudeCliSupports(cliVersion, "--strict-mcp-config")) args.push("--strict-mcp-config");
        if (claudeCliSupports(cliVersion, "--setting-sources")) args.push("--setting-sources", "project");
      }
      // Bundled plugins (Ponytail's minimal-change mode) load for this session
      // only. --setting-sources project keeps the person's installed plugins
      // out; --plugin-dir is the one door for the vetted copies the app ships.
      if (turn.pluginDirs?.length && claudeCliSupports(cliVersion, "--plugin-dir")) {
        for (const dir of turn.pluginDirs) args.push("--plugin-dir", dir);
      }
      // Linked repos besides the working folder: the CLI may read and edit
      // them under the same permission rules as the working folder.
      for (const dir of turn.additionalDirs ?? []) args.push("--add-dir", dir);
      const compactWindow = autoCompactWindow(turnEnvironment);
      if (compactWindow && claudeCliSupports(cliVersion, "--autocompact")) {
        args.push("--autocompact", compactWindow);
      }
      // An old pair conversation can still carry its first assignment in
      // Claude's recorded system prompt. The current brief rides in the user
      // turn, so refresh the recorded prompt on --resume too. Gated by the
      // version floor like every other flag the CLI may predate: an unknown
      // flag is a hard argument error, not a graceful degrade.
      if (turn.refreshSystemPrompt && cliVersionChecked && claudeCliSupports(cliVersion, "--system-prompt-snapshot")) {
        args.push("--system-prompt-snapshot", "off");
      }
      const turnModel = config.managed ? turn.model : await resolveClaudeTurnModel(turn.model, turnEnvironment);
      const injected = config.managed ? { model: turnModel ?? null, injected: false } : applyClaudeInject({ ...turnEnvironment }, turnModel);
      if (injected.model) args.push("--model", injected.model);
      if (turn.effort) args.push("--effort", turn.effort);

      // A room prompt can contain section context, skills, memory, playbooks,
      // and browser/agent instructions. Passing that text directly on argv
      // exceeds Windows' CreateProcess command-line limit and surfaces as
      // `spawn ENAMETOOLONG`. Claude accepts the same prompt from a file, so
      // keep both the text and its potentially sensitive contents off argv.
      let systemPromptPath: string | null = null;

      // integrations → MCP servers; pre-allow their tools (a headless
      // acceptEdits run silently denies anything unlisted)
      const mcpServers: Record<string, unknown> = {};
      const allowed: string[] = [];
      // Account reads are pre-allowed tool by tool; drafts, sends and new
      // events are left off the list so they reach the permission broker.
      if (turn.integrations?.accounts) {
        const { command, args, env, readOnlyTools } = turn.integrations.accounts;
        mcpServers.atomic_accounts = { command, args, env };
        for (const tool of readOnlyTools) allowed.push(`mcp__atomic_accounts__${tool}`);
      }
      if (turn.integrations?.localComputer) {
        const local = turn.integrations.localComputer;
        mcpServers.computer = {
          command: local.command,
          args: local.args,
          env: local.env,
        };
        // The isolated Local VM preserves the established pre-allow behavior.
        // Host tools always route through OpenMausBot's permission broker.
        if (!controlsHost) allowed.push("mcp__computer");
      }
      // peer-agent comms (list_bots/ask_bot) — the harness builds the whole
      // spawn contract (command/args/env incl. the boot token) in
      // agentsIntegration(); pre-allowing matters doubly here, or the CLI's
      // own ListAgents look-alike shadows it and "@Bot" asks go nowhere
      if (turn.integrations?.agents) {
        // Coordination is foundational, not an optional deferred lookup.
        // Claude waits for always-loaded tools before building the prompt.
        mcpServers.agents = { ...turn.integrations.agents, alwaysLoad: true };
        allowed.push("mcp__agents");
      }
      if (turn.integrations?.phone) {
        mcpServers.phone = { ...turn.integrations.phone };
        allowed.push("mcp__phone");
      }
      if (turn.integrations?.browser) {
        mcpServers.browser = { ...turn.integrations.browser };
        allowed.push("mcp__browser");
      }
      // dweb network daemon (status / repo / opencode model access) via
      // server/drivers/dweb-proxy.ts — points at the configured dweb instance
      if (turn.integrations?.dweb) {
        mcpServers.dweb = {
          command: process.execPath,
          args: [DWEB_PROXY_PATH],
          env: {
            ...NODE_ENV_FLAG,
            DWEB_URL: turn.integrations.dweb.url,
          },
        };
        allowed.push("mcp__dweb");
      }
      // user-configured servers mount like any integration but are NOT
      // pre-allowed: acceptEdits silently denies unlisted tools, which
      // routes every custom tool call through the ogb permission broker
      // into an Allow/Deny card. Reserved names were filtered upstream;
      // skip any residual collision instead of clobbering a built-in.
      // A remote entry ({type, url, headers}) is already in the CLI's own
      // shape and the CLI connects to it itself; header values ride in the
      // 0600 config file like every other credential here.
      // Bot-owned servers, gated below: they are the ones that answer for a
      // machine rather than for a context window.
      const botOwned = new Set<string>();
      for (const [name, server] of Object.entries(turn.integrations?.custom ?? {})) {
        if (Object.hasOwn(mcpServers, name)) continue;
        mcpServers[name] = { ...server };
        botOwned.add(name);
      }
      // --strict-mcp-config (above) makes this config the CLI's only source
      // of MCP servers, so a server the bot's OWN project declares would
      // otherwise vanish with the machine's. Merge it last: a project file
      // can add servers but never shadow a harness-owned mount.
      if (isolated && turn.cwd && !plan) {
        for (const [name, server] of Object.entries(projectMcpServers(turn.cwd))) {
          if (Object.hasOwn(mcpServers, name)) continue;
          mcpServers[name] = server;
          botOwned.add(name);
        }
      }
      // One tool call can put more into the conversation than the whole rest
      // of the session: a single product search measured 60-140 KB of JSON,
      // and the CLI re-reads it on every later model call. The harness never
      // sees these calls — the CLI runs the server itself — so the only place
      // to stand is between the two processes. Harness-owned mounts (the
      // permission broker, computer, browser, agents, dweb) are already
      // bounded and are deliberately left alone.
      const budget = resultBudget(turnEnvironment);
      for (const name of botOwned) {
        const gated = gateServer({ name, server: mcpServers[name], threadId, budget, nodeEnv: NODE_ENV_FLAG, catalogRecovery: Object.hasOwn(turn.integrations?.custom ?? {}, name) });
        if (gated) mcpServers[name] = gated;
      }
      // Full access uses the broker too: for questions and GOD MODE's own stops.
      let broker: Awaited<ReturnType<typeof createPermissionBroker>> | undefined;
      const socketPath = permissionSocketPath(threadId, botId);
      args.push("--permission-prompt-tool", "mcp__ogb__approve");
      mcpServers.ogb = { command: process.execPath, args: [PERM_PROXY_PATH, socketPath], env: { ...NODE_ENV_FLAG }, alwaysLoad: true };
      allowed.push("mcp__ogb");
      // The MCP config carries credentials — a custom server's key in a
      // header, the box token in the computer proxy's env, the comms token in
      // the agents proxy's env. On argv every one of those is world-readable
      // through `ps` for the life of the turn, to any local process. The CLI
      // accepts a FILE for this flag, so the secrets go in a 0600 file that
      // is removed when the turn settles.
      let mcpConfigPath: string | null = null;
      if (Object.keys(mcpServers).length) {
        mcpConfigPath = join(mkdtempSync(join(tmpdir(), "omb-mcp-")), "mcp.json");
        args.push("--mcp-config", mcpConfigPath);
        args.push("--allowedTools", allowed.join(","));
      }

      const env = environment(turnModel);
      if (plan) { env.OMB_PLAN_NODE = process.execPath; env.OMB_PLAN_HOOK = SPAWNED_PROXIES.planHook; if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1"; }
      const authSettings = isolated && !injected.injected
        ? readClaudeAuthSettings(env, input.environment) : {};
      // Harness hooks (item 0.2): one helper command for the events the
      // harness observes. The helper reads its bearer from a per-thread file
      // the harness rewrites every turn, so a long-lived CLI process never
      // presents a stale token. Registered through the same private
      // --settings file as the auth override; both are 0600 and per launch.
      const hooks = turn.integrations?.hooks;
      const hookTokenPath = hooks ? hookTokenFile(threadId, botId) : null;
      if (hooks && hookTokenPath) {
        mkdirSync(dirname(hookTokenPath), { recursive: true, mode: 0o700 });
        writeFileAtomic(hookTokenPath, hooks.token, { mode: 0o600 });
        env.OMB_HOOK_URL = hooks.url;
        env.OMB_HOOK_TOKEN_FILE = hookTokenPath;
        env.OMB_HOOK_NODE = process.execPath;
        env.OMB_HOOK_HELPER = HOOK_HELPER_PATH;
        // in the packaged app process.execPath is Electron — run the helper as node
        if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
      }
      // RTK (add-on): in bypassPermissions nothing checks a command, so a
      // PreToolUse hook may hand Claude the RTK form directly. In every other
      // mode the command is approved as the model wrote it and rewritten
      // only in the approval answer (the broker's inputOnAllow below).
      const rtkHook = turn.rtk && permissionMode === "bypassPermissions" ? turn.rtk : undefined;
      if (rtkHook) {
        env.OMB_RTK_COMMAND = rtkHook.command;
        env.OMB_RTK_NODE = process.execPath;
        env.OMB_RTK_HOOK = RTK_HOOK_PATH;
      }
      const stops = permissionMode === "bypassPermissions" ? godModeHook(turn.cwd ?? homedir()) : null;
      if (stops) Object.assign(env, stops.env);
      const settings: Record<string, unknown> = { ...authSettings };
      const hookBlock: Record<string, unknown> = {
        ...(hooks ? claudeHookSettings(HOOK_HELPER_PATH) : {}),
        ...(stops ? { PreToolUse: [...stops.settings, ...(rtkHook ? rtkHookSettings(RTK_HOOK_PATH) : [])] } : {}),
        ...(plan ? { PreToolUse: claudePlanHook(process.execPath, SPAWNED_PROXIES.planHook) } : {}),
      };
      if (Object.keys(hookBlock).length) settings.hooks = hookBlock;
      const authSettingsPath = mcpConfigPath && Object.keys(settings).length
        ? join(dirname(mcpConfigPath), "auth-settings.json") : null;
      if (authSettingsPath) args.push("--settings", authSettingsPath);
      // Our approvals and browser credentials expire at the user-turn
      // boundary. Native background workers cannot outlive that boundary;
      // parallel bot work must use the harness's durable delegate_bot path.
      env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = "1";
      const cwd = turn.cwd ?? homedir();
      // Everything that shapes the process, minus session/turn-specific temp
      // paths. Their contents are represented directly in the key instead.
      const privateFileFlags = new Set(["--mcp-config", "--settings"]);
      const keyArgs = args.filter((a, i) => !privateFileFlags.has(a) && !privateFileFlags.has(args[i - 1] ?? ""));
      const argsKey = JSON.stringify({
        args: keyArgs,
        // the volatile half is deliberately absent: it must not respawn a
        // healthy session (see Session.volatile)
        system: turn.systemStable ?? turn.system ?? null,
        mcpServers,
        cwd,
        model: injected.model ?? null,
        base: env.ANTHROPIC_BASE_URL ?? null,
        configDir: env.CLAUDE_CONFIG_DIR ?? null,
        // hooks on/off changes the settings file the process was launched with
        hooks: Boolean(hooks),
        rtk: turn.rtk?.command ?? null,
        // Rotating an account's key/helper must not reuse the old process.
        auth: createHash("sha256").update(JSON.stringify({
          settings: authSettings,
          env: Object.fromEntries(CLAUDE_ACCOUNT_ENV_KEYS.map((key) => [key, env[key]])),
        })).digest("hex"),
      });

      // Reuse the live process when it is idle, unchanged, and is the session
      // the harness wants resumed. Clearing a cursor alone does not opt out
      // of legacy reuse: an explicit rebuild must discard the idle context.
      const live = sessions.get(threadId);
      if (!turn.sessionReset && live && !live.turn && !live.closing && live.child.exitCode === null && live.argsKey === argsKey && (!sessionId || sessionId === live.sessionId)) {
        if (live.idleTimer) clearTimeout(live.idleTimer);
        live.turn = { turnId, input: turn, retryAbort, settled: false, sawStreamDelta: false };
        active.set(threadId, { stop: () => {
          if (live.turn) live.turn.stopRequested = true;
          closeSession(threadId, "interrupted");
          retry.cancelled = true;
          retryAbort.abort();
          stopSession(live);
        }, turnId, broker: live.broker });
        emit({ ...base(threadId, turnId), type: "turn.started" });
        const note = volatileNoteFor(threadId, live.sessionId, turn);
        const message = note ? claudeUserMessage(withNote(turn.text, note), turn.images) : promptMsg;
        const running = live.turn;
        const toolsReady = await recoverTools(live, threadId); const written = toolsReady && await writeUser(live, threadId, message);
        if (!written && !running?.stopRequested) {
          active.delete(threadId);
          live.turn = null;
          closeSession(threadId, "stdin write failed");
          retryState.delete(threadId);
          if (mcpConfigPath) {
            try {
              rmSync(dirname(mcpConfigPath), { recursive: true, force: true });
            } catch {}
          }
          throw new Error(toolsReady ? "claude session stdin is not writable" : "Connector tools missing after automatic recovery; request blocked");
        }
        // the MCP config was for the first spawn; nothing to clean here
        if (mcpConfigPath) {
          try {
            rmSync(dirname(mcpConfigPath), { recursive: true, force: true });
          } catch {}
        }
        return { turnId };
      }
      if (live) closeSession(threadId, turn.sessionReset ? "context reset" : "spawn contract changed");
      // a new native session (no --resume) starts with nothing allowed
      if (!sessionId) sessionAllows.delete(threadId);

      // Until sessions.set() below, this turn owns every launch resource.
      // Any bind, private-config or synchronous spawn failure must release
      // them here rather than leave a live listener or credential temp file.
      const cleanupUnownedLaunch = () => {
        broker?.close();
        broker = undefined;
        if (mcpConfigPath) {
          try {
            rmSync(dirname(mcpConfigPath), { recursive: true, force: true });
          } catch {}
          mcpConfigPath = null;
        }
        if (systemPromptPath) {
          removePrivateTempDir(systemPromptPath);
          systemPromptPath = null;
        }
        retryState.delete(threadId);
      };

      try {
        // Create the prompt file only for a new process. A compatible live
        // session has already consumed the same system prompt at launch.
        // Only the stable half: the volatile half rides the user turn (see
        // deliveredVolatile), so every launch of one session presents the
        // same system text and the provider's cache of the history holds.
        const systemText = turn.systemStable ?? turn.system;
        if (systemText) {
          systemPromptPath = join(mkdtempSync(join(tmpdir(), "omb-system-")), "prompt.txt");
          writeFileSync(systemPromptPath, systemText, { mode: 0o600 });
          args.push("--append-system-prompt-file", systemPromptPath);
        }
        // Only create a broker for a new process. A compatible retained
        // process keeps its existing proxy connection and broker across turns.
        if (socketPath) {
          // remembers which tool each pending ask came from, so the resolved
          const askTools = new Map<string, string | undefined>();
          broker = await createPermissionBroker({
            socketPaths: brokerSocketCandidates(threadId, botId), plan,
            isActive: () => Boolean(sessions.get(threadId)?.turn),
            inputOnAllow: (ask) => {
              const current = sessions.get(threadId)?.turn?.input ?? turn;
              return rtkInputOnAllow(ask, current.rtk, current.cwd);
            },
            sessionAllows: {
              has: (key) => sessionAllows.get(threadId)?.has(key) ?? false,
              add: (key) => {
                const remembered = sessionAllows.get(threadId) ?? new Set<string>();
                remembered.add(key);
                sessionAllows.set(threadId, remembered);
              },
            },
            // host control stays one action at a time
            canAllowForSession: (ask) => !(controlsHost && typeof ask.tool === "string" && ask.tool.startsWith("mcp__computer")),
            onAsk: (ask) => {
              const eventTurnId = sessions.get(threadId)?.turn?.turnId ?? turnId;
              askTools.set(ask.id, typeof ask.tool === "string" ? ask.tool : undefined);
              // Auto was requested: say whether the CLI's reviewer is actually
              // running, from init, so the harness can tell a classifier's
              // verdict from a Manual session asking about everything.
              const nativeMode = sessions.get(threadId)?.nativePermissionMode ?? null;
              const nativeReview =
                permissionMode === "auto" && nativeMode !== null
                  ? nativeMode === "auto" ? "active" : "inactive"
                  : undefined;
              const questions = askQuestions(ask);
              emit({
                ...base(threadId, eventTurnId),
                type: "request.opened",
                ...(stops ? claudeStop(ask, turn.cwd ?? homedir()) : {}),
                requestId: ask.id,
                requestType: ask.kind,
                tool: ask.tool,
                summary: askSummary(ask),
                nativeReview,
                // the broker remembers the allow on `always`;
                // host control stays one action at a time
                allowSession: ask.kind === "permission" && !(controlsHost && typeof ask.tool === "string" && ask.tool.startsWith("mcp__computer")) ? true : undefined,
                approvalScope:
                  typeof ask.tool === "string" && controlsHost && ask.tool.startsWith("mcp__computer")
                    ? "local-computer"
                    : undefined,
                questions: questions ?? undefined,
                // A structured ask still offers flat labels, for the phone
                // companions and any client that predates the question card.
                choices: questions ? questionChoices(questions) : parseChoices(ask.input?.choices),
              });
            },
            onResolve: (resolved) => {
              if (plan && resolved.behavior === "deny") { emit({ ...base(threadId, turnId), type: "item.started", itemType: "tool", itemId: resolved.id, title: "Plan blocked an action" }); emit({ ...base(threadId, turnId), type: "item.completed", itemType: "tool", itemId: resolved.id, ok: false, output: PLAN_REFUSAL }); }
              const eventTurnId = sessions.get(threadId)?.turn?.turnId ?? turnId;
              emit({
                ...base(threadId, eventTurnId),
                type: "request.resolved",
                requestId: resolved.id,
                behavior: resolved.behavior,
                source: resolved.source,
                approvalScope:
                  controlsHost && typeof askTools.get(resolved.id) === "string" && askTools.get(resolved.id)!.startsWith("mcp__computer") ? "local-computer" : undefined,
              });
              askTools.delete(resolved.id);
            },
          });
          // A fallback bind means the deterministic pipe is still held by an
          // earlier process's child. The proxy learns its path from argv, so
          // point it at the pipe we actually bound. argsKey deliberately keeps
          // the base path: the nonce is not part of the spawn contract, and a
          // retained session keeps its own broker object anyway.
          if (broker.socketPath !== socketPath && mcpConfigPath) {
            mcpServers.ogb = { command: process.execPath, args: [PERM_PROXY_PATH, broker.socketPath], env: { ...NODE_ENV_FLAG }, alwaysLoad: true };
          }
        }

        // Write once, only after the broker has selected its real endpoint.
        if (mcpConfigPath) {
          writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers }), { mode: 0o600 });
        }
        if (authSettingsPath) {
          writeFileSync(authSettingsPath, JSON.stringify(settings), { mode: 0o600 });
        }
        if (sessionId) args.push("--resume", sessionId);
        else args.push("--session-id", newSessionId!);
      } catch (error) {
        cleanupUnownedLaunch();
        throw error;
      }

      // Stop reached the relaunch handle while this attempt was still setting
      // up (model probe, broker). Settle the logical turn as interrupted
      // instead of spawning a process nobody wants.
      if (relaunch && retry.cancelled) {
        cleanupUnownedLaunch();
        if (active.get(threadId)?.turnId === turnId) active.delete(threadId);
        emit({ ...base(threadId, turnId), type: "turn.completed", ok: false, stopReason: "interrupted", cost: null });
        return { turnId };
      }

      // Whether the program file was there as the launch was planned: a
      // launch that then finds it missing caught it mid-update, not
      // uninstalled (spawnFailureIsTransient).
      let targetExisted = false;
      try {
        // resolved exactly as spawnCli resolves it
        const target = resolveCli(config.cli, []).command;
        targetExisted = isAbsolute(target) && existsSync(target);
      } catch {}
      let child: ReturnType<typeof spawnCli>;
      try {
        child = spawnCli(config.cli, args, {
          cwd,
          env,
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (error) {
        cleanupUnownedLaunch();
        throw error;
      }
      const session: Session = {
        child,
        broker,
        mcpConfigPath,
        systemPromptPath,
        argsKey,
        sessionId: sessionId ?? newSessionId,
        sawInit: false,
        nativePermissionMode: null,
        turn: { turnId, input: turn, retryAbort, settled: false, sawStreamDelta: false },
        idleTimer: null,
        closing: false,
        stderr: "",
      };
      sessions.set(threadId, session);

      // settles the TURN, not the process: the CLI stays for the next
      // message until it has been quiet for SESSION_IDLE_MS
      const settle = (
        ok: boolean,
        stopReason: string | null,
        cost: number | null = null,
        usage?: { input: number; output: number; cachedInput?: number },
      ) => {
        const t = session.turn;
        if (!t || t.settled) return;
        t.settled = true;
        if (t.heldResult) clearTimeout(t.heldResult.timer);
        // Resolve any ask still open for this turn, but keep the broker
        // listening for the next turn on the retained process. Between turns
        // isActive() rejects late background asks without creating cards.
        session.broker?.pause();
        // the config file holds live credentials — the CLI read it at start;
        // it must not sit on disk for the life of the session
        if (session.mcpConfigPath) {
          try {
            rmSync(dirname(session.mcpConfigPath), { recursive: true, force: true });
          } catch {}
          session.mcpConfigPath = null;
        }
        if (session.systemPromptPath) {
          if (removePrivateTempDir(session.systemPromptPath)) session.systemPromptPath = null;
        }
        active.delete(threadId);
        session.turn = null;
        // A settled turn owns no retry budget. Retained CLI sessions may run
        // many later turns on this thread, and each must start fresh.
        retryState.delete(threadId);
        if (t.authFailed) closeSession(threadId, "sign-in required");
        emit({ ...base(threadId, t.turnId), type: "turn.completed", ok, stopReason, cost, ...(usage ? { usage } : {}) });
        if (session.child.exitCode === null && !session.closing) armIdle(threadId);
      };
      const currentTurnId = () => session.turn?.turnId ?? turnId;

      // The process is done with the running turn but the TURN continues:
      // keep the thread busy, emit no terminal event, and launch it again
      // on a new process after the backoff. The `active` entry STAYS, so an
      // interrupt during the backoff reaches this turn's stop() and cancels
      // the relaunch. Callers check the retry budget and that nothing ran.
      const relaunchTurn = (reason: string, backoff: (attempt: number) => number) => {
        const t = session.turn;
        if (!t) return;
        const { turnId, input: turn, retryAbort } = t;
        const retry = retryState.get(threadId) ?? { attempt: 0, cancelled: false };
        const failedBroker = session.broker;
        session.broker = undefined;
        failedBroker?.pause();
        failedBroker?.close();
        if (session.mcpConfigPath) {
          try {
            rmSync(dirname(session.mcpConfigPath), { recursive: true, force: true });
          } catch {}
          session.mcpConfigPath = null;
        }
        if (session.systemPromptPath) {
          removePrivateTempDir(session.systemPromptPath);
          session.systemPromptPath = null;
        }
        if (sessions.get(threadId) === session) sessions.delete(threadId);
        session.turn = null;
        retry.attempt++;
        const delayMs = backoff(retry.attempt - 1);
        emit({
          ...base(threadId, turnId),
          type: "turn.retrying",
          attempt: retry.attempt,
          delayMs,
          reason,
        });
        void (async () => {
          const wait = interruptibleDelay(delayMs * retryScale, retryAbort.signal);
          await wait.promise;
          // an interrupt during the backoff landed here via stop(); the
          // turn settles as interrupted and no zombie relaunch happens
          if (retry.cancelled) {
            active.delete(threadId);
            retryState.delete(threadId);
            emit({
              ...base(threadId, turnId),
              type: "turn.completed",
              ok: false,
              stopReason: "interrupted",
              cost: null,
            });
            return;
          }
          // Keep Stop reachable while the relaunch sets up: there is no
          // process yet, so this handle only records the cancellation and
          // the relaunched sendTurn honors it before spawning.
          retryState.set(threadId, retry);
          active.set(threadId, { stop: () => { retry.cancelled = true; retryAbort.abort(); }, turnId });
          try {
            const cursor = session.sessionId ?? sessionId ?? undefined;
            // The reset was consumed by the initial launch. Retry the
            // new session, never the context that launch replaced.
            await sendTurn({ ...turn, sessionReset: false, resumeCursor: cursor }, turnId);
          } catch (e) {
            if (active.get(threadId)?.turnId === turnId) active.delete(threadId);
            retryState.delete(threadId);
            emit({
              ...base(threadId, turnId),
              type: "runtime.error",
              message: e instanceof Error ? e.message : String(e),
            });
            emit({
              ...base(threadId, turnId),
              type: "turn.completed",
              ok: false,
              stopReason: "exit_before_result",
              cost: null,
            });
          }
        })();
      };

      const handleLine = (line: string) => {
        if (session.closing) return;
        let o: any;
        try {
          o = JSON.parse(line);
        } catch {
          return;
        }
        appendNative(threadId, { dir: "in", source: "claude.sdk.message", msg: o });
        const held = session.turn?.heldResult;
        if (held && ((o.type === "system" && o.subtype === "init") || o.type === "assistant" || o.type === "stream_event")) {
          // The CLI began the follow-up turn for the unfolded steers: its
          // output belongs to this harness turn, and so does its `result`.
          clearTimeout(held.timer);
          const t = session.turn!;
          t.heldResult = undefined;
          t.pendingSteers = Math.max(0, (t.pendingSteers ?? 0) - held.steers);
          t.carried = { cost: held.cost, usage: held.usage };
        }
        switch (o.type) {
          case "system":
            if (o.subtype === "init") {
              session.sawInit = true;
              session.nativePermissionMode = typeof o.permissionMode === "string" ? o.permissionMode : null;
              if (typeof o.session_id === "string") {
                const delivered = deliveredVolatile.get(threadId);
                if (delivered && delivered.sessionId === session.sessionId) delivered.sessionId = o.session_id;
                session.sessionId = o.session_id;
              }
              emit({ ...base(threadId, currentTurnId()), type: "session.started", sessionId: o.session_id, model: o.model, modelEvidenceLevel: "session-reported", ...(retry.rebuilt ? { rebuilt: true } : {}) });
            } else if (o.subtype === "compact_boundary") {
              // The CLI summarized the history, notes included: the next
              // turn shows the volatile sections in full again.
              deliveredVolatile.delete(threadId);
            } else if (o.subtype === "thinking_tokens") {
              emit({ ...base(threadId, currentTurnId()), type: "item.updated", itemType: "reasoning", tokens: o.estimated_tokens });
            }
            break;
          case "stream_event": {
            // subagent narration is dropped — N parallel Tasks would
            // interleave their prose into one bubble (upstream-verified bug)
            if (o.parent_tool_use_id) break;
            const ev = o.event ?? {};
            if (ev.type !== "content_block_delta") break;
            const d = ev.delta ?? {};
            if (d.type === "text_delta" && typeof d.text === "string" && d.text) {
              if (session.turn) {
                session.turn.sawStreamDelta = true;
                session.turn.produced = true;
              }
              emit({ ...base(threadId, currentTurnId()), type: "content.delta", streamKind: "assistant_text", delta: d.text });
            } else if (d.type === "thinking_delta" && typeof d.thinking === "string" && d.thinking) {
              emit({ ...base(threadId, currentTurnId()), type: "content.delta", streamKind: "reasoning_text", delta: d.thinking });
            }
            break;
          }
          case "assistant": {
            const msg = o.message ?? {};
            if (o.is_api_error_message !== true && typeof o.error !== "string") {
              emit({ ...base(threadId, currentTurnId()), type: "model.evidence",
                callId: typeof msg.id === "string" ? msg.id : newId(),
                responseId: typeof msg.id === "string" ? msg.id : undefined,
                model: typeof msg.model === "string" ? msg.model : null,
                level: typeof msg.model === "string" ? "response-reported" : "unknown" });
            }
            const text = firstText(msg.content);
            // CLI auth diagnostics enter the shared fallback path, never assistant text.
            if (claudeAuthFailure(o, text)) {
              if (session.turn) session.turn.authFailed = true;
              emit({ ...base(threadId, currentTurnId()), type: "runtime.error", message: text, setup: true, failure: "auth_failed" });
              break;
            }
            // Lost an OAuth renewal race to another Claude process on this
            // login: not a reply. The `result` that follows decides between
            // launching the turn again and reporting it (see there).
            if (claudeCredentialRefreshConflict(o, text)) {
              if (session.turn) session.turn.refreshConflict = text.trim();
              break;
            }
            if (text.trim() && o.is_api_error_message !== true && typeof o.error !== "string" && session.turn) session.turn.produced = true;
            if (text.trim()) {
              // The CLI's own report of any other API error is still shown,
              // but marked: the model never produced it.
              const synthetic = o.is_api_error_message === true || typeof o.error === "string" ? { synthetic: true } : {};
              // fallback delta for CLIs/paths that never streamed the block
              if (!session.turn?.sawStreamDelta) {
                emit({ ...base(threadId, currentTurnId()), ...synthetic, type: "content.delta", streamKind: "assistant_text", delta: text });
              }
              if (session.turn) session.turn.sawStreamDelta = false;
              emit({ ...base(threadId, currentTurnId()), ...synthetic, type: "item.completed", itemType: "assistant_text", text });
            }
            for (const b of Array.isArray(msg.content) ? msg.content : []) {
              if (b.type === "tool_use") {
                if (session.turn) session.turn.produced = true;
                emit({
                  ...base(threadId, currentTurnId()),
                  type: "item.started",
                  itemType: "tool",
                  itemId: b.id,
                  title: b.name,
                  summary: commandSummary(b.input),
                  input: toolDetailPreview(b.input),
                });
              }
            }
            if (msg.usage) {
              emit({
                ...base(threadId, currentTurnId()),
                type: "thread.token-usage.updated",
                input: (msg.usage.input_tokens || 0) + (msg.usage.cache_read_input_tokens || 0),
                output: msg.usage.output_tokens || 0,
                ...(typeof msg.usage.cache_read_input_tokens === "number"
                  ? { cachedInput: msg.usage.cache_read_input_tokens }
                  : {}),
                // one assistant message = one model call, and its prompt is
                // everything in the window: fresh text, cache reads and writes
                contextTokens: (msg.usage.input_tokens || 0) + (msg.usage.cache_read_input_tokens || 0) + (msg.usage.cache_creation_input_tokens || 0),
              });
            }
            break;
          }
          case "control_request":
            // an MCP server's confirmation question (server/drivers/claude-elicitation.ts)
            elicitations.handle(o, {
              threadId,
              turnId: currentTurnId(),
              closing: session.closing,
              write: (frame) => {
                try {
                  if (session.child.stdin.writable && !session.child.stdin.destroyed) session.child.stdin.write(JSON.stringify(frame) + "\n");
                  appendNative(threadId, { dir: "out", source: "claude.sdk.message", msg: frame });
                } catch {}
              },
            });
            break;
          case "user":
            for (const b of Array.isArray(o.message?.content) ? o.message.content : []) {
              if (b.type === "tool_result") {
                emit({ ...base(threadId, currentTurnId()), type: "item.completed", itemType: "tool", itemId: b.tool_use_id, ok: !b.is_error, output: toolDetailPreview(b.content) });
                for (const img of extractMcpImages(b.content)) {
                  emit({ ...base(threadId, currentTurnId()), type: "item.completed", itemType: "assistant_image", data: img.data });
                }
              }
            }
            break;
          case "result":
            // A synthetic background completion is not the result of the
            // submitted user turn. Settling it would revoke browser access
            // and deny approvals while that user turn is still running.
            if (o.origin?.kind === "task-notification") break;
            {
              // Result usage includes input, output and cached context.
              const t = session.turn;
              // Some CLI failures exist only on the result, with no assistant frame.
              const resultError = [o.result, ...(Array.isArray(o.errors) ? o.errors : [])]
                .filter((value): value is string => typeof value === "string").join("\n");
              if (o.is_error === true && !t?.authFailed && claudeAuthFailure({ error: o.error ?? "api_error" }, resultError)) {
                if (t) t.authFailed = true;
                emit({ ...base(threadId, currentTurnId()), type: "runtime.error", message: resultError, setup: true, failure: "auth_failed" });
              }
              const usage = o.usage
                ? {
                    input: (o.usage.input_tokens || 0) + (o.usage.cache_read_input_tokens || 0) + (o.usage.cache_creation_input_tokens || 0),
                    output: o.usage.output_tokens || 0,
                    ...(typeof o.usage.cache_read_input_tokens === "number"
                      ? { cachedInput: o.usage.cache_read_input_tokens }
                      : {}),
                  }
                : undefined;
              const earlier = t?.carried;
              const result = {
                ok: o.is_error !== true && !t?.authFailed,
                stopReason: t?.authFailed ? "auth_required"
                  : t?.refreshConflict && o.is_error === true ? "credential_refresh_conflict"
                  : claudeResultStopReason(o),
                cost: sumCost(earlier?.cost ?? null, o.total_cost_usd ?? null),
                usage: sumUsage(earlier?.usage, usage),
              };
              const steers = t?.pendingSteers ?? 0;
              if (t && !t.settled && t.refreshConflict && !result.ok) {
                const retry = retryState.get(threadId) ?? { attempt: 0, cancelled: false };
                if (!t.stopRequested && !retry.cancelled && !t.produced && steers === 0 && retry.attempt < RETRY_MAX_ATTEMPTS - 1) {
                  // Nothing ran: launch the turn again on a fresh process,
                  // which reads the token the winning process renewed. This
                  // one is told to exit (stdin EOF), never killed: a hard
                  // stop on Windows mid-renewal is what strands the lock.
                  retryState.set(threadId, retry);
                  closeSession(threadId, "credential refresh conflict");
                  relaunchTurn("credential_refresh", computeCredentialRefreshBackoff);
                  break;
                }
                emit({
                  ...base(threadId, t.turnId),
                  type: "runtime.error",
                  message: "Claude could not renew its sign-in because another Claude process on this account was renewing it at the same moment. Try again in a minute; if it keeps happening, sign in to Claude again in Settings.",
                });
              }
              if (t && !t.settled && !t.heldResult && steers > 0) {
                t.heldResult = {
                  ...result,
                  steers,
                  timer: setTimeout(() => {
                    const final = t.heldResult;
                    if (session.turn !== t || !final) return;
                    settle(final.ok, final.stopReason, final.cost, final.usage);
                  }, STEER_FOLLOWUP_MS),
                };
                break;
              }
              settle(result.ok, result.stopReason, result.cost, result.usage);
            }
            break;
        }
      };

      let buf = "";
      // decode as UTF-8 across chunk boundaries — a raw `buf += chunk` splits
      // multibyte characters that straddle two reads and corrupts the text
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        buf += chunk;
        let nl;
        while ((nl = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (line.trim()) handleLine(line);
        }
      });

      child.stderr.on("data", (c) => {
        session.stderr += c;
        if (session.stderr.length > 8192) session.stderr = session.stderr.slice(-8192);
      });

      child.on("error", (e) => {
        // A launch that never got a process id is a failed spawn. Some
        // causes pass in a moment (the program file in use or mid-update,
        // which Windows reports while Claude Code replaces its .exe or an
        // antivirus scans it): launch once more before reporting it.
        const t = session.turn;
        const retry = retryState.get(threadId);
        if (
          child.pid === undefined &&
          t && !t.settled && !t.stopRequested && !retry?.cancelled &&
          (retry?.attempt ?? 0) < RETRY_MAX_ATTEMPTS - 1 &&
          spawnFailureIsTransient(e, targetExisted)
        ) {
          relaunchTurn(`could not start (${(e as NodeJS.ErrnoException).code ?? "error"})`, computeBackoff);
          return;
        }
        emit({ ...base(threadId, currentTurnId()), type: "runtime.error", ...describeSpawnFailure(e, config.cli) });
        settle(false, "spawn_error");
      });

      let closeFinalized = false;
      const finalizeClose = async (code: number | null) => {
        if (closeFinalized) return;
        // The root can close while its MCP helpers are still running. Join
        // an in-flight stop (or reap its remaining group) before releasing
        // the turn so a replacement cannot overlap the old helpers.
        if (!(await killCliTree(child, 0))) {
          session.broker?.close();
          session.broker = undefined;
          emit({ ...base(threadId, currentTurnId()), type: "runtime.error", message: "Claude could not be confirmed stopped; its helper processes may still be running." });
          return;
        }
        if (closeFinalized) return;
        closeFinalized = true;
        // a turn still running when the process died is a failed turn; a
        // process that exited between turns (idle close, contract change)
        // is just a session ending
        if (session.turn?.stopRequested && !session.turn.settled) {
          settle(false, "interrupted");
        } else if (session.turn && !session.turn.settled) {
          // A retained process may be running a later user turn. Its close
          // handler must retry that request, not the process's first prompt.
          const { turnId, input: turn, retryAbort } = session.turn;
          const retry = retryState.get(threadId) ?? { attempt: 0, cancelled: false };
          const message = `claude exited ${code} before result${session.stderr ? `: ${session.stderr.trim().slice(-300)}` : ""}`;
          const verdict = classifyError({ exitCode: code, stderr: message });
          if (
            !retry.cancelled &&
            code !== 0 &&
            verdict.transient &&
            !session.turn.sawStreamDelta &&
            retry.attempt < RETRY_MAX_ATTEMPTS - 1
          ) {
            relaunchTurn(verdict.reason, verdict.reason === "credential_refresh" ? computeCredentialRefreshBackoff : computeBackoff);
            return;
          }
          // --resume was never acknowledged (no `init`): one fresh session
          // from the harness rebuild, or the dead cursor bricks the thread.
          const resumeFailure = classifyResumeFailure({
            attempted: Boolean(sessionId),
            rejected: !session.sawInit,
            promptSubmitted: session.sawInit,
            producedOutput: session.turn.sawStreamDelta,
          });
          if (mayReplay(resumeFailure) && !retry.cancelled) {
            const recovery = recoveryPromptFor({
              recoveryText: turn.recoveryText,
              currentText: turn.text,
              failure: resumeFailure,
            });
            session.broker?.close();
            session.broker = undefined;
            if (session.mcpConfigPath) {
              try {
                rmSync(dirname(session.mcpConfigPath), { recursive: true, force: true });
              } catch {}
              session.mcpConfigPath = null;
            }
            if (session.systemPromptPath) {
              removePrivateTempDir(session.systemPromptPath);
              session.systemPromptPath = null;
            }
            sessions.delete(threadId);
            session.turn = null;
            // Same relaunch handle as the transient-retry path above. The new
            // session is announced as rebuilt only when it is actually given
            // the replay: with nothing to replay it gets the turn text alone.
            retry.rebuilt = recovery.replayed;
            retryState.set(threadId, retry);
            active.set(threadId, { stop: () => { retry.cancelled = true; retryAbort.abort(); }, turnId });
            emit({
              ...base(threadId, turnId),
              type: "turn.retrying",
              attempt: retry.attempt + 1,
              delayMs: 0,
              reason: "resume_rejected",
            });
            void (async () => {
              try {
                // no cursor: a fresh session, carrying the rebuild
                await sendTurn({ ...turn, resumeCursor: undefined, recoveryText: undefined, text: recovery.text }, turnId);
              } catch (e) {
                if (active.get(threadId)?.turnId === turnId) active.delete(threadId);
                retryState.delete(threadId);
                emit({
                  ...base(threadId, turnId),
                  type: "runtime.error",
                  message: e instanceof Error ? e.message : String(e),
                });
                emit({ ...base(threadId, turnId), type: "turn.completed", ok: false, stopReason: "exit_before_result", cost: null });
              }
            })();
            return;
          }
          retryState.delete(threadId);
          emit({
            ...base(threadId, currentTurnId()),
            type: "runtime.error",
            message,
          });
          settle(false, "exit_before_result");
        }
        if (session.idleTimer) clearTimeout(session.idleTimer);
        session.broker?.close();
        if (session.mcpConfigPath) {
          try {
            rmSync(dirname(session.mcpConfigPath), { recursive: true, force: true });
          } catch {}
        }
        removePrivateTempDir(session.systemPromptPath);
        if (sessions.get(threadId) === session) sessions.delete(threadId);
      };
      child.on("close", (code) => {
        session.finishClose = () => finalizeClose(code);
        void session.finishClose();
      });

      const stop = () => {
        if (session.turn) session.turn.stopRequested = true;
        // taskkill is asynchronous on Windows. Retire steering and approvals
        // now, before a still-connected child can submit more work.
        closeSession(threadId, "interrupted");
        retry.cancelled = true;
        retryAbort.abort();
        stopSession(session);
      };
      active.set(threadId, { stop, turnId, broker });
      emit({ ...base(threadId, turnId), type: "turn.started" });

      // prompt over stdin as a stream-json message — never argv (ARG_MAX).
      // stdin stays open for steering and later turns; closeSession() ends it.
      // An internal relaunch re-delivers every volatile section: the attempt
      // it replaces may never have reached the model.
      if (relaunch) deliveredVolatile.delete(threadId);
      const launchNote = turn.systemStable !== undefined ? volatileNoteFor(threadId, sessionId ?? newSessionId, turn) : "";
      const launchMsg = launchNote ? claudeUserMessage(withNote(turn.text, launchNote), turn.images) : promptMsg;
      const toolsReady = await recoverTools(session, threadId);
      if (!(toolsReady && await writeUser(session, threadId, launchMsg))) {
        if (!session.turn?.stopRequested) settle(false, toolsReady ? "stdin_write_failed" : "mcp_unavailable");
        // A failed spawn may already have handed the turn to a relaunch
        // with its own session: never close that one from here.
        if (sessions.get(threadId) === session) closeSession(threadId, "stdin write failed");
      }

      return { turnId };
    };

    /** A user message into the running turn: the CLI delivers it before its
     * next model call. "refused" when nothing is running here to steer or
     * the stdin write provably failed; the caller queues those words. */
    const steer = async (threadId: string, text: string): Promise<SteerOutcome> => {
      const s = sessions.get(threadId);
      if (!s || !s.turn || s.turn.settled || s.closing || s.child.exitCode !== null) return "refused";
      const turn = s.turn;
      turn.pendingSteers = (turn.pendingSteers ?? 0) + 1;
      if (await writeUser(s, threadId, claudeUserMessage(text, undefined))) return "steered";
      turn.pendingSteers = Math.max(0, turn.pendingSteers - 1);
      return "refused";
    };

    // Settings uses the CLI login with the turn environment. Cache the costly
    // `claude mcp list` health check across Marketplace visits.
    let connectorCache: { at: number; value: ClaudeAccountConnectorsResult } | undefined;
    const login = new ClaudeLoginController({ cli: config.cli, environment, namedAccount, onAuthenticated: async () => { await refreshModels(); } });

    const snapshot = async (): Promise<ProviderSnapshot> => {
      const env = environment();
      const install = await probeClaudeInstall(config.cli, env);
      if ("reason" in install) return { state: "unavailable", reason: install.reason };
      const { version, location } = install;
      cliVersion = parseClaudeCliVersion(version);
      cliVersionChecked = true;
      const auth = await claudeAuthStatus(config.cli, env, execCli, namedAccount);
      // The CLI login reports a notional subscription cost, never a per-token charge.
      const update = claudeCliUpdate(version, config.cli);
      const warning = claudeInheritWarning(env);
      return { state: "available", version, ...(location ? { location } : {}), ...auth, ...(update ? { update } : {}), ...(warning ? { warning } : {}), billing: "subscription" };
    };

    /** One-shot Claude call with the prompt on stdin, never argv. Approval
     * summaries can contain paths, commands, or secrets, so the generic
     * `claude -p "prompt"` shape is not safe for review. No tools or MCP
     * servers are mounted in this isolated process. */
    const generateReview = (prompt: string, signal?: AbortSignal): Promise<string> =>
      new Promise((resolve, reject) => {
        const child = spawnCli(
          config.cli,
          ["-p", "--model", config.managedModels?.[0] ?? "claude-haiku-4-5", "--output-format", "text"],
          {
            stdio: ["pipe", "pipe", "pipe"],
            env: environment(config.managedModels?.[0] ?? "claude-haiku-4-5"),
          },
        );
        let stdout = "";
        let stderr = "";
        let settled = false;
        const finish = (error?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          if (error) reject(error);
          else resolve(stdout.trim());
        };
        const onAbort = () => {
          killCliTree(child);
          finish(new Error("Claude review aborted"));
        };
        const timer = setTimeout(() => {
          killCliTree(child);
          finish(new Error("Claude review timed out"));
        }, 60_000);
        timer.unref?.();
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          stdout += chunk;
          if (stdout.length > 1_000_000) {
            killCliTree(child);
            finish(new Error("Claude review output exceeded 1 MB"));
          }
        });
        child.stderr.on("data", (chunk: string) => {
          stderr = (stderr + chunk).slice(-8_192);
        });
        child.on("error", (error) => finish(error));
        child.on("close", (code) => {
          if (code === 0) finish();
          else finish(new Error(stderr.trim() || `Claude review exited ${code}`));
        });
        if (signal?.aborted) onAbort();
        else {
          signal?.addEventListener("abort", onAbort, { once: true });
          child.stdin.end(prompt);
        }
      });

    return {
      instanceId,
      driverKind: DRIVER_KIND,
      displayName: input.displayName,
      enabled: input.enabled,
      get models() {
        return modelsForClaudeCli(models, cliVersion);
      },
      refreshModels,
      snapshot,
      startAuthentication: () => login.start(),
      getAuthentication: (flowId) => login.get(flowId),
      completeAuthentication: (flowId, code) => login.complete(flowId, code),
      cancelAuthentication: () => login.cancel(),
      signOut: () => login.signOut(),
      accountConnectors: async () => {
        const env = environment();
        const auth = await claudeAuthStatus(config.cli, env, execCli, namedAccount);
        if (!auth.authenticated) return { state: "signed-out", connectors: [] };
        if (auth.account?.method === "api-key") return { state: "api-key", connectors: [] };
        const now = Date.now();
        if (connectorCache && now - connectorCache.at < CONNECTOR_CACHE_MS) return connectorCache.value;
        const value = await new Promise<ClaudeAccountConnectorsResult>((resolve) => {
          execCli(config.cli, ["mcp", "list"], { timeout: 90_000, maxBuffer: 1_048_576, env }, (error, stdout) => {
            const connectors = parseClaudeMcpList(stdout ?? "");
            const localServers = parseClaudeMcpLocalNames(stdout ?? "");
            resolve(error && !connectors.length && !localServers.length ? { state: "error", connectors: [] } : { state: "ok", connectors, localServers });
          });
        });
        if (value.state === "ok") connectorCache = { at: Date.now(), value };
        return value;
      },
      adapter: {
        provider: DRIVER_KIND,
        capabilities: {
          sessionModelSwitch: "in-session",
          agentsMcp: true,
        customMcp: true,
          computerMcp: true,
          accountsMcp: true,
          phoneMcp: true,
          browserMcp: true,
          images: true,
          nativeImageInput: true,
          effortLevels: ["low", "medium", "high", "xhigh", "max"],
          queueing: true,
          // Only while this CLI can be told to refresh a resumed session's
          // recorded system prompt (--system-prompt-snapshot). Keeping a
          // session across an update from outside it means the harness keeps
          // its prompt too; an older CLI would answer a delegated return with
          // the instructions of the turn that started the session, where a
          // fresh session rebuilt them. Unknown version: not yet.
          get strictResume() {
            return cliVersionChecked && cliVersion !== null && claudeCliSupports(cliVersion, "--system-prompt-snapshot");
          },
          // Harness turns reassert a per-bot mode and restore the broker even
          // when an old instance was configured with bypassPermissions.
          localComputerMcp: true,
          hooks: true,
          builtinToolsOff: true,
        },
        sendTurn,
        steer,
        interruptTurn: async (threadId) => active.get(threadId)?.stop(),
        holdTurn: async (threadId) => {
          const broker = active.get(threadId)?.broker ?? sessions.get(threadId)?.broker;
          if (!broker) return "unavailable" as const;
          broker.hold();
          return "held" as const;
        },
        resumeTurn: async (threadId) => {
          const broker = active.get(threadId)?.broker ?? sessions.get(threadId)?.broker;
          if (!broker) return "unavailable" as const;
          broker.resumeHold();
          return "resumed" as const;
        },
        respondToRequest: async (threadId, requestId, decision) => {
          const confirmation = elicitations.respond(threadId, requestId, decision);
          if (confirmation) return confirmation;
          // fail-closed by construction: no broker, or an ask that already
          // timed out / settled, is `unavailable` — the caller denies
          const broker = sessions.get(threadId)?.broker ?? active.get(threadId)?.broker;
          if (!broker) return "unavailable";
          const behavior = decision.behavior === "answer" ? "answer" : decision.behavior;
          if (!broker.answer(requestId, behavior, decision.message, decision.always)) return "unavailable";
          return behavior === "allow" ? "allowed-once" : behavior === "answer" ? "answered" : "rejected";
        },
        hasSession: (threadId) => active.has(threadId),
        releaseThread: (threadId) => releaseIdleThread(threadId, sessions.get(threadId)?.child, active.has(threadId), closeSession),
        stopAll: async () => {
          for (const { stop } of active.values()) stop();
          for (const threadId of Array.from(sessions.keys())) closeSession(threadId, "stopAll");
        },
        onEvent: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      generateText: (prompt, options) => generateReview(prompt, options?.signal),
      reviewPermission: generateReview,
      dispose: async () => {
        try {
          await login.dispose();
        } finally {
          for (const { stop } of active.values()) stop();
          for (const threadId of Array.from(sessions.keys())) closeSession(threadId, "dispose");
          listeners.clear();
        }
      },
    };
  },
};
