// Several accounts per provider (shared/provider-accounts.ts): each one is an
// engine instance. API-key accounts carry a preset connection and a key kept
// by server/instance-keys.ts; sign-in accounts get their own CLI home folder,
// where the person signs in. Removing an account never deletes that folder
// or signs it out, the same as Claude accounts always behaved.
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";

import {
  accountProvider,
  signInProviderForDriver,
  type AccountProvider,
  type ApiKeyAccountProvider,
  type SignInAccountProvider,
} from "../shared/provider-accounts.ts";
import { accountDirectory, assertSeparateClaudeAccount } from "./claude-accounts.ts";
import { persistableInstanceConfigs, type AppConfig } from "./config.ts";
import type { InstanceConfig, InstanceConfigMap } from "./contracts.ts";
import { MAX_INSTANCE_KEY_LENGTH } from "./instance-keys.ts";
import { resolveCliForShell } from "./env-path.ts";

const noControl = (value: string) => !/\p{Cc}/u.test(value);
const displayName = z.string().trim().min(1).max(80).refine(noControl, "Name cannot contain control characters");
const key = z.string().max(MAX_INSTANCE_KEY_LENGTH).refine((value) => noControl(value.trim()), "That does not look like an API key.");

export const addAccountSchema = z.object({
  provider: z.string().max(64),
  displayName,
  key: key.optional(),
  test: z.boolean().optional(),
  home: z.string().trim().min(1).max(4096).refine(noControl, "Folder cannot contain control characters").optional(),
  /** Whose account this is (shared/personal-bot.ts): absent is the company's. */
  owner: z.enum(["company", "personal"]).optional(),
  /** The account's own endpoint and model, for providers that ask (setup). */
  url: z.string().trim().max(512).optional(),
  model: z.string().trim().min(1).max(200).refine(noControl, "Model cannot contain control characters").optional(),
}).strict();
export const renameAccountSchema = z.object({ displayName }).strict();
/** PATCH body that sets (a number) or clears (null) an account's included
 * monthly credit. */
export const planCreditSchema = z.object({ planCreditUsd: z.number().positive().max(1_000_000).nullable() }).strict();
export const accountKeySchema = z.object({ key }).strict();

type HomeEnv = NonNullable<Exclude<SignInAccountProvider["homeEnv"], "CLAUDE_CONFIG_DIR">>;

const DEFAULT_HOME: Record<HomeEnv, string> = {
  CODEX_HOME: ".codex",
  GROK_HOME: ".grok",
  KIMI_CODE_HOME: ".kimi-code",
  // Droid's override replaces HOME itself (<home>/.factory), so its default is HOME.
  FACTORY_HOME_OVERRIDE: "",
};

function rawConfig(entry: InstanceConfig): Record<string, unknown> {
  return entry.config && typeof entry.config === "object" && !Array.isArray(entry.config)
    ? entry.config as Record<string, unknown> : {};
}

function failure(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

/** The registry row an instance is listed under: the one it was added as,
 * else the sign-in provider of its CLI (the default Claude, Codex and Grok
 * logins included). */
export function accountProviderFor(entry: InstanceConfig): AccountProvider | undefined {
  return entry.account === undefined ? signInProviderForDriver(entry.driver) : accountProvider(entry.account);
}

function expandHome(path: string): string {
  if (path === "~" || path.startsWith("~/")) return join(homedir(), path.slice(2));
  if (!isAbsolute(path)) throw failure(400, "Use an absolute folder or a path beginning with ~/.");
  return resolve(path);
}

/** Where a sign-in account's CLI keeps its login. Null when the engine keeps
 * every instance's sign-in apart by itself (Antigravity). */
export function accountHome(provider: SignInAccountProvider, entry: InstanceConfig): string | null {
  if (provider.homeEnv === null) return null;
  if (provider.homeEnv === "CLAUDE_CONFIG_DIR") return accountDirectory(entry);
  const configured = entry.environment?.[provider.homeEnv] ?? process.env[provider.homeEnv];
  return configured ? expandHome(configured) : join(homedir(), DEFAULT_HOME[provider.homeEnv]);
}

function identity(path: string): string {
  let canonical = path;
  try { canonical = realpathSync.native(path); } catch { /* signing in creates it */ }
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

function assertSeparateHome(map: InstanceConfigMap, instanceId: string, provider: SignInAccountProvider, entry: InstanceConfig): void {
  if (provider.homeEnv === null) return;
  if (provider.homeEnv === "CLAUDE_CONFIG_DIR") {
    assertSeparateClaudeAccount(map, instanceId, entry);
    return;
  }
  const home = identity(accountHome(provider, entry)!);
  const taken = Object.entries(map).some(([otherId, other]) => {
    if (otherId === instanceId || other.driver !== provider.driver) return false;
    try { return identity(accountHome(provider, other)!) === home; } catch { return false; }
  });
  if (taken) throw failure(409, "Another account already signs in from that folder. Choose a different folder.");
}

/** Reuse the installed CLI of an existing instance, never its login. */
function installedCli(instances: InstanceConfigMap, driver: string): Record<string, string> {
  const cli = Object.values(instances).map((entry) => entry.driver === driver ? rawConfig(entry).cli : undefined)
    .find((value): value is string => typeof value === "string" && value.trim() !== "");
  return cli ? { cli } : {};
}

/** The endpoint and model a provider's add form asks for, checked against
 * the provider's own pattern; anything it does not ask for is refused. */
export function accountSetup(provider: ApiKeyAccountProvider, body: { url?: string; model?: string }): { url?: string; model?: string } {
  const ask = provider.setup;
  if (body.url !== undefined && !ask?.url) throw failure(400, "This provider has a fixed address.");
  if (body.model !== undefined && !ask?.model) throw failure(400, "This provider picks its model in the engine settings.");
  const url = body.url?.replace(/\/+$/, "");
  if (ask?.url && !(url && new RegExp(ask.url.pattern).test(url))) throw failure(400, `Enter the address in this form: ${ask.url.example}`);
  if (ask?.model?.required && !body.model) throw failure(400, "Enter the model or deployment name.");
  return { ...(url ? { url } : {}), ...(body.model ? { model: body.model } : {}) };
}

export function newApiKeyAccount(cfg: AppConfig, provider: ApiKeyAccountProvider, name: string, dataDir: string, setup: { url?: string; model?: string } = {}) {
  const instances = persistableInstanceConfigs(cfg);
  const instanceId = `${provider.driver}-${randomUUID()}`;
  const config: Record<string, unknown> = {
    ...installedCli(instances, provider.driver),
    ...provider.config,
    ...setup,
    // A Claude API account still needs a directory of its own, or it would
    // share (and collide with) the default Claude login's folder.
    ...(provider.driver === "claudeAgent" ? { configDir: join(dataDir, "providers", instanceId) } : {}),
  };
  instances[instanceId] = {
    driver: provider.driver,
    displayName: name,
    account: provider.id,
    ...(provider.icon ? { icon: { kind: "preset", preset: provider.icon } } : {}),
    ...(Object.keys(config).length ? { config } : {}),
  };
  return { instanceId, instances };
}

export function newSignInAccount(cfg: AppConfig, provider: SignInAccountProvider, name: string, dataDir: string, home?: string) {
  const instances = persistableInstanceConfigs(cfg);
  const instanceId = `${provider.id}-${randomUUID()}`;
  const cli = installedCli(instances, provider.driver);
  if (provider.homeEnv === null) {
    // The engine gives this instance its own sign-in; there is no folder to choose.
    if (home !== undefined) throw failure(400, "This account signs in inside Atomic and has no sign-in folder.");
    instances[instanceId] = { driver: provider.driver, displayName: name, account: provider.id, ...(Object.keys(cli).length ? { config: cli } : {}) };
    return { instanceId, instances };
  }
  const folder = home ? expandHome(home) : join(dataDir, "providers", instanceId);
  const entry: InstanceConfig = provider.homeEnv === "CLAUDE_CONFIG_DIR"
    ? { driver: provider.driver, displayName: name, account: provider.id, config: { ...cli, configDir: folder } }
    : {
      driver: provider.driver, displayName: name, account: provider.id,
      environment: { [provider.homeEnv]: folder },
      ...(Object.keys(cli).length ? { config: cli } : {}),
    };
  assertSeparateHome(instances, instanceId, provider, entry);
  // Codex refuses a CODEX_HOME that does not exist yet.
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  instances[instanceId] = entry;
  return { instanceId, instances };
}

/** A copyable sign-in for a CLI whose login lives under `homeEnv`. The
 * subshell (or the restoring block) leaves the person's own shell as it was. */
export function homeSignInCommand(
  cli: string,
  provider: SignInAccountProvider,
  home: string | null,
  platform: NodeJS.Platform = process.platform,
): string {
  if (provider.homeEnv === null) throw new Error(`${provider.label} signs in inside Atomic, not with a command.`);
  const resolved = resolveCliForShell(cli, [...provider.loginArgs]);
  const argv = [resolved.command, ...resolved.args];
  if (platform === "win32") {
    const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
    const run = `& ${argv.map(quote).join(" ")}`;
    if (!home) return run;
    const name = provider.homeEnv;
    return `& { $ombSaved = $env:${name}; try { $env:${name} = ${quote(home)}; ${run} } finally { $env:${name} = $ombSaved } }`;
  }
  const quote = (value: string) => `'${value.replaceAll("'", "'\"'\"'")}'`;
  const run = argv.map(quote).join(" ");
  return home ? `(export ${provider.homeEnv}=${quote(home)}; ${run})` : run;
}
