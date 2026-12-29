// Muse Code, Meta's coding agent, on the person's own Muse Code
// subscription (dev.meta.ai/docs/muse-code/subscriptions). Meta ties the plan
// to the credential the CLI connects at sign-in and allows it for Muse Code
// only, so Atomic drives the `muse` CLI and never reads or reuses that
// credential. Muse Code speaks no ACP: `muse serve` hosts Meta's own Muse
// Session Protocol (MSP) over stdio, driven here with Meta's SDK
// (@muse-code/sdk, MIT, pinned), after OpenMausBot's adapter.
//
// - Install: Meta's installer (dev.meta.ai/install.sh, install.ps1), run by
//   server/vendor-install.ts. It puts `muse` in ~/.local/bin, or in
//   %LOCALAPPDATA%\Programs\muse on Windows.
// - Sign in: `muse login`, a device-code sign-in with a Meta account
//   (muse-code-login.ts). Signed in = the CLI's own credential store holds
//   a Meta sign-in (museCredential), or `model/list` answers from the
//   account, never from the token itself.
// - Turns: one `muse serve` host per thread, holding that thread's MCP
//   servers and sandbox posture; its native session resumes on a later turn
//   through resumeCursor. Approvals and questions become cards.
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { MspError, spawnMspConnection, type Connection } from "@muse-code/sdk";
import { z } from "zod";
import { PROVIDER_CREDENTIAL_ENV, stripControlPlaneEnv, WORKSPACE_CREDENTIAL_ENV } from "../config.ts";
import type {
  EngineInstall, ModelCatalog, ProviderDriver, ProviderInstance, ProviderSnapshot, RequestOutcome, RuntimeEvent,
  RuntimeEventListener, SendTurnInput, SteerOutcome,
} from "../contracts.ts";
import { newEventId, newId } from "../contracts.ts";
import { augmentedPath, findCliCandidates } from "../env-path.ts";
import { execCli } from "../procs.ts";
import { redactSecretsInText } from "../redact.ts";
import { commandSummary, toolDetailPreview } from "../tool-summary.ts";
import type { ApprovalMode } from "../../shared/approval-mode.ts";
import { askQuestionSummary, parseAskQuestions, questionAnswersByQuestion, type AskQuestion } from "../../shared/ask-question.ts";
import type { EffortLevel } from "../../shared/wire.ts";
import { museStop } from "./god-mode-stops.ts";
import { MuseLoginController } from "./muse-code-login.ts";
import { turnMcpServers } from "./turn-mcp.ts";
import { volatileNote, volatileSectionsOf, withNote, type DeliveredVolatile } from "./volatile-notes.ts";

export const MUSE_CODE_DRIVER = "museCode";
/** MSP wants a machine identifier: ^[a-z0-9_]+$. */
const CLIENT_INFO = { name: "atomic", title: "Atomic", version: "1" };
const MUSE_CONTEXT_WINDOW = 1_048_576;
/** Re-send the bot's standing instructions after this many turns, as the
 * ACP family does, so a session that compacts its history keeps them. */
const INSTRUCTIONS_REFRESH_TURNS = 10;
const STARTUP_TIMEOUT_MS = 30_000;
const MODEL_LIST_TIMEOUT_MS = 20_000;
const MAX_TOOL_OUTPUT = 4_000;

// Meta's Muse Code models on 2026-10-23 (dev.meta.ai/docs/models): every
// plan offers these. The account's own `model/list` replaces this list as
// soon as Muse answers, so a new Muse model needs no Atomic release.
export const STATIC_MUSE_MODELS: ModelCatalog = {
  default: "muse-wonder-1.0",
  options: [
    { id: "muse-wonder-1.0", label: "Muse Wonder 1.0", contextWindow: MUSE_CONTEXT_WINDOW },
    { id: "muse-spark-1.3", label: "Muse Spark 1.3", contextWindow: MUSE_CONTEXT_WINDOW },
    { id: "muse-spark-1.2", label: "Muse Spark 1.2", contextWindow: MUSE_CONTEXT_WINDOW },
  ],
};

/** Atomic's effort levels in Muse's words. Muse has no "none" for the Meta
 * provider, so the lowest level asks for its shortest pass. */
const EFFORT_LEVELS: readonly EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];
const museEffort = (effort: EffortLevel | undefined) => effort === "none" ? "minimal" : effort;

/** Meta's official installers (dev.meta.ai/docs/muse-code). */
export const MUSE_CODE_INSTALL: EngineInstall = {
  vendorScript: {
    darwin: { url: "https://dev.meta.ai/install.sh", shell: "bash" },
    linux: { url: "https://dev.meta.ai/install.sh", shell: "bash" },
    win32: { url: "https://dev.meta.ai/install.ps1", shell: "powershell" },
  },
  command: {
    darwin: "curl -fsSL https://dev.meta.ai/install.sh | bash",
    linux: "curl -fsSL https://dev.meta.ai/install.sh | bash",
    win32: "irm https://dev.meta.ai/install.ps1 | iex",
  },
  docsUrl: "https://dev.meta.ai/docs/muse-code",
  signInCommand: "muse login",
};

const configSchema = z.object({
  cli: z.string().trim().min(1).default("muse"),
  model: z.string().trim().min(1).optional(),
  /** Muse's provider: Meta, or its built-in offline `echo` provider, which
   * needs no account (the driver's end-to-end test runs on it). */
  provider: z.enum(["meta", "echo"]).default("meta"),
});
type MuseConfig = z.output<typeof configSchema>;

// ── the CLI's credential store, read without its secrets ────────────────

/** Where `muse login` keeps its sign-in for this environment: MUSE_AUTH_PATH,
 * else <XDG_CONFIG_HOME or ~/.config>/muse/auth.json; on Windows ~ is
 * %USERPROFILE% (Meta's launchers, muse-launcher.sh and .ps1). */
export function museCredentialPath(env: Record<string, string | undefined>, platform: NodeJS.Platform = process.platform): string {
  if (env.MUSE_AUTH_PATH?.trim()) return env.MUSE_AUTH_PATH.trim();
  const home = (platform === "win32" ? env.USERPROFILE || env.HOME : env.HOME) || homedir();
  return join(env.XDG_CONFIG_HOME?.trim() || join(home, ".config"), "muse", "auth.json");
}

/** Whether the store holds a Meta sign-in, and how it was made. Only the
 * shape is read: `providers.meta` and its `mechanism` word. No token or key
 * value is kept, returned or logged. On macOS the secret itself may live in
 * the Keychain; the file still records the sign-in. */
export function museCredential(path: string): { signedIn: boolean; mechanism?: string } {
  let raw: string;
  try {
    if (statSync(path).size > 1024 * 1024) return { signedIn: false };
    raw = readFileSync(path, "utf8");
  } catch {
    return { signedIn: false };
  }
  try {
    const meta = (JSON.parse(raw) as { providers?: { meta?: unknown } } | null)?.providers?.meta;
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) return { signedIn: false };
    const mechanism = (meta as { mechanism?: unknown }).mechanism;
    return { signedIn: true, ...(typeof mechanism === "string" && /^[\w-]{1,40}$/.test(mechanism) ? { mechanism } : {}) };
  } catch {
    return { signedIn: false };
  }
}

// ── pure mappings (unit tested) ─────────────────────────────────────────

/** "muse-spark-1.3-contributor" → "Muse Spark 1.3 Contributor". */
export function museModelLabel(id: string, displayLabel?: string): string {
  if (displayLabel && displayLabel !== id) return displayLabel;
  if (!/^muse-/i.test(id)) return id;
  return id.split("-").map((word) => /^\d/.test(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

/** The account's models from `model/list`, or null when Muse listed none (a
 * host that is not signed in answers from its bundled catalog, empty). */
export function museCatalog(result: unknown, preferred?: string): ModelCatalog | null {
  const rows = (result as { models?: unknown } | null)?.models;
  if (!Array.isArray(rows)) return null;
  const options: ModelCatalog["options"] = [];
  let listedDefault: string | undefined;
  for (const row of rows) {
    const entry = (row ?? {}) as { modelId?: unknown; displayLabel?: unknown; isActive?: unknown; isDefault?: unknown; contextLimit?: unknown };
    if (typeof entry.modelId !== "string" || !/^[\w.:/-]{1,120}$/.test(entry.modelId) || entry.isActive === false) continue;
    if (options.some((option) => option.id === entry.modelId)) continue;
    const id = entry.modelId;
    options.push({
      id, label: museModelLabel(id, typeof entry.displayLabel === "string" ? entry.displayLabel.slice(0, 120) : undefined),
      contextWindow: typeof entry.contextLimit === "number" && entry.contextLimit > 0 ? entry.contextLimit : MUSE_CONTEXT_WINDOW,
    });
    if (entry.isDefault === true) listedDefault ??= id;
  }
  if (!options.length) return null;
  if (preferred && !options.some((option) => option.id === preferred)) {
    options.unshift({ id: preferred, label: museModelLabel(preferred), custom: true });
  }
  return { default: preferred ?? listedDefault ?? options[0]!.id, options };
}

/** Whether `model/list` answered from the signed-in account rather than
 * the CLI's bundled catalog. */
export function museListedFromAccount(result: unknown): boolean {
  const record = (result ?? {}) as { source?: unknown; models?: unknown };
  return record.source !== "bundledCatalog" && Array.isArray(record.models) && record.models.length > 0;
}

/** Muse's own approval mode per level: Ask stops for anything its rules do not
 * allow; Auto is its on-request reviewer; Full asks too, and Atomic answers. */
export function museApprovalMode(mode: ApprovalMode | undefined): "onRequest" | "promptUnmatched" {
  return mode === "auto" ? "onRequest" : "promptUnmatched";
}

/** `muse serve` flags for a turn. Contributor mode stays off: Atomic runs
 * company and client work, which Meta must not train on (a Muse Code
 * subscription turns it on by default, per computer). */
export function museServeArgs(mode: ApprovalMode | undefined, provider: "meta" | "echo" = "meta"): string[] {
  return ["serve", "--trust-workspace", "--contributor-mode", "off", ...(provider === "meta" ? [] : ["--provider", provider]),
    ...(mode === "full" ? ["--disable-sandbox"] : [])];
}

/** How to start `muse` with these arguments. Windows' `muse` is Meta's
 * `muse.cmd` launcher, which the SDK cannot start without a shell. */
export function museLaunch(cli: string, args: string[], platform: NodeJS.Platform = process.platform, comSpec?: string): { command: string; args: string[] } {
  return platform === "win32" ? { command: comSpec || "cmd.exe", args: ["/d", "/c", cli, ...args] } : { command: cli, args };
}

interface MuseChoice { choiceId: string; label?: string; decision: string; scope?: string }
interface MuseApproval {
  approvalId: string;
  sessionId: string;
  turnId?: string;
  toolName?: string;
  currentRequirementId: unknown;
  availableChoices: MuseChoice[];
  subject?: { kind?: string; command?: string; path?: string; host?: string; target?: string; toolName?: string; workspaceRoot?: string };
}

/** The native choice for an answer: the narrowest allow (once before
 * session), a session-wide allow for "Always allow this session", and Muse's
 * own deny, or its Reject (abort) where a shell ask offers no deny. */
export function museChoice(choices: readonly MuseChoice[], behavior: "allow" | "deny", always = false): MuseChoice | undefined {
  if (behavior === "allow") {
    const once = choices.find((choice) => choice.decision === "approved");
    const session = choices.find((choice) => choice.decision === "approvedForSession")
      ?? choices.find((choice) => choice.decision === "approvedPolicyAmendment" && choice.scope === "session");
    return always ? session ?? once : once ?? session;
  }
  return choices.find((choice) => choice.decision === "denied") ?? choices.find((choice) => choice.decision === "abort");
}

interface MuseItem {
  itemId: string;
  kind: string;
  status: string;
  turnId?: string | null;
  text?: string;
  tool?: string;
  args?: string;
  visibleOutput?: string;
  failureReason?: string;
  commandText?: string;
  exitCode?: number;
  objective?: string;
  role?: string;
  summary?: string[];
  fallbackText?: string;
  result?: { summary?: string; text?: string };
  retracted?: boolean;
}

const TOOL_KINDS = new Set(["toolCall", "userShell", "webSearch", "subagent", "workflow"]);
/** Still running: Muse's in-progress states, and any waiting state it adds. */
const isRunning = (status: string) => /^(?:inProgress|pending|awaiting|queued|running)/i.test(status);

function parseArgs(args: string | undefined): Record<string, unknown> | undefined {
  if (!args) return undefined;
  try {
    const parsed: unknown = JSON.parse(args);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  } catch {
    return undefined; // streaming model-authored arguments may not be JSON yet
  }
}

/** A tool item's title, one-line command and bounded input preview. */
export function museToolStart(item: MuseItem): { title: string; summary?: string; input?: string } {
  const args = parseArgs(item.args);
  const title = item.kind === "subagent" ? item.objective || item.role || "Muse agent"
    : item.kind === "webSearch" ? "web_search"
      : item.tool || item.kind;
  const command = item.commandText ?? (typeof args?.command === "string" ? args.command : typeof args?.cmd === "string" ? args.cmd : undefined);
  const summary = command ? commandSummary({ command }) : undefined;
  const input = toolDetailPreview(args ?? item.args);
  return { title, ...(summary ? { summary } : {}), ...(input ? { input } : {}) };
}

export function museToolOutput(item: MuseItem): { ok: boolean; output?: string } {
  const ok = item.status === "completed" && (item.exitCode === undefined || item.exitCode === 0);
  const text = item.visibleOutput ?? item.result?.summary ?? item.text ?? item.summary?.join("\n") ?? item.fallbackText ?? "";
  const output = [item.status !== "completed" ? item.failureReason || `Muse reported ${item.status}.` : "", text].filter(Boolean).join("\n");
  return { ok, ...(output ? { output: redactSecretsInText(output.slice(0, MAX_TOOL_OUTPUT)) } : {}) };
}

/** Muse's questions as the card's, each with Muse's id beside it. */
export function museQuestions(raw: unknown): Array<{ id: string; question: AskQuestion }> | null {
  if (!Array.isArray(raw)) return null;
  const ids: string[] = [];
  const shaped = raw.flatMap((entry) => {
    const q = (entry ?? {}) as { id?: unknown; header?: unknown; question?: unknown; options?: unknown; selection?: { mode?: unknown } };
    if (typeof q.id !== "string" || !q.id) return [];
    ids.push(q.id);
    return [{ header: q.header, question: q.question, options: q.options, multiSelect: q.selection?.mode === "multiple" }];
  });
  const parsed = parseAskQuestions({ questions: shaped });
  if (!parsed) return null;
  // parseAskQuestions drops malformed questions; match the rest back by text.
  const out: Array<{ id: string; question: AskQuestion }> = [];
  let from = 0;
  for (const question of parsed) {
    const at = shaped.findIndex((entry, index) => index >= from && typeof entry.question === "string" && entry.question.trim().startsWith(question.question));
    if (at < 0) continue;
    out.push({ id: ids[at]!, question });
    from = at + 1;
  }
  return out.length ? out : null;
}

/** The answer the card sent, as Muse's per-question answers. */
type MuseAnswer = { questionId: string; selectedLabel?: string; selectedLabels?: string[]; freeText?: string };
export function museAnswers(message: string, questions: ReadonlyArray<{ id: string; question: AskQuestion }>): MuseAnswer[] {
  const byText = questionAnswersByQuestion(message, questions.map((entry) => entry.question));
  return questions.flatMap(({ id, question }): MuseAnswer[] => {
    const answer = byText[question.question];
    if (answer === undefined) return [];
    const labels = question.options.map((option) => option.label);
    if (question.multiSelect) {
      const picked = answer.split(/,\s*/).filter((label) => labels.includes(label));
      return [picked.length ? { questionId: id, selectedLabels: picked } : { questionId: id, freeText: answer.slice(0, 500) }];
    }
    return [labels.includes(answer) ? { questionId: id, selectedLabel: answer } : { questionId: id, freeText: answer.slice(0, 500) }];
  });
}

/** A sign-in problem the person must fix in Settings, not a bad turn. */
const signInProblem = (message: string) => /sign.?in required|not (?:signed|logged) in|log ?in to|unauthori[sz]ed|invalid (?:api )?key|credential/i.test(message);

// ── the driver ──────────────────────────────────────────────────────────

interface Pending {
  kind: "approval" | "question";
  sessionId: string;
  approval?: MuseApproval;
  questions?: Array<{ id: string; question: AskQuestion }>;
}

interface ActiveTurn {
  turnId: string;
  /** Muse's own turn id: the turn/start command id, minted by the host
   * that runs the turn. Unset until the turn is sent. */
  nativeTurnId?: string;
  items: Map<string, MuseItem>;
  streamed: Map<string, string>;
  finished: boolean;
}

interface Host {
  connection: Connection;
  close(): Promise<unknown>;
  exited: Promise<unknown>;
  grantedMcp: boolean;
  /** What this host was launched with; a turn that needs another posture or
   * other MCP servers gets a fresh host that resumes the same session. */
  key: string;
  closed: boolean;
}

interface ThreadState {
  threadId: string;
  host?: Host;
  sessionId?: string;
  model?: string;
  approvalMode?: string;
  approvesItself?: { cwd: string }; // Full: Atomic answers Muse's approvals, in this folder
  active?: ActiveTurn;
  pending: Map<string, Pending>;
  instructions?: { sessionId: string; stable: string; turns: number; seen: DeliveredVolatile };
}

const asRecord = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};

export const MuseCodeDriver: ProviderDriver<MuseConfig> = {
  driverKind: MUSE_CODE_DRIVER,
  metadata: { displayName: "Muse Code", access: "subscription" },
  models: STATIC_MUSE_MODELS,
  install: MUSE_CODE_INSTALL,
  decodeConfig: (raw) => configSchema.parse(raw ?? {}),
  defaultConfig: () => configSchema.parse({}),
  async create(input): Promise<ProviderInstance> {
    const { instanceId, config } = input;
    const listeners = new Set<RuntimeEventListener>();
    const threads = new Map<string, ThreadState>();
    let catalog: ModelCatalog = config.model
      ? museCatalog({ models: STATIC_MUSE_MODELS.options.map((option) => ({ modelId: option.id })) }, config.model)!
      : STATIC_MUSE_MODELS;
    let catalogLoaded = false;
    /** `model/list` last answered from the signed-in account. */
    let accountListed = false;

    const emit = (event: Record<string, unknown> & { type: RuntimeEvent["type"]; threadId: string }) => {
      const full = { eventId: newEventId(), provider: MUSE_CODE_DRIVER, providerInstanceId: instanceId, createdAt: new Date().toISOString(), ...event } as RuntimeEvent;
      for (const listener of listeners) listener(full);
    };

    /** Muse runs on the person's own sign-in. A META_API_KEY only when this
     * instance was given one, never one riding in the app's own env: Muse
     * bills an environment key pay-per-use ahead of the sign-in. */
    const childEnv = (): NodeJS.ProcessEnv => {
      const env: Record<string, string | undefined> = { ...process.env, ...input.environment, PATH: augmentedPath() };
      for (const key of [...PROVIDER_CREDENTIAL_ENV, ...WORKSPACE_CREDENTIAL_ENV]) delete env[key];
      stripControlPlaneEnv(env);
      if (input.environment.META_API_KEY) env.META_API_KEY = input.environment.META_API_KEY;
      return env;
    };
    const credentialPath = () => museCredentialPath(childEnv());
    const signedIn = () => Boolean(input.environment.META_API_KEY) || museCredential(credentialPath()).signedIn || accountListed;

    const startHost = async (args: string[], cwd: string, key: string, requestMcp: boolean): Promise<Host> => {
      const env = childEnv();
      const { command, args: argv } = museLaunch(config.cli, args, process.platform, env.ComSpec ?? env.COMSPEC);
      const handshake = spawnMspConnection({ command, args: argv, cwd, env, shutdownTimeoutMs: 10_000 });
      let timer: NodeJS.Timeout | undefined;
      try {
        const spawned = await Promise.race([
          handshake.initialize({ clientInfo: CLIENT_INFO, capabilities: { requestedCapabilities: requestMcp ? ["sessionMcp"] : [] } }),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Muse Code did not start within 30 seconds.")), STARTUP_TIMEOUT_MS);
            timer.unref?.();
          }),
        ]);
        const granted = asRecord(spawned.initializeResult).grantedCapabilities;
        const host: Host = {
          connection: spawned.connection, exited: spawned.exited, key, closed: false,
          grantedMcp: Array.isArray(granted) && granted.includes("sessionMcp"),
          close: () => { host.closed = true; return spawned.close(); },
        };
        // Approval and question requests are receipts only: the matching
        // notifications open the cards, and answers travel as commands.
        spawned.connection.onServerRequest(async (request) => {
          if (request.method === "approval/request" || request.method === "userInput/request") return {};
          throw new Error(`Unsupported Muse request: ${request.method}`);
        });
        return host;
      } catch (error) {
        await handshake.close().catch(() => {});
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    let refreshing: Promise<void> | null = null;
    let lastRefresh = 0; // One model/list at a time; snapshots refresh at most once a minute.
    const refreshModels = () => refreshing ??= listModels().finally(() => { refreshing = null; lastRefresh = Date.now(); });
    const listModels = async () => {
      const cwd = mkdtempSync(join(tmpdir(), "atomic-muse-models-"));
      let host: Host | undefined;
      try {
        host = await startHost(["serve", "--disable-shell", "--disable-write", "--no-session-log", "--contributor-mode", "off"], cwd, "models", false);
        let timer: NodeJS.Timeout | undefined;
        const result = await Promise.race([
          host.connection.request("model/list", {}),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Muse Code did not list its models.")), MODEL_LIST_TIMEOUT_MS);
            timer.unref?.();
          }),
        ]).finally(() => clearTimeout(timer));
        accountListed = museListedFromAccount(result);
        const listed = museCatalog(result, config.model);
        if (listed) {
          catalog = listed;
          catalogLoaded = true;
        }
      } catch {
        // Keep the last usable catalog when Muse cannot answer right now.
      } finally {
        await host?.close().catch(() => {});
        // Retry Windows launcher locks; cleanup failure must not crash discovery.
        await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch((error: NodeJS.ErrnoException) => console.warn("Muse model-list scratch cleanup failed:", error.code));
      }
    };

    const login = new MuseLoginController({
      cli: config.cli,
      environment: childEnv,
      credentialStore: credentialPath,
      signedIn: async () => {
        if (museCredential(credentialPath()).signedIn) return true;
        await refreshModels();
        return accountListed;
      },
      onChanged: async () => {
        accountListed = false;
        await refreshModels();
      },
    });

    let version: string | null | undefined;
    const probeVersion = () => new Promise<string | null>((resolve) => {
      execCli(config.cli, ["--version"], { env: childEnv(), timeout: 15_000 }, (error, stdout) => {
        resolve(error ? null : (/(\d+\.\d+\.\d+[\w.-]*)/.exec(stdout)?.[1] ?? stdout.trim().slice(0, 40)) || null);
      });
    });

    const threadOf = (threadId: string) => {
      let state = threads.get(threadId);
      if (!state) threads.set(threadId, state = { threadId, pending: new Map() });
      return state;
    };

    const finishTurn = (state: ThreadState, active: ActiveTurn, completed: { ok: boolean; stopReason?: string; usage?: { input: number; output: number; cachedInput?: number } }) => {
      if (active.finished) return;
      active.finished = true;
      if (state.active === active) state.active = undefined;
      for (const requestId of state.pending.keys()) {
        emit({ type: "request.resolved", threadId: state.threadId, turnId: active.turnId, requestId, behavior: "deny", source: "system" });
      }
      state.pending.clear();
      emit({ type: "turn.completed", threadId: state.threadId, turnId: active.turnId, ok: completed.ok,
        ...(completed.stopReason ? { stopReason: completed.stopReason } : {}), ...(completed.usage ? { usage: completed.usage } : {}) });
    };

    const failTurn = (state: ThreadState, active: ActiveTurn, message: string) => {
      if (active.finished) return;
      const clean = redactSecretsInText(message);
      const account = signInProblem(clean);
      emit({ type: "runtime.error", threadId: state.threadId, turnId: active.turnId, message: clean, terminal: true,
        ...(account ? { failure: "auth_failed", category: "account" } : {}) });
      finishTurn(state, active, { ok: false, stopReason: "error" });
    };

    const decide = (state: ThreadState, approval: MuseApproval, choice: MuseChoice) =>
      state.host!.connection.command("approval/decide", {
        sessionId: approval.sessionId, approvalId: approval.approvalId,
        requirementId: approval.currentRequirementId, choiceId: choice.choiceId,
      } as Record<string, unknown>);

    const onNotification = (state: ThreadState, host: Host, method: string, params: Record<string, unknown>) => {
      if (state.host !== host || params.sessionId !== state.sessionId) return;
      const active = state.active;
      const threadId = state.threadId;
      switch (method) {
        case "item/started":
        case "item/updated":
        case "item/completed": {
          const item = params.item as MuseItem | undefined;
          if (!active || !item || item.turnId !== active.nativeTurnId) return;
          const seen = active.items.get(item.itemId);
          active.items.set(item.itemId, item);
          if (item.kind === "agentMessage") {
            if (item.status !== "completed" || item.retracted) return;
            const text = item.text ?? "";
            const streamed = active.streamed.get(item.itemId) ?? "";
            if (text.startsWith(streamed) && text.length > streamed.length) {
              emit({ type: "content.delta", threadId, turnId: active.turnId, itemId: item.itemId, streamKind: "assistant_text", delta: text.slice(streamed.length) });
            }
            if (text) emit({ type: "item.completed", threadId, turnId: active.turnId, itemId: item.itemId, itemType: "assistant_text", text });
          } else if (item.kind === "reasoning") {
            if (!seen) emit({ type: "item.started", threadId, turnId: active.turnId, itemId: item.itemId, itemType: "reasoning" });
          } else if (TOOL_KINDS.has(item.kind)) {
            if (!seen) emit({ type: "item.started", threadId, turnId: active.turnId, itemId: item.itemId, itemType: "tool", ...museToolStart(item) });
            if (!isRunning(item.status) && (!seen || isRunning(seen.status))) {
              emit({ type: "item.completed", threadId, turnId: active.turnId, itemId: item.itemId, itemType: "tool", ...museToolOutput(item) });
            }
          }
          return;
        }
        case "item/delta": {
          if (!active || typeof params.itemId !== "string" || typeof params.delta !== "string") return;
          const item = active.items.get(params.itemId);
          if (item?.kind === "agentMessage" && (params.field === undefined || params.field === "text")) {
            active.streamed.set(params.itemId, (active.streamed.get(params.itemId) ?? "") + params.delta);
            emit({ type: "content.delta", threadId, turnId: active.turnId, itemId: params.itemId, streamKind: "assistant_text", delta: params.delta });
          } else if (item?.kind === "reasoning") {
            emit({ type: "content.delta", threadId, turnId: active.turnId, itemId: params.itemId, streamKind: "reasoning_text", delta: params.delta });
          }
          return;
        }
        case "turn/retryScheduled":
          if (active && params.turnId === active.nativeTurnId) {
            emit({ type: "turn.retrying", threadId, turnId: active.turnId, attempt: Number(params.nextAttempt) || 1,
              delayMs: Number(params.retryDelayMs) || 0, reason: String(params.reason ?? "retry").slice(0, 200) });
          }
          return;
        case "session/tokenUsage": {
          const usage = asRecord(params.usage);
          if (typeof usage.inputTokens !== "number") return;
          const window = catalog.options.find((option) => option.id === (params.modelId ?? state.model))?.contextWindow;
          emit({ type: "thread.token-usage.updated", threadId, ...(active ? { turnId: active.turnId } : {}),
            input: usage.inputTokens, output: Number(usage.outputTokens) || 0,
            ...(typeof usage.cachedTokens === "number" ? { cachedInput: usage.cachedTokens } : {}),
            ...(typeof params.promptTokens === "number" ? { contextTokens: params.promptTokens } : {}),
            ...(window ? { contextWindow: window } : {}) });
          return;
        }
        case "turn/completed": {
          if (!active || params.turnId !== active.nativeTurnId) return;
          const usage = asRecord(params.usage);
          const tokens = typeof usage.inputTokens === "number"
            ? { input: usage.inputTokens, output: Number(usage.outputTokens) || 0, ...(typeof usage.cachedTokens === "number" ? { cachedInput: usage.cachedTokens } : {}) }
            : undefined;
          const terminal = String(params.terminal);
          if (terminal === "completed") finishTurn(state, active, { ok: true, usage: tokens });
          else if (terminal === "cancelled") finishTurn(state, active, { ok: false, stopReason: "interrupted", usage: tokens });
          else failTurn(state, active, String(asRecord(params.error).message ?? params.reason ?? `Muse turn ${terminal}.`));
          return;
        }
        case "approval/requested": {
          const approval = params as unknown as MuseApproval;
          if (!active || !Array.isArray(approval.availableChoices) || typeof approval.approvalId !== "string") return;
          const subject = approval.subject ?? {}, command = subject.command;
          const stop = state.approvesItself && museStop(approval.toolName, subject, state.approvesItself.cwd);
          if (stop === null) {
            const choice = museChoice(approval.availableChoices, "allow");
            if (choice) void decide(state, approval, choice).catch(() => {});
            return;
          }
          state.pending.set(approval.approvalId, { kind: "approval", sessionId: approval.sessionId, approval });
          emit({
            type: "request.opened", threadId, turnId: active.turnId, requestId: approval.approvalId, requestType: "permission",
            tool: approval.toolName || subject.toolName || subject.kind || "tool",
            summary: redactSecretsInText(String(command ?? subject.path ?? subject.host ?? subject.target ?? approval.toolName ?? "Muse Code asks to continue").slice(0, 500)),
            allowSession: approval.availableChoices.some((choice) => choice.decision === "approvedForSession" || choice.scope === "session"),
            nativeReview: state.approvalMode === "onRequest" ? "active" : "inactive", ...(stop ? { stop } : {}),
          });
          return;
        }
        case "approval/resolved": {
          const approvalId = String(params.approvalId ?? "");
          if (state.pending.delete(approvalId)) {
            emit({ type: "request.resolved", threadId, ...(active ? { turnId: active.turnId } : {}), requestId: approvalId,
              behavior: String(params.decision ?? "").startsWith("approved") ? "allow" : "deny", source: "system" });
          }
          return;
        }
        case "userInput/requested": {
          if (!active || typeof params.userInputId !== "string") return;
          const questions = museQuestions(params.questions);
          if (!questions) return;
          state.pending.set(params.userInputId, { kind: "question", sessionId: String(params.sessionId), questions });
          const asked = questions.map((entry) => entry.question);
          emit({ type: "request.opened", threadId, turnId: active.turnId, requestId: params.userInputId, requestType: "question",
            tool: String(params.toolName ?? "ask_user").slice(0, 80), summary: askQuestionSummary(asked), questions: asked });
          return;
        }
      }
    };

    const attach = (state: ThreadState, host: Host) => {
      host.connection.onNotification((notification) => {
        try {
          onNotification(state, host, notification.method, asRecord(notification.params));
        } catch (error) {
          if (state.active) failTurn(state, state.active, error instanceof Error ? error.message : String(error));
        }
      });
      host.connection.onProtocolError((error) => {
        if (state.host === host && state.active) failTurn(state, state.active, `Muse Code protocol error: ${error instanceof Error ? error.message : String(error)}`);
      });
      void host.exited.then(() => {
        if (state.host !== host) return;
        state.host = undefined;
        if (!host.closed && state.active) failTurn(state, state.active, "Muse Code stopped unexpectedly. Send the message again to continue.");
      }, () => {});
    };

    const closeHost = async (state: ThreadState) => {
      const host = state.host;
      state.host = undefined;
      await host?.close().catch(() => {});
    };

    /** A live host and native session for this turn: the pooled one when it
     * still fits, else a fresh host that resumes the thread's session (or the
     * turn's resumeCursor), else a new session. */
    const ensureSession = async (state: ThreadState, turn: SendTurnInput): Promise<{ text: string; rebuilt: boolean; started: boolean }> => {
      const cwd = turn.cwd ?? process.cwd();
      state.approvesItself = turn.approvalMode === "full" ? { cwd } : undefined;
      const servers = turnMcpServers(turn);
      const mcpServers = Object.fromEntries(servers.map((server) => [server.name, "url" in server
        ? { transport: "streamableHttp", url: server.url, headers: server.headers, mode: "optional" }
        : { transport: "stdio", command: server.command, args: server.args, env: server.env, mode: "optional" }]));
      const approvalMode = museApprovalMode(turn.approvalMode);
      const key = JSON.stringify([cwd, museServeArgs(turn.approvalMode, config.provider), servers]);
      if (turn.sessionReset) {
        await closeHost(state);
        state.sessionId = undefined;
        state.instructions = undefined;
      }
      const cursor = !turn.sessionReset && typeof turn.resumeCursor === "string" ? turn.resumeCursor : undefined;
      if (state.host && !state.host.closed && state.host.key === key && state.sessionId && (!cursor || cursor === state.sessionId)) {
        if (state.approvalMode !== approvalMode) {
          await state.host.connection.command("session/setApprovalMode", { sessionId: state.sessionId, mode: approvalMode });
          state.approvalMode = approvalMode;
        }
        return { text: turn.text, rebuilt: false, started: false };
      }
      await closeHost(state);
      const host = await startHost(museServeArgs(turn.approvalMode, config.provider), cwd, key, servers.length > 0);
      state.host = host;
      attach(state, host);
      const sessionConfig = servers.length && host.grantedMcp ? { config: { mcpServers } } : {};
      const resumeId = cursor ?? state.sessionId;
      if (resumeId) {
        try {
          await host.connection.command("session/resume", { sessionId: resumeId, excludeItems: true, ...sessionConfig });
          state.sessionId = resumeId;
          await host.connection.command("session/setApprovalMode", { sessionId: resumeId, mode: approvalMode });
          state.approvalMode = approvalMode;
          return { text: turn.text, rebuilt: false, started: true };
        } catch (error) {
          const kind = error instanceof MspError ? (error as MspError & { kind?: string }).kind : undefined;
          if (kind !== "sessionNotFound" && kind !== "notFound") throw error;
        }
      }
      const model = turn.model || catalog.default;
      const started = asRecord(await host.connection.command("session/start", {
        workspaceRoot: cwd, providerId: config.provider, approvalMode, ...(model ? { modelId: model } : {}), ...sessionConfig,
      }));
      const session = asRecord(started.session);
      if (typeof session.sessionId !== "string") throw new Error("Muse Code started a session without an id.");
      state.sessionId = session.sessionId;
      state.model = typeof session.modelId === "string" ? session.modelId : model;
      state.approvalMode = approvalMode;
      state.instructions = undefined;
      // A refused cursor rebuilds from the transcript instead of a blank session.
      const rebuilt = Boolean(resumeId && turn.recoveryText);
      return { text: rebuilt ? turn.recoveryText! : turn.text, rebuilt, started: true };
    };

    /** Muse has no system-prompt slot, so the bot's instructions ride the
     * prompt, as on the ACP family: the stable half when the session is new,
     * changed or due a refresh, otherwise only the volatile sections that
     * changed. */
    const withInstructions = (state: ThreadState, turn: SendTurnInput, text: string, started: boolean): string => {
      const sessionId = state.sessionId!;
      if (turn.systemStable === undefined) return turn.system && started ? `${turn.system}\n\n${text}` : text;
      let entry = state.instructions;
      const resend = started || !entry || entry.sessionId !== sessionId || entry.stable !== turn.systemStable || entry.turns >= INSTRUCTIONS_REFRESH_TURNS;
      if (resend) entry = state.instructions = { sessionId, stable: turn.systemStable, turns: 0, seen: new Map() };
      entry!.turns++;
      const body = withNote(text, volatileNote(volatileSectionsOf(turn), entry!.seen, entry!.seen.size === 0));
      return resend && turn.systemStable ? `${turn.systemStable}\n\n${body}` : body;
    };

    const runTurn = async (state: ThreadState, turn: SendTurnInput, active: ActiveTurn) => {
      const threadId = turn.threadId;
      try {
        const session = await ensureSession(state, turn);
        const host = state.host!;
        const sessionId = state.sessionId!;
        if (session.started) {
          emit({ type: "session.started", threadId, turnId: active.turnId, sessionId, model: state.model ?? turn.model ?? null, ...(session.rebuilt ? { rebuilt: true } : {}) });
        }
        if (turn.model && turn.model !== state.model) {
          await host.connection.command("session/setModel", { sessionId, model: { modelId: turn.model, providerId: config.provider } });
          state.model = turn.model;
        }
        const text = withInstructions(state, turn, session.text, session.started);
        const images = turn.images?.length ? await Promise.all(turn.images.map(async (image) => ({
          type: "image", mediaType: image.mime, base64Data: (await readFile(image.path)).toString("base64"),
        }))) : [];
        if (active.finished) return;
        emit({ type: "turn.started", threadId, turnId: active.turnId });
        const effort = museEffort(turn.effort);
        // Notifications may settle the turn before turn/start's answer arrives.
        active.nativeTurnId = host.connection.mintCommandId();
        await host.connection.command("turn/start", {
          sessionId, input: [{ type: "text", text }, ...images], ...(effort ? { reasoningEffort: effort } : {}),
        }, { commandId: active.nativeTurnId });
      } catch (error) {
        failTurn(state, active, error instanceof Error ? error.message : String(error));
      }
    };

    const adapter: ProviderInstance["adapter"] = {
      provider: MUSE_CODE_DRIVER,
      capabilities: {
        sessionModelSwitch: "in-session",
        agentsMcp: true,
        accountsMcp: true,
        customMcp: true,
        computerMcp: true,
        browserMcp: true,
        images: true,
        nativeImageInput: true,
        effortLevels: EFFORT_LEVELS,
        queueing: true,
        strictResume: true,
        localComputerMcp: true,
      },
      async sendTurn(turn) {
        const state = threadOf(turn.threadId);
        if (state.active && !state.active.finished) throw new Error("Muse Code is still working on this thread.");
        const turnId = newId();
        const active: ActiveTurn = { turnId, items: new Map(), streamed: new Map(), finished: false };
        state.active = active;
        void runTurn(state, turn, active);
        return { turnId };
      },
      async interruptTurn(threadId) {
        const state = threads.get(threadId);
        const active = state?.active;
        if (!state || !active || active.finished) return;
        if (state.host && state.sessionId && active.nativeTurnId) {
          try {
            await state.host.connection.command("turn/interrupt", { sessionId: state.sessionId, turnId: active.nativeTurnId });
            return; // turn/completed (cancelled) settles it
          } catch {
            /* the turn never started on Muse's side */
          }
        }
        finishTurn(state, active, { ok: false, stopReason: "interrupted" });
      },
      async respondToRequest(threadId, requestId, decision): Promise<RequestOutcome> {
        const state = threads.get(threadId);
        const pending = state?.pending.get(requestId);
        if (!state?.host || !pending) return "unavailable";
        state.pending.delete(requestId);
        const turnId = state.active?.turnId;
        try {
          if (pending.kind === "approval" && pending.approval) {
            const behavior = decision.behavior === "allow" ? "allow" : "deny";
            const choice = museChoice(pending.approval.availableChoices, behavior, decision.always);
            if (!choice) return "unavailable";
            await decide(state, pending.approval, choice);
            emit({ type: "request.resolved", threadId, ...(turnId ? { turnId } : {}), requestId, behavior, source: "user" });
            return behavior === "allow" ? "allowed-once" : "rejected";
          }
          if (decision.behavior !== "answer" || !decision.message) {
            await state.host.connection.command("userInput/cancel", { sessionId: pending.sessionId, userInputId: requestId,
              reason: "The person closed this question without answering." });
            emit({ type: "request.resolved", threadId, ...(turnId ? { turnId } : {}), requestId, behavior: "deny", source: "user" });
            return "rejected";
          }
          await state.host.connection.command("userInput/answer", { sessionId: pending.sessionId, userInputId: requestId,
            answers: museAnswers(decision.message, pending.questions ?? []) });
          emit({ type: "request.resolved", threadId, ...(turnId ? { turnId } : {}), requestId, behavior: "answer", source: "user" });
          return "answered";
        } catch {
          return "unavailable";
        }
      },
      async steer(threadId, text): Promise<SteerOutcome> {
        const state = threads.get(threadId);
        const active = state?.active;
        if (!state?.host || !state.sessionId || !active?.nativeTurnId || active.finished) return "refused";
        try {
          await state.host.connection.command("turn/steer", { sessionId: state.sessionId, expectedTurnId: active.nativeTurnId,
            input: [{ type: "text", text }] });
          return "steered";
        } catch (error) {
          return error instanceof MspError ? "refused" : "indeterminate";
        }
      },
      hasSession: (threadId) => Boolean(threads.get(threadId)?.sessionId),
      async stopAll() {
        await Promise.all([...threads.values()].map(async (state) => {
          if (state.active) finishTurn(state, state.active, { ok: false, stopReason: "interrupted" });
          await closeHost(state);
        }));
      },
      onEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };

    // A signed-out or missing CLI has nothing to list: look once it answers.
    if (existsSync(credentialPath()) || existsSync(config.cli) || findCliCandidates(config.cli).length) void refreshModels();
    return {
      instanceId,
      driverKind: MUSE_CODE_DRIVER,
      displayName: input.displayName,
      enabled: input.enabled,
      get models() { return catalog; },
      refreshModels,
      adapter,
      startAuthentication: () => login.start(),
      getAuthentication: (flowId) => login.get(flowId),
      cancelAuthentication: () => login.cancel(),
      signOut: () => login.signOut(),
      async snapshot(): Promise<ProviderSnapshot> {
        version ??= await probeVersion();
        if (version === null) {
          version = undefined; // look again next time: it may be installed by then
          return { state: "unavailable", reason: "Muse Code isn't installed on this computer.", authenticated: false };
        }
        if (!signedIn()) {
          return { state: "unavailable", reason: "Sign in to Muse Code with your Meta account.", authenticated: false, version };
        }
        if (!catalogLoaded && Date.now() - lastRefresh > 60_000) void refreshModels();
        const keyed = Boolean(input.environment.META_API_KEY);
        return {
          state: "available", authenticated: true, version, billing: keyed ? "metered" : "subscription",
          account: { method: keyed ? "api-key" : "login" },
        };
      },
      async dispose() {
        await adapter.stopAll();
        await login.dispose();
        threads.clear();
        listeners.clear();
      },
    };
  },
};
