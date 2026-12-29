// The AI accounts Atomic Engine runs on: the ones the person signed in to
// in Atomic (Settings > AI & accounts), never a separate engine sign-in.
//
// When Atomic starts Atomic Engine it names those accounts in
// ATOMIC_ENGINE_ACCOUNTS (agent/atomic_accounts.py in chibitek/atomic-engine),
// in the order the engine should try them: Claude subscriptions, then
// ChatGPT (Codex), then flat-price plan keys (Ollama Cloud, Qwen Coding Plan,
// MiniMax M Plan, Z.ai GLM Coding Plan, OpenCode Go, Nous Portal). Grok and
// Kimi Code sign-ins are not passed yet: the engine cannot read those CLIs'
// login stores. Pay-per-use keys are left out,
// so when every subscription is resting the engine's turn fails as a usage
// limit and Atomic's own failover takes it to the pay-per-use band with its
// one-time notice (server/pay-per-use.ts), exactly as for any other engine.
//
// Only accounts with the same owner as the engine instance are named
// (shared/personal-bot.ts): a company engine never sees a personal account
// and the reverse. A subscription is passed by reference (its Claude config
// directory or CODEX_HOME): the engine reads that account's own store and
// writes a refresh back to it, so there is one copy of every token. A key
// reaches only the engine's child process, in an environment variable named
// here; it is never written to disk by this module. A secret-free copy of the
// list is kept at <engine home>/atomic-accounts.json so a standalone `atomic`
// in a terminal uses the same subscriptions.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { CHIBI_DEFAULT_RUNG, MODEL_CLASSES, type ModelClass } from "../shared/engine-tiers.ts";
import { accountProvider } from "../shared/provider-accounts.ts";
import type { EngineOwner } from "../shared/personal-bot.ts";
import { configuredAccountDirectory } from "./claude-accounts.ts";
import type { InstanceConfig, InstanceConfigMap } from "./contracts.ts";
import { classPick, runnableOnProvider } from "./atomic-engine-classes.ts";
import { rememberedLocalModels, type LocalPick } from "./atomic-engine-local.ts";
import { hostApiKey } from "./drivers/local-inject.ts";
import type { ClassedModel } from "./ladder-order.ts";

export const ACCOUNTS_ENV = "ATOMIC_ENGINE_ACCOUNTS";
export const ACCOUNTS_FILE = "atomic-accounts.json";
const KEY_ENV_PREFIX = "ATOMIC_ACCOUNT_KEY_";

export type AtomicEngineAccountKind = "claude-code" | "codex-cli" | "api-key" | "local";

export interface AtomicEngineAccount {
  /** The Atomic instance id: rests and owners are keyed by it. */
  id: string;
  /** The engine's provider id (anthropic, openai-codex, ollama-cloud, ...). */
  provider: string;
  kind: AtomicEngineAccountKind;
  label: string;
  billing: "subscription" | "local";
  /** The account's own login folder (Claude config dir, CODEX_HOME); absent
   * for the default Claude login, which Claude Code keeps in the Keychain
   * item without a folder suffix. */
  home?: string;
  /** For a key account: the variable the key arrives in. */
  keyEnv?: string;
  baseUrl?: string;
  /** The model the engine moves to on this account when it fails over. */
  model?: string;
  /** That model's class in Atomic, when Atomic grades it (class Auto). */
  modelClass?: ModelClass;
  /** Epoch ms: Atomic already rests this account (it hit its limit through
   * another engine, and the quota is shared). */
  restingUntil?: number;
}

export interface AtomicEngineAccountsInput {
  instances: InstanceConfigMap;
  /** The Atomic Engine instance whose accounts these are. */
  engineInstanceId: string;
  owner: (instanceId: string) => EngineOwner;
  /** When an account rests, its end (epoch ms); undefined when it is free. */
  restingUntil?: (instanceId: string) => number | undefined;
  /** Class Auto (server/atomic-engine-classes.ts): Atomic's graded models
   * in ladder order, and the classes to try, the asked-for class first
   * (failoverClassOrder). Without them every account keeps its fixed model. */
  classModels?: readonly ClassedModel[];
  classOrder?: readonly ModelClass[];
  /** Local model servers found running (server/atomic-engine-local.ts):
   * named after every subscription. Defaults to the last probe. */
  local?: readonly LocalPick[];
}

export interface AtomicEngineAccounts {
  accounts: AtomicEngineAccount[];
  /** Child-process environment: the manifest and each key account's key. */
  env: Record<string, string>;
}

/** The model each provider fails over to. Claude's is Chibi's Plata rung
 * (CHIBI_DEFAULT_RUNG), not the engine's old default Claude Sonnet 5, which
 * Atomic grades Añejo (29.9); the others match the engine's own defaults
 * (chibitek/defaults/user-defaults.yaml). */
const FAILOVER_MODEL: Readonly<Record<string, string>> = {
  anthropic: CHIBI_DEFAULT_RUNG.model ?? "claude-opus-5",
  "openai-codex": "gpt-5.6-sol",
  "ollama-cloud": "kimi-k3",
  // Atomic's MiniMax engine default (server/drivers/minimax.ts) and the
  // engine's own MiniMax default.
  minimax: "MiniMax-M3",
};

/** Flat-price plan keys, by Atomic provider row, and the engine provider
 * each runs as (hermes_cli/auth.py in chibitek/atomic-engine). Every plan key
 * Atomic knows is passed (Erick, 2026-11-15); pay-per-use keys never are. A
 * Nous Portal key counts as the Nous subscription; the engine's `nous`
 * provider is the device-code login, so a key runs as `nous-api`. A plan
 * with no model in its preset leaves the engine on its provider default. */
const KEY_PLAN_PROVIDER: Readonly<Record<string, string>> = {
  qwenCodingPlan: "alibaba-coding-plan",
  minimaxPlan: "minimax",
  zai: "zai",
  opencodeGo: "opencode-go",
  nous: "nous-api",
};

function rawConfig(entry: InstanceConfig): Record<string, unknown> {
  return entry.config && typeof entry.config === "object" && !Array.isArray(entry.config)
    ? entry.config as Record<string, unknown> : {};
}

function expandHome(path: string): string {
  return path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/** One instance as an engine account, or null when the engine cannot use it
 * (a pay-per-use key, a CLI the engine does not speak, an empty key). */
function asAccount(id: string, entry: InstanceConfig): { account: AtomicEngineAccount; key?: string } | null {
  if (entry.enabled === false) return null;
  const label = entry.displayName?.trim() || id;
  const added = entry.account === undefined ? undefined : accountProvider(entry.account);
  if (entry.driver === "claudeAgent") {
    if (added && added.kind !== "signIn") return null; // an Anthropic API key is pay-per-use
    let home = "";
    try { home = configuredAccountDirectory(entry); } catch { return null; }
    return { account: { id, provider: "anthropic", kind: "claude-code", label, billing: "subscription",
      ...(home ? { home } : {}), model: FAILOVER_MODEL.anthropic } };
  }
  if (entry.driver === "codex") {
    const home = entry.environment?.CODEX_HOME?.trim();
    return { account: { id, provider: "openai-codex", kind: "codex-cli", label, billing: "subscription",
      home: home ? expandHome(home) : join(homedir(), ".codex"), model: FAILOVER_MODEL["openai-codex"] } };
  }
  if (entry.driver === "ollamaCloud") {
    const key = entry.environment?.OLLAMA_API_KEY?.trim();
    if (!key) return null;
    return { account: { id, provider: "ollama-cloud", kind: "api-key", label, billing: "subscription",
      model: FAILOVER_MODEL["ollama-cloud"] }, key };
  }
  const keyProvider = added?.kind === "apiKey" && added.billing === "subscription" ? KEY_PLAN_PROVIDER[added.id] : undefined;
  if (added?.kind === "apiKey" && keyProvider) {
    const key = entry.environment?.[added.envVar]?.trim();
    if (!key) return null;
    // An OpenAI-compatible instance's url is the plan's endpoint. Another
    // driver's url is its own API shape (MiniMax's is OpenAI-style, the
    // engine's MiniMax provider speaks Anthropic's), so the engine keeps its
    // provider endpoint there. With no model anywhere (OpenCode Go lists its
    // models live) the account is named but stays out of the engine's
    // fallback chain, which needs a model per step.
    const config = rawConfig(entry);
    const model = typeof config.model === "string" && config.model ? config.model
      : added.config.model ?? FAILOVER_MODEL[keyProvider];
    const ownUrl = entry.driver === "openai-compat" && typeof config.url === "string" && config.url ? config.url : undefined;
    const baseUrl = ownUrl ?? added.config.url;
    return { account: { id, provider: keyProvider, kind: "api-key", label, billing: "subscription",
      ...(baseUrl ? { baseUrl } : {}), ...(model ? { model } : {}) }, key };
  }
  return null;
}

const KIND_ORDER: Record<AtomicEngineAccountKind, number> = { "claude-code": 0, "codex-cli": 1, "api-key": 2, local: 3 };

/** The accounts Atomic Engine may use, in the order it should try them. */
export function atomicEngineAccounts(input: AtomicEngineAccountsInput): AtomicEngineAccounts {
  const engineOwner = input.owner(input.engineInstanceId);
  const rows: Array<{ account: AtomicEngineAccount; key?: string; order: number }> = [];
  let order = 0;
  for (const [id, entry] of Object.entries(input.instances)) {
    if (id === input.engineInstanceId || input.owner(id) !== engineOwner) continue;
    const found = asAccount(id, entry);
    if (!found) continue;
    const resting = input.restingUntil?.(id);
    if (resting && resting > Date.now()) found.account.restingUntil = resting;
    const pick = input.classModels && input.classOrder ? classPick(found.account.provider, input.classModels, input.classOrder) : undefined;
    if (pick) Object.assign(found.account, pick);
    // Never hand a ChatGPT (Codex) account an Ollama ':cloud' model: ChatGPT rejects it and the turn dies.
    if (found.account.model && !runnableOnProvider(found.account.provider, found.account.model)) {
      found.account.model = FAILOVER_MODEL[found.account.provider];
      delete found.account.modelClass;
    }
    rows.push({ ...found, order: order++ });
  }
  // Class Auto: the asked-for class first across every account, then the
  // next class in failover order; an account Atomic cannot grade comes after
  // the graded ones. Within a class, subscriptions by kind (Claude, then
  // ChatGPT, then plan keys), each kind in the order the person added the
  // accounts; the default login first.
  const classRank = (account: AtomicEngineAccount) => {
    const at = account.modelClass ? (input.classOrder ?? MODEL_CLASSES).indexOf(account.modelClass) : -1;
    return at < 0 ? MODEL_CLASSES.length : at;
  };
  rows.sort((a, b) => classRank(a.account) - classRank(b.account) ||
    KIND_ORDER[a.account.kind] - KIND_ORDER[b.account.kind] || a.order - b.order);
  // Local model servers after every subscription (Erick, 2026-11-15): the
  // engine reaches them before its turn fails over to Atomic's pay-per-use
  // notice. Free to run, so they are never billed or rested.
  for (const { host, model } of input.local ?? rememberedLocalModels()) {
    rows.push({ account: { id: `local-${host.id}`, provider: "custom", kind: "local", label: host.label, billing: "local",
      baseUrl: host.baseUrl, model }, key: hostApiKey(host), order: order++ });
  }
  const env: Record<string, string> = {};
  rows.forEach((row, index) => {
    if (row.key === undefined) return;
    const keyEnv = `${KEY_ENV_PREFIX}${index + 1}`;
    row.account.keyEnv = keyEnv;
    env[keyEnv] = row.key;
  });
  const accounts = rows.map((row) => row.account);
  env[ACCOUNTS_ENV] = JSON.stringify({ version: 1, owner: engineOwner, accounts });
  return { accounts, env };
}

/** Keep the secret-free account list next to the engine's home, so a
 * standalone `atomic` uses the same subscriptions. Rest times are left out
 * (they change constantly and are Atomic's business). */
export function writeAtomicEngineAccountsFile(engineHome: string, accounts: readonly AtomicEngineAccount[]): void {
  const shareable = accounts.map(({ restingUntil: _resting, ...account }) => account);
  const text = `${JSON.stringify({ version: 1, accounts: shareable }, null, 2)}\n`;
  const path = join(engineHome, ACCOUNTS_FILE);
  try {
    if (readFileSync(path, "utf8") === text) return;
  } catch { /* first write */ }
  try {
    mkdirSync(engineHome, { recursive: true, mode: 0o700 });
    writeFileSync(path, text, { mode: 0o600 });
  } catch (error) {
    console.warn(`[atomic-engine] could not write ${path}: ${(error as Error).message}`);
  }
}

// The server registers where the live instance map, owners and rests come
// from (server/index.ts); the Atomic Engine driver asks at every launch.
let source: ((modelClass?: ModelClass) => AtomicEngineAccountsInput) | null = null;

export function bindAtomicEngineAccountSource(next: ((modelClass?: ModelClass) => AtomicEngineAccountsInput) | null): void {
  source = next;
}

/** The accounts now, those of `modelClass` first (Chibi's class without one). */
export function currentAtomicEngineAccounts(modelClass?: ModelClass): AtomicEngineAccounts | null {
  if (!source) return null;
  try {
    return atomicEngineAccounts(source(modelClass));
  } catch (error) {
    console.warn(`[atomic-engine] could not list the engine's accounts: ${(error as Error).message}`);
    return null;
  }
}

/** Re-order a launch's account list for the class its turn asks for. Does
 * nothing on an engine that was given no list. */
export function listAccountsForClass(env: Record<string, string | undefined>, modelClass: ModelClass, accounts = currentAtomicEngineAccounts): void {
  if (env[ACCOUNTS_ENV] === undefined) return;
  const listed = accounts(modelClass);
  if (!listed) return;
  for (const name of Object.keys(env)) if (name.startsWith(KEY_ENV_PREFIX)) delete env[name];
  Object.assign(env, listed.env);
}
