// Settings → Engines → AI provider accounts (shared/provider-accounts.ts):
//   GET    /api/provider-accounts                every provider with its accounts
//   POST   /api/provider-accounts                { provider, displayName, key?, test?, home?, owner? }
//   PATCH  /api/provider-accounts/:id            { displayName } or { planCreditUsd: number | null }
//   PUT    /api/provider-accounts/:id/key        { key } ("" forgets it); ?secretStorage=external
//                                                when the desktop app already sealed it
//   POST   /api/provider-accounts/:id/test       { key? } the draft, else the saved key
//   DELETE /api/provider-accounts/:id            the account and its key
//   POST   /api/provider-accounts/device         { provider } starts a device-code sign-in
//                                                (GitHub Copilot): { flowId, userCode, verificationUri, interval, expiresIn }
//   POST   /api/provider-accounts/device/:flowId { displayName, owner?, sealed? } polls it once:
//                                                { state: "pending" | "failed" } or 201 with the new account.
//                                                The token is saved like a pasted key; only when the
//                                                desktop app asks to seal it itself (sealed: true) is it
//                                                returned, once, as `key`, exactly what Add would send.
// Admin scope (not in CLIENT_ALLOW), refused to a bot's capability token and
// on a hosted-models server. Responses report whether a key is saved, never
// the key.
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { ACCOUNT_PROVIDERS, accountProvider, planTerms, type AccountProvider } from "../../shared/provider-accounts.ts";
import { monthToDateByInstance, planCredit, resetPlanCreditCache } from "../plan-credit.ts";
import type { EngineOwner } from "../../shared/personal-bot.ts";
import { persistableInstanceConfigs, type AppConfig } from "../config.ts";
import type { InstanceConfig, InstanceConfigMap } from "../contracts.ts";
import { instanceKeys, removeInstanceKey, saveInstanceKey } from "../instance-keys.ts";
import type { ProviderKeyKind, ProviderKeyVerdict } from "../provider-key-check.ts";
import {
  accountHome,
  accountKeySchema,
  accountProviderFor,
  accountSetup,
  addAccountSchema,
  homeSignInCommand,
  newApiKeyAccount,
  newSignInAccount,
  planCreditSchema,
  renameAccountSchema,
} from "../provider-accounts.ts";
import { PASS, type RouteHandler } from "./table.ts";
import {
  COPILOT_NO_PLAN,
  CopilotAuthError,
  exchangeCopilotToken,
  pollCopilotDeviceSignIn,
  startCopilotDeviceSignIn,
} from "../drivers/github-copilot.ts";
import { z } from "zod";

/** The parts of a described engine (GET /api/instances) this listing reads. */
export interface DescribedAccountInstance {
  instanceId: string;
  displayName: string;
  cli?: string;
  cliDefault?: string;
  snapshot: { state: string; authenticated?: boolean };
  claudeAccount?: { signInCommand: string };
}

export interface ProviderAccountRouteDeps {
  config: () => AppConfig;
  dataDir: string;
  describe: () => Promise<DescribedAccountInstance[]>;
  /** Save the instance map and reload only this instance. */
  persist: (instanceId: string, instances: InstanceConfigMap) => Promise<void>;
  /** The shared provider-settings lock; false when another change holds it. */
  lock: () => boolean;
  unlock: () => void;
  /** A bot, a conversation or the default model is set to this instance. */
  inUse: (instanceId: string) => boolean;
  /** A turn is running on this instance right now. */
  busy: (instanceId: string) => boolean;
  /** Provider settings are managed elsewhere (a hosted-models server). */
  disabled: () => boolean;
  fromBot?: (req: IncomingMessage) => boolean;
  checkKey: (input: { provider: ProviderKeyKind; key: string; url?: string }) => Promise<ProviderKeyVerdict>;
  /** Each account's owner (server/personal-bot.ts), shown on its card. The
   * tag is kept apart from the account: it never touches its credentials. */
  owner?: (instanceId: string) => { owner: EngineOwner; locked: boolean };
  setOwner?: (instanceId: string, owner: EngineOwner) => void;
  forgetOwner?: (instanceId: string) => void;
  /** GitHub's endpoints for the device-code sign-in; tests pass a double. */
  deviceFetch?: typeof fetch;
}

const ACCOUNT = /^\/api\/provider-accounts\/([\w.-]+)(?:\/(key|test))?$/;
const DEVICE = /^\/api\/provider-accounts\/device(?:\/([\w-]{1,64}))?$/;
const DEVICE_FLOWS_MAX = 8;
const devicePollSchema = z.object({
  displayName: z.string().trim().min(1).max(80).refine((value) => !/\p{Cc}/u.test(value)),
  owner: z.enum(["company", "personal"]).optional(),
  sealed: z.boolean().optional(),
}).strict();

function removable(instanceId: string, entry: InstanceConfig): boolean {
  // Claude accounts added before this registry carry no marker.
  return entry.account !== undefined || (entry.driver === "claudeAgent" && instanceId !== "claude");
}

/** An included-credit account's figure and this month's use of it. */
function creditFields(instanceId: string, entry: InstanceConfig, spent: ReadonlyMap<string, number>) {
  const credit = planCredit(instanceId, entry, spent);
  return {
    ...(entry.planCreditUsd !== undefined ? { planCreditUsd: entry.planCreditUsd } : {}),
    ...(credit ? { planCredit: credit } : {}),
  };
}

function account(provider: AccountProvider, instanceId: string, entry: InstanceConfig, described: DescribedAccountInstance | undefined,
  owner: ProviderAccountRouteDeps["owner"], spent: ReadonlyMap<string, number>) {
  const tag = owner?.(instanceId);
  const base = {
    ...(planTerms(provider).kind === "includedCredit" ? creditFields(instanceId, entry, spent) : {}),
    instanceId,
    ...(tag ? { owner: tag.owner, ownerLocked: tag.locked } : {}),
    displayName: described?.displayName ?? entry.displayName ?? provider.label,
    added: entry.account !== undefined,
    removable: removable(instanceId, entry),
    enabled: entry.enabled !== false,
    available: described?.snapshot.state === "available",
    signedIn: described?.snapshot.authenticated ?? null,
  };
  if (provider.kind === "apiKey") return { ...base, keyConfigured: provider.keyless === true || instanceKeys().has(instanceId) };
  // Antigravity signs each instance in inside Atomic: no folder, no command.
  const homeEnv = provider.homeEnv;
  if (homeEnv === null) return { ...base, home: null };
  let home: string | null = null;
  try { home = accountHome(provider, entry); } catch { /* a malformed folder stays repairable */ }
  const ownHome = homeEnv === "CLAUDE_CONFIG_DIR" || Boolean(entry.environment?.[homeEnv]);
  let signInCommand: string | undefined;
  try {
    signInCommand = described?.claudeAccount?.signInCommand
      ?? (homeEnv === "CLAUDE_CONFIG_DIR" ? undefined
        : homeSignInCommand(described?.cli ?? described?.cliDefault ?? provider.id, provider, ownHome ? home : null));
  } catch { /* an unusable CLI setting shows no command */ }
  return { ...base, home, ...(signInCommand ? { signInCommand } : {}) };
}

async function listing(deps: ProviderAccountRouteDeps) {
  const instances = persistableInstanceConfigs(deps.config());
  const described = new Map((await deps.describe()).map((instance) => [instance.instanceId, instance]));
  const spent = monthToDateByInstance(deps.dataDir);
  // The Ollama Cloud key saved before accounts existed runs the built-in
  // ollamaCloud engine, not an added account: its credit is listed here.
  const mainOllama = Object.entries(instances).find(([, entry]) => entry.driver === "ollamaCloud" && entry.account === undefined);
  return {
    providers: ACCOUNT_PROVIDERS.map((provider) => ({
      id: provider.id,
      kind: provider.kind,
      label: provider.label,
      billing: provider.billing,
      driver: provider.driver,
      ...(provider.icon ? { icon: provider.icon } : {}),
      ...(provider.kind === "apiKey" ? {
        keyUrl: provider.keyUrl, ...(provider.keyTest ? { keyTest: provider.keyTest } : {}),
        ...(provider.deviceSignIn ? { deviceSignIn: provider.deviceSignIn } : {}), ...(provider.keyless ? { keyless: true } : {}), ...(provider.setup ? { setup: provider.setup } : {}),
      } : {}),
      ...(provider.signupUrl ? { signupUrl: provider.signupUrl } : {}),
      accounts: Object.entries(instances)
        .filter(([, entry]) => accountProviderFor(entry)?.id === provider.id)
        .map(([instanceId, entry]) => account(provider, instanceId, entry, described.get(instanceId), deps.owner, spent)),
      ...(provider.id === "ollamaCloud" && mainOllama
        ? { main: { instanceId: mainOllama[0], ...creditFields(mainOllama[0], mainOllama[1], spent) } }
        : {}),
    })),
  };
}

function statusOf(error: unknown): number {
  const status = error && typeof error === "object" ? (error as { status?: unknown }).status : undefined;
  return typeof status === "number" && [400, 404, 409].includes(status) ? status : 500;
}

export function createProviderAccountRoutes(deps: ProviderAccountRouteDeps): RouteHandler {
  // Device-code sign-ins in progress, by a random id: GitHub's device code
  // never leaves the server.
  const flows = new Map<string, { provider: string; deviceCode: string; expiresAt: number }>();
  const deviceFetch = deps.deviceFetch ?? fetch;
  return async ({ req, res, url, path, method, json, readBody }) => {
    const device = DEVICE.exec(path);
    const match = device ? null : ACCOUNT.exec(path);
    if (path !== "/api/provider-accounts" && !match && !device) return PASS;
    res.setHeader("cache-control", "no-store");
    if (deps.fromBot?.(req)) return json(res, 403, { error: "Bots cannot change provider accounts." });
    if (deps.disabled()) return json(res, 403, { error: "Provider accounts are managed by this server's administrator." });

    if (device) {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const now = Date.now();
      for (const [id, flow] of flows) if (flow.expiresAt <= now) flows.delete(id);
      const flowId = device[1];
      if (!flowId) {
        const body = await readBody(req, 1_024);
        const provider = accountProvider(body?.provider);
        if (provider?.kind !== "apiKey" || provider.deviceSignIn !== "githubCopilot") {
          return json(res, 400, { error: "This provider does not sign in with a device code." });
        }
        if (flows.size >= DEVICE_FLOWS_MAX) return json(res, 429, { error: "Too many sign-ins are waiting. Finish or cancel one first." });
        try {
          const code = await startCopilotDeviceSignIn(deviceFetch);
          const id = randomUUID();
          flows.set(id, { provider: provider.id, deviceCode: code.deviceCode, expiresAt: now + code.expiresIn * 1000 });
          return json(res, 200, { flowId: id, userCode: code.userCode, verificationUri: code.verificationUri, interval: code.interval, expiresIn: code.expiresIn });
        } catch {
          return json(res, 502, { error: "Could not reach GitHub to start the sign-in. Check the connection and try again." });
        }
      }
      const flow = flows.get(flowId);
      if (!flow) return json(res, 404, { error: "This sign-in expired. Start again." });
      const parsed = devicePollSchema.safeParse(await readBody(req, 4_096));
      if (!parsed.success) return json(res, 400, { error: "Enter an account name (up to 80 characters)." });
      const polled = await pollCopilotDeviceSignIn(flow.deviceCode, deviceFetch);
      if (polled.state === "pending") return json(res, 200, polled);
      flows.delete(flowId);
      if (polled.state === "failed") {
        return json(res, 200, { state: "failed", error: polled.reason === "denied" ? "The sign-in was cancelled on GitHub."
          : polled.reason === "expired" ? "The code expired. Start again." : "GitHub gave an unexpected answer. Start again." });
      }
      // Prove the account has a Copilot plan before adding it.
      try {
        await exchangeCopilotToken(polled.token, deviceFetch);
      } catch (error) {
        return json(res, 200, { state: "failed", error: error instanceof CopilotAuthError ? error.message : COPILOT_NO_PLAN });
      }
      const provider = accountProvider(flow.provider);
      if (provider?.kind !== "apiKey") return json(res, 400, { error: "Choose a provider from the list." });
      if (!deps.lock()) return json(res, 409, { error: "Provider settings are already being updated." });
      try {
        const created = newApiKeyAccount(deps.config(), provider, parsed.data.displayName, deps.dataDir);
        if (!parsed.data.sealed) saveInstanceKey(created.instanceId, polled.token, { external: false });
        try {
          await deps.persist(created.instanceId, created.instances);
        } catch (error) {
          removeInstanceKey(created.instanceId);
          throw error;
        }
        if (parsed.data.owner) deps.setOwner?.(created.instanceId, parsed.data.owner);
        return json(res, 201, { state: "done", instanceId: created.instanceId, ...(parsed.data.sealed ? { key: polled.token } : {}), ...await listing(deps) });
      } catch (error) {
        const status = statusOf(error);
        return json(res, status, { error: status === 500 ? "Could not add the account." : (error as Error).message });
      } finally {
        deps.unlock();
      }
    }

    if (!match) {
      if (method === "GET") return json(res, 200, await listing(deps));
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
    }
    if (method !== "GET" && method !== "DELETE" && !String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
      return json(res, 415, { error: "content-type must be application/json" });
    }

    if (!match) {
      const parsed = addAccountSchema.safeParse(await readBody(req, 16_384));
      if (!parsed.success) return json(res, 400, { error: "Enter an account name (up to 80 characters)." });
      const body = parsed.data;
      const provider = accountProvider(body.provider);
      if (!provider) return json(res, 400, { error: "Choose a provider from the list." });
      const secret = body.key?.trim() ?? "";
      if (provider.kind === "signIn" && body.key !== undefined) return json(res, 400, { error: "This provider signs in instead of using a key." });
      if (provider.kind === "apiKey" && provider.keyless && body.key !== undefined) return json(res, 400, { error: "This provider needs no key." });
      if (provider.kind === "signIn" && (body.url !== undefined || body.model !== undefined)) return json(res, 400, { error: "This provider signs in instead." });
      if (provider.kind === "apiKey" && body.home !== undefined) return json(res, 400, { error: "API-key accounts have no sign-in folder." });
      if (body.test && provider.kind === "apiKey" && provider.keyTest && secret) {
        const verdict = await deps.checkKey({ provider: provider.keyTest.provider, key: secret, url: provider.keyTest.url });
        if (!verdict.ok) return json(res, 400, { error: "The provider did not accept that key.", verdict });
      }
      if (!deps.lock()) return json(res, 409, { error: "Provider settings are already being updated." });
      try {
        const created = provider.kind === "apiKey"
          ? newApiKeyAccount(deps.config(), provider, body.displayName, deps.dataDir, accountSetup(provider, body))
          : newSignInAccount(deps.config(), provider, body.displayName, deps.dataDir, body.home);
        if (secret) saveInstanceKey(created.instanceId, secret, { external: false });
        try {
          await deps.persist(created.instanceId, created.instances);
        } catch (error) {
          removeInstanceKey(created.instanceId);
          throw error;
        }
        // "This is my own account": marked Personal, so only the Private Bot uses it.
        if (body.owner) deps.setOwner?.(created.instanceId, body.owner);
        return json(res, 201, { instanceId: created.instanceId, ...await listing(deps) });
      } catch (error) {
        const status = statusOf(error);
        return json(res, status, { error: status === 500 ? "Could not add the account." : (error as Error).message });
      } finally {
        deps.unlock();
      }
    }

    const instanceId = match[1]!;
    const action = match[2];
    const instances = persistableInstanceConfigs(deps.config());
    const entry = Object.hasOwn(instances, instanceId) ? instances[instanceId] : undefined;
    const provider = entry ? accountProviderFor(entry) : undefined;

    if (action === "key") {
      if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
      const parsed = accountKeySchema.safeParse(await readBody(req, 16_384));
      if (!parsed.success) return json(res, 400, { error: "That does not look like an API key." });
      const secret = parsed.data.key.trim();
      // The desktop app clears its sealed copy after a removal; the account
      // is already gone, which is the outcome it asked for.
      if (!entry && !secret) {
        removeInstanceKey(instanceId);
        return json(res, 200, await listing(deps));
      }
      if (!entry || !provider) return json(res, 404, { error: "unknown account" });
      if (provider.kind !== "apiKey") return json(res, 400, { error: "This account signs in instead of using a key." });
      if (deps.busy(instanceId)) return json(res, 409, { error: "Wait for bots using this account to finish before changing its key." });
      if (!deps.lock()) return json(res, 409, { error: "Provider settings are already being updated." });
      try {
        saveInstanceKey(instanceId, secret, { external: url.searchParams.get("secretStorage") === "external" });
        await deps.persist(instanceId, instances);
        return json(res, 200, await listing(deps));
      } finally {
        deps.unlock();
      }
    }

    if (action === "test") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      if (!entry || provider?.kind !== "apiKey") return json(res, 404, { error: "unknown API-key account" });
      if (!provider.keyTest) return json(res, 400, { error: "This provider has no way to check a key without using it." });
      const body = await readBody(req, 16_384);
      if (body?.key !== undefined && typeof body.key !== "string") return json(res, 400, { error: "key must be a string" });
      const draft = typeof body?.key === "string" ? body.key.trim() : "";
      const secret = draft || instanceKeys().get(instanceId) || "";
      if (!secret) return json(res, 400, { error: "No key to test. Paste one or save one first." });
      return json(res, 200, await deps.checkKey({ provider: provider.keyTest.provider, key: secret, url: provider.keyTest.url }));
    }

    // Any engine on this computer can be renamed, not only an added account,
    // so two accounts of one provider can be told apart (Settings asks for a
    // name when nothing else does: shared/engine-choices.ts).
    if (!entry || (!provider && method !== "PATCH")) return json(res, 404, { error: "unknown account" });

    if (method === "PATCH") {
      const body = await readBody(req, 8_192);
      if (body && typeof body === "object" && Object.hasOwn(body, "planCreditUsd")) {
        const credit = planCreditSchema.safeParse(body);
        if (!credit.success) return json(res, 400, { error: "Enter the plan's monthly credit in dollars, more than 0." });
        const paidThrough = entry.account !== undefined ? provider : entry.driver === "ollamaCloud" ? accountProvider("ollamaCloud") : undefined;
        if (!paidThrough || planTerms(paidThrough).kind !== "includedCredit") {
          return json(res, 400, { error: "This account's plan has no included monthly credit." });
        }
        if (!deps.lock()) return json(res, 409, { error: "Provider settings are already being updated." });
        try {
          if (credit.data.planCreditUsd === null) delete entry.planCreditUsd;
          else entry.planCreditUsd = credit.data.planCreditUsd;
          await deps.persist(instanceId, instances);
          resetPlanCreditCache(); // show this month's use as of now
          return json(res, 200, await listing(deps));
        } finally {
          deps.unlock();
        }
      }
      const parsed = renameAccountSchema.safeParse(body);
      if (!parsed.success) return json(res, 400, { error: "Enter an account name (up to 80 characters)." });
      if (deps.busy(instanceId)) return json(res, 409, { error: "Wait for bots using this account to finish before renaming it." });
      if (!deps.lock()) return json(res, 409, { error: "Provider settings are already being updated." });
      try {
        entry.displayName = parsed.data.displayName;
        await deps.persist(instanceId, instances);
        return json(res, 200, await listing(deps));
      } finally {
        deps.unlock();
      }
    }

    if (method === "DELETE") {
      if (!removable(instanceId, entry)) return json(res, 400, { error: "This is the built-in sign-in for this app and cannot be removed." });
      if (deps.inUse(instanceId) || deps.busy(instanceId)) {
        return json(res, 409, { error: "Choose another account for the bots and default model using this account before removing it." });
      }
      if (!deps.lock()) return json(res, 409, { error: "Provider settings are already being updated." });
      try {
        delete instances[instanceId];
        await deps.persist(instanceId, instances);
        removeInstanceKey(instanceId);
        deps.forgetOwner?.(instanceId);
        return json(res, 200, await listing(deps));
      } finally {
        deps.unlock();
      }
    }

    return json(res, 405, { error: "method not allowed" });
  };
}
