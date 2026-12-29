// /api/provider-accounts over a real HTTP server with the real config,
// instance and key-store code: several accounts per provider, each its own
// engine instance with its own key or sign-in folder. Keys never reach
// config.json or a response.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR, instanceConfigs, saveConfig, type AppConfig } from "../config.ts";
import { json, readBody } from "../harness/http.ts";
import { INSTANCE_KEYS_FILE, instanceKeys, loadInstanceKeys } from "../instance-keys.ts";
import type { ProviderKeyKind } from "../provider-key-check.ts";
import { createProviderAccountRoutes } from "./provider-accounts.ts";
import { dispatchRoutes } from "./table.ts";

const KEY_A = `pplx-fixture-${"a".repeat(24)}`;
const KEY_B = `pplx-fixture-${"b".repeat(24)}`;
const servers: Server[] = [];
let dataDir = "";
let cfg: AppConfig = {};
let checks: Array<{ provider: ProviderKeyKind; key: string; url?: string }> = [];
let inUse = new Set<string>();
let owners = new Map<string, "company" | "personal">();

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "omb-provider-accounts-"));
  loadInstanceKeys(dataDir, {});
  rmSync(join(DATA_DIR, "config.json"), { force: true });
  cfg = { instances: { claude: { driver: "claudeAgent" }, codex: { driver: "codex" }, grok: { driver: "grokAgent" } } };
  checks = [];
  inUse = new Set();
  owners = new Map();
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  rmSync(dataDir, { recursive: true, force: true });
});

async function serve(options: { disabled?: boolean; deviceFetch?: typeof fetch } = {}) {
  let locked = false;
  const routes = [createProviderAccountRoutes({
    config: () => cfg,
    dataDir,
    describe: async () => Object.entries(instanceConfigs(cfg, {})).map(([instanceId, entry]) => ({
      instanceId, displayName: entry.displayName ?? instanceId, cliDefault: entry.driver === "codex" ? "codex" : "grok",
      snapshot: { state: "available", authenticated: false },
    })),
    persist: async (_instanceId, instances) => {
      saveConfig({ instances }, { replaceInstances: true });
      cfg.instances = instances;
    },
    lock: () => !locked && (locked = true),
    unlock: () => { locked = false; },
    inUse: (instanceId) => inUse.has(instanceId),
    busy: () => false,
    disabled: () => Boolean(options.disabled),
    owner: (instanceId) => ({ owner: owners.get(instanceId) ?? "company", locked: false }),
    setOwner: (instanceId, owner) => { owners.set(instanceId, owner); },
    fromBot: (req) => req.headers.authorization === "Bearer bot-token",
    ...(options.deviceFetch ? { deviceFetch: options.deviceFetch } : {}),
    checkKey: async (input) => {
      checks.push(input);
      return input.key === "rejected" ? { ok: false, reason: "rejected", status: 401 } : { ok: true, check: "models", models: ["m"] };
    },
  })];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, {
      req, res, url, path: url.pathname, method: req.method ?? "GET",
      auth: { kind: "loopback", scopes: ["admin", "client"] }, json, readBody,
    });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}${path}`, {
      method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) };
  };
}

const provider = (body: any, id: string) => body.providers.find((row: any) => row.id === id);
const savedConfig = () => readFileSync(join(DATA_DIR, "config.json"), "utf8");

describe("renaming any engine", () => {
  it("renames an engine that is not an added account (Hermes on Nous Portal), and nothing else about it", async () => {
    cfg.instances = { ...cfg.instances, hermes: { driver: "hermesAgent" } };
    const api = await serve();
    expect((await api("PATCH", "/api/provider-accounts/hermes", { displayName: "Studio" })).status).toBe(200);
    expect(instanceConfigs(cfg, {}).hermes).toMatchObject({ driver: "hermesAgent", displayName: "Studio" });
    expect((await api("DELETE", "/api/provider-accounts/hermes")).status).toBe(404);
    expect((await api("PATCH", "/api/provider-accounts/nope", { displayName: "Studio" })).status).toBe(404);
  });
});

describe("API-key accounts", () => {
  it("adds two Perplexity accounts as separate instances, each running on its own key", async () => {
    const api = await serve();
    const work = await api("POST", "/api/provider-accounts", { provider: "perplexity", displayName: "Work", key: KEY_A });
    const personal = await api("POST", "/api/provider-accounts", { provider: "perplexity", displayName: "Personal", key: KEY_B });
    expect([work.status, personal.status]).toEqual([201, 201]);
    const [a, b] = [work.body.instanceId, personal.body.instanceId];
    expect(a).toMatch(/^openai-compat-[0-9a-f-]{36}$/);
    expect(a).not.toBe(b);

    const live = instanceConfigs(cfg, {});
    expect(live[a]).toMatchObject({ driver: "openai-compat", displayName: "Work", account: "perplexity", icon: { kind: "preset", preset: "perplexity" },
      config: { url: "https://api.perplexity.ai", model: "sonar-pro", provider: "" }, environment: { PERPLEXITY_API_KEY: KEY_A } });
    expect(live[b].environment).toEqual({ PERPLEXITY_API_KEY: KEY_B });

    expect(savedConfig()).not.toContain(KEY_A);
    expect(savedConfig()).not.toContain(KEY_B);
    const listed = await api("GET", "/api/provider-accounts");
    expect(listed.text).not.toContain(KEY_A);
    expect(personal.text).not.toContain(KEY_B);
    expect(provider(listed.body, "perplexity").keyTest).toBeUndefined();
    expect(provider(listed.body, "openai").keyTest).toEqual({ provider: "openaiCompat", url: "https://api.openai.com/v1" });
    expect(provider(listed.body, "perplexity")).toMatchObject({ kind: "apiKey", accounts: [
      { instanceId: a, displayName: "Work", keyConfigured: true, removable: true },
      { instanceId: b, displayName: "Personal", keyConfigured: true, removable: true },
    ] });
  });

  it("renames, replaces a key sealed by the desktop app, and removes an account with its key", async () => {
    const api = await serve();
    const { body: { instanceId } } = await api("POST", "/api/provider-accounts", { provider: "mistral", displayName: "Team", key: KEY_A });
    expect(JSON.parse(readFileSync(join(dataDir, INSTANCE_KEYS_FILE), "utf8"))).toEqual({ [instanceId]: KEY_A });

    expect((await api("PATCH", `/api/provider-accounts/${instanceId}`, { displayName: "Team (billing)" })).status).toBe(200);
    expect(cfg.instances?.[instanceId]?.displayName).toBe("Team (billing)");

    const replaced = await api("PUT", `/api/provider-accounts/${instanceId}/key?secretStorage=external`, { key: KEY_B });
    expect(replaced.status).toBe(200);
    expect(existsSync(join(dataDir, INSTANCE_KEYS_FILE))).toBe(false);
    expect(instanceConfigs(cfg, {})[instanceId].environment).toEqual({ MISTRAL_API_KEY: KEY_B });

    inUse.add(instanceId);
    expect((await api("DELETE", `/api/provider-accounts/${instanceId}`)).status).toBe(409);
    inUse.clear();
    expect((await api("DELETE", `/api/provider-accounts/${instanceId}`)).status).toBe(200);
    expect(cfg.instances?.[instanceId]).toBeUndefined();
    expect(instanceKeys().has(instanceId)).toBe(false);
    // The desktop app's follow-up clear of its sealed copy is a no-op now.
    expect((await api("PUT", `/api/provider-accounts/${instanceId}/key`, { key: "" })).status).toBe(200);
    expect((await api("PUT", `/api/provider-accounts/${instanceId}/key`, { key: KEY_A })).status).toBe(404);
  });

  it("checks a key with the provider's own test before adding, and never for Perplexity", async () => {
    const api = await serve();
    const refused = await api("POST", "/api/provider-accounts", { provider: "openai", displayName: "Main", key: "rejected", test: true });
    expect(refused.status).toBe(400);
    expect(Object.keys(cfg.instances ?? {})).toEqual(["claude", "codex", "grok"]);
    const added = await api("POST", "/api/provider-accounts", { provider: "openai", displayName: "Main", key: KEY_A, test: true });
    expect(added.status).toBe(201);
    expect(checks.at(-1)).toEqual({ provider: "openaiCompat", key: KEY_A, url: "https://api.openai.com/v1" });
    expect((await api("POST", `/api/provider-accounts/${added.body.instanceId}/test`, {})).body).toMatchObject({ ok: true });
    expect(checks.at(-1)?.key).toBe(KEY_A);

    const pplx = await api("POST", "/api/provider-accounts", { provider: "perplexity", displayName: "Research", key: KEY_B, test: true });
    expect(pplx.status).toBe(201);
    expect(checks).toHaveLength(3);
    expect((await api("POST", `/api/provider-accounts/${pplx.body.instanceId}/test`, {})).status).toBe(400);
  });
});

describe("sign-in accounts", () => {
  it("gives each Codex and Grok account its own home folder and refuses a folder already in use", async () => {
    const api = await serve();
    const one = await api("POST", "/api/provider-accounts", { provider: "codex", displayName: "Work ChatGPT" });
    const two = await api("POST", "/api/provider-accounts", { provider: "codex", displayName: "Home ChatGPT" });
    const homeOne = cfg.instances?.[one.body.instanceId]?.environment?.CODEX_HOME;
    const homeTwo = cfg.instances?.[two.body.instanceId]?.environment?.CODEX_HOME;
    expect(homeOne).toBe(join(dataDir, "providers", one.body.instanceId));
    expect(homeTwo).not.toBe(homeOne);
    expect(existsSync(homeOne!)).toBe(true);
    const reused = await api("POST", "/api/provider-accounts", { provider: "codex", displayName: "Copy", home: homeOne });
    expect(reused.status).toBe(409);

    const grok = await api("POST", "/api/provider-accounts", { provider: "grok", displayName: "SuperGrok" });
    const grokHome = cfg.instances?.[grok.body.instanceId]?.environment?.GROK_HOME;
    expect(grokHome).toBe(join(dataDir, "providers", grok.body.instanceId));
    expect((await api("POST", "/api/provider-accounts", { provider: "grok", displayName: "Again", home: grokHome })).status).toBe(409);

    const listed = provider((await api("GET", "/api/provider-accounts")).body, "codex");
    expect(listed.accounts.map((row: any) => [row.instanceId, row.removable])).toEqual([
      ["codex", false], [one.body.instanceId, true], [two.body.instanceId, true],
    ]);
    const added = listed.accounts.find((row: any) => row.instanceId === one.body.instanceId);
    // POSIX shells take an env prefix; Windows gets a PowerShell block (provider-accounts.ts).
    expect(added.signInCommand).toContain(process.platform === "win32" ? `$env:CODEX_HOME = '${homeOne}'` : `CODEX_HOME='${homeOne}'`);
    expect(added.signInCommand).toContain("'login'");
    expect((await api("DELETE", "/api/provider-accounts/codex")).status).toBe(400);
  });

  it("adds a Claude subscription in its own configuration folder, which never gets the workspace API key", async () => {
    cfg.anthropic = { key: "sk-ant-workspace" };
    const api = await serve();
    const added = await api("POST", "/api/provider-accounts", { provider: "claude", displayName: "Second Max" });
    expect(added.status).toBe(201);
    const live = instanceConfigs(cfg, {});
    expect(live[added.body.instanceId].config).toMatchObject({ configDir: join(dataDir, "providers", added.body.instanceId) });
    expect(live[added.body.instanceId].environment).toEqual({});
    expect(live.claude.environment).toEqual({ ANTHROPIC_API_KEY: "sk-ant-workspace" });
    expect((await api("POST", "/api/provider-accounts", { provider: "claude", displayName: "Keyed", key: KEY_A })).status).toBe(400);
  });
});

describe("Google Gemini, Kimi and Droid subscriptions (Settings > Subscriptions)", () => {
  it("adds a company Workspace and a personal Google account as two Gemini engines, each its own Google sign-in", async () => {
    cfg.instances = { ...cfg.instances, antigravity: { driver: "antigravityAgent" } };
    const api = await serve();
    const work = await api("POST", "/api/provider-accounts", { provider: "gemini", displayName: "Chibitek Workspace", owner: "company" });
    const home = await api("POST", "/api/provider-accounts", { provider: "gemini", displayName: "My Google", owner: "personal" });
    expect([work.status, home.status]).toEqual([201, 201]);
    // Antigravity keeps a Google profile per instance: no folder, no environment.
    for (const id of [work.body.instanceId, home.body.instanceId]) {
      expect(cfg.instances?.[id]).toEqual({ driver: "antigravityAgent", displayName: id === work.body.instanceId ? "Chibitek Workspace" : "My Google", account: "gemini" });
    }
    expect(owners.get(work.body.instanceId)).toBe("company");
    expect(owners.get(home.body.instanceId)).toBe("personal");
    const gemini = provider((await api("GET", "/api/provider-accounts")).body, "gemini");
    expect(gemini).toMatchObject({ kind: "signIn", billing: "subscription", driver: "antigravityAgent" });
    // The built-in Antigravity engine is listed too, so the person signs in to it here.
    expect(gemini.accounts.map((row: any) => [row.instanceId, row.owner, row.removable, row.signInCommand])).toEqual([
      ["antigravity", "company", false, undefined],
      [work.body.instanceId, "company", true, undefined],
      [home.body.instanceId, "personal", true, undefined],
    ]);
    expect((await api("POST", "/api/provider-accounts", { provider: "gemini", displayName: "Folder", home: "~/x" })).status).toBe(400);
  });

  it("gives each added Kimi and Droid account its own folder and a command that signs in there", async () => {
    const api = await serve();
    const kimi = await api("POST", "/api/provider-accounts", { provider: "kimi", displayName: "Kimi personal", owner: "personal" });
    const kimiHome = cfg.instances?.[kimi.body.instanceId]?.environment?.KIMI_CODE_HOME;
    expect(kimiHome).toBe(join(dataDir, "providers", kimi.body.instanceId));
    const droid = await api("POST", "/api/provider-accounts", { provider: "droid", displayName: "Factory work" });
    expect(cfg.instances?.[droid.body.instanceId]?.environment?.FACTORY_HOME_OVERRIDE).toBe(join(dataDir, "providers", droid.body.instanceId));
    const listing = (await api("GET", "/api/provider-accounts")).body;
    expect(provider(listing, "kimi").accounts[0].signInCommand).toContain(`KIMI_CODE_HOME='${kimiHome}'`);
    expect(provider(listing, "kimi").accounts[0].owner).toBe("personal");
  });
});

describe("guards", () => {
  it("refuses bots, hosted-model servers, unknown providers and non-JSON writes", async () => {
    const api = await serve();
    expect((await api("GET", "/api/provider-accounts", undefined, { authorization: "Bearer bot-token" })).status).toBe(403);
    expect((await api("POST", "/api/provider-accounts", { provider: "nope", displayName: "x" })).status).toBe(400);
    expect((await api("POST", "/api/provider-accounts", { provider: "mistral", displayName: "" })).status).toBe(400);
    expect((await api("POST", "/api/provider-accounts", {}, { "content-type": "text/plain" })).status).toBe(415);
    const hosted = await serve({ disabled: true });
    expect((await hosted("GET", "/api/provider-accounts")).status).toBe(403);
  });
});

describe("included monthly credit (Ollama Team)", () => {
  it("sets, lists and clears an Ollama account's monthly credit, counted against this month's ledger", async () => {
    const { appendUsage, flushUsageLedger } = await import("../usage-ledger.ts");
    const { resetPlanCreditCache } = await import("../plan-credit.ts");
    resetPlanCreditCache();
    const api = await serve();
    const added = await api("POST", "/api/provider-accounts", { provider: "ollamaCloud", displayName: "Team", key: "ollama-fixture-key" });
    expect(added.status).toBe(201);
    const instanceId = added.body.instanceId as string;
    await appendUsage(dataDir, {
      botId: "b1", botName: "Writer", threadId: "t1", instanceId, driverKind: "ollamaCloud", model: "kimi-k3",
      input: 10, output: 10, costUsd: 250, trigger: { kind: "owner" },
    });
    await flushUsageLedger(dataDir);

    const before = provider((await api("GET", "/api/provider-accounts")).body, "ollamaCloud").accounts[0];
    expect(before.planCredit).toBeUndefined();

    const set = await api("PATCH", `/api/provider-accounts/${instanceId}`, { planCreditUsd: 1000 });
    expect(set.status).toBe(200);
    const row = provider(set.body, "ollamaCloud").accounts[0];
    expect(row.planCreditUsd).toBe(1000);
    expect(row.planCredit).toEqual({ monthlyCreditUsd: 1000, spentUsd: 250, leftUsd: 750, billing: "subscription" });
    expect(JSON.parse(savedConfig()).instances[instanceId].planCreditUsd).toBe(1000);
    expect(savedConfig()).not.toContain("ollama-fixture-key");

    expect((await api("PATCH", `/api/provider-accounts/${instanceId}`, { planCreditUsd: -5 })).status).toBe(400);
    expect((await api("PATCH", `/api/provider-accounts/${instanceId}`, { planCreditUsd: "lots" })).status).toBe(400);

    const cleared = await api("PATCH", `/api/provider-accounts/${instanceId}`, { planCreditUsd: null });
    expect(provider(cleared.body, "ollamaCloud").accounts[0].planCredit).toBeUndefined();
    expect(JSON.parse(savedConfig()).instances[instanceId].planCreditUsd).toBeUndefined();
  });

  it("refuses a credit on a plan without one", async () => {
    const api = await serve();
    const added = await api("POST", "/api/provider-accounts", { provider: "perplexity", displayName: "Search", key: KEY_A });
    expect((await api("PATCH", `/api/provider-accounts/${added.body.instanceId}`, { planCreditUsd: 100 })).status).toBe(400);
    expect((await api("PATCH", "/api/provider-accounts/claude", { planCreditUsd: 100 })).status).toBe(400);
  });
});

describe("GitHub Copilot device-code sign-in", () => {
  const GITHUB_TOKEN = `ghu_fixture${"c".repeat(30)}`;
  /** GitHub's three endpoints, answering in order: the device code, then
   * the given poll answers, then the Copilot token exchange. */
  function github(polls: Array<Record<string, unknown>>, exchangeStatus = 200) {
    const calls: string[] = [];
    const impl = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/login/device/code")) {
        return Response.json({ device_code: "device-fixture", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", interval: 1, expires_in: 900 });
      }
      if (url.endsWith("/login/oauth/access_token")) return Response.json(polls.shift() ?? { error: "authorization_pending" });
      if (url.endsWith("/copilot_internal/v2/token")) {
        return exchangeStatus === 200
          ? Response.json({ token: "tid=fixture", expires_at: Math.floor(Date.now() / 1000) + 1800, endpoints: { api: "https://api.individual.githubcopilot.com" } })
          : new Response("{}", { status: exchangeStatus });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    return { impl, calls };
  }

  it("lists Copilot as a device sign-in and refuses other providers", async () => {
    const call = await serve({ deviceFetch: github([]).impl });
    const listing = await call("GET", "/api/provider-accounts");
    expect(provider(listing.body, "githubCopilot")).toMatchObject({ kind: "apiKey", billing: "subscription", deviceSignIn: "githubCopilot" });
    expect((await call("POST", "/api/provider-accounts/device", { provider: "openrouter" })).status).toBe(400);
  });

  it("adds the account once GitHub approves, keeping the token out of config and responses", async () => {
    const { impl } = github([{ error: "authorization_pending" }, { access_token: GITHUB_TOKEN }]);
    const call = await serve({ deviceFetch: impl });
    const started = await call("POST", "/api/provider-accounts/device", { provider: "githubCopilot" });
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({ userCode: "ABCD-1234", verificationUri: "https://github.com/login/device" });
    expect(started.text).not.toContain("device-fixture");
    const path = `/api/provider-accounts/device/${started.body.flowId}`;
    expect((await call("POST", path, { displayName: "Copilot (work)" })).body).toEqual({ state: "pending" });
    const done = await call("POST", path, { displayName: "Copilot (work)", owner: "personal" });
    expect(done.status).toBe(201);
    expect(done.text).not.toContain(GITHUB_TOKEN);
    const account = provider(done.body, "githubCopilot").accounts[0];
    expect(account).toMatchObject({ instanceId: done.body.instanceId, displayName: "Copilot (work)", keyConfigured: true, owner: "personal" });
    expect(instanceKeys().get(done.body.instanceId)).toBe(GITHUB_TOKEN);
    expect(savedConfig()).not.toContain(GITHUB_TOKEN);
    expect(cfg.instances?.[done.body.instanceId]).toMatchObject({ driver: "openai-compat", account: "githubCopilot", config: { auth: "githubCopilot" } });
    // The flow is spent.
    expect((await call("POST", path, { displayName: "again" })).status).toBe(404);
  });

  it("hands the token back once only when the desktop app seals it itself", async () => {
    const call = await serve({ deviceFetch: github([{ access_token: GITHUB_TOKEN }]).impl });
    const started = await call("POST", "/api/provider-accounts/device", { provider: "githubCopilot" });
    const done = await call("POST", `/api/provider-accounts/device/${started.body.flowId}`, { displayName: "Copilot", sealed: true });
    expect(done.status).toBe(201);
    expect(done.body.key).toBe(GITHUB_TOKEN);
    expect(instanceKeys().has(done.body.instanceId)).toBe(false);
    expect(existsSync(join(dataDir, INSTANCE_KEYS_FILE))).toBe(false);
  });

  it("adds nothing when the GitHub account has no Copilot plan", async () => {
    const call = await serve({ deviceFetch: github([{ access_token: GITHUB_TOKEN }], 404).impl });
    const started = await call("POST", "/api/provider-accounts/device", { provider: "githubCopilot" });
    const result = await call("POST", `/api/provider-accounts/device/${started.body.flowId}`, { displayName: "Copilot" });
    expect(result.body.state).toBe("failed");
    expect(result.body.error).toMatch(/no active Copilot plan/);
    expect(provider((await call("GET", "/api/provider-accounts")).body, "githubCopilot").accounts).toEqual([]);
  });

  it("reports a sign-in cancelled on GitHub, and refuses bots", async () => {
    const call = await serve({ deviceFetch: github([{ error: "access_denied" }]).impl });
    const started = await call("POST", "/api/provider-accounts/device", { provider: "githubCopilot" });
    expect((await call("POST", `/api/provider-accounts/device/${started.body.flowId}`, { displayName: "x" })).body)
      .toEqual({ state: "failed", error: "The sign-in was cancelled on GitHub." });
    expect((await call("POST", "/api/provider-accounts/device", { provider: "githubCopilot" }, { authorization: "Bearer bot-token" })).status).toBe(403);
  });
});

describe("a provider that needs no key (Pollinations)", () => {
  it("adds with no key, lists as ready with no key field, and refuses a key", async () => {
    const api = await serve();
    expect((await api("POST", "/api/provider-accounts", { provider: "pollinationsFree", displayName: "Pollinations", key: "x" })).status).toBe(400);
    const added = await api("POST", "/api/provider-accounts", { provider: "pollinationsFree", displayName: "Pollinations" });
    expect(added.status).toBe(201);
    expect(instanceConfigs(cfg, {})[added.body.instanceId]).toMatchObject({ driver: "openai-compat", account: "pollinationsFree",
      config: { url: "https://text.pollinations.ai/openai", key: "anonymous", model: "openai-fast" } });
    expect(instanceKeys().has(added.body.instanceId)).toBe(false);
    const row = provider((await api("GET", "/api/provider-accounts")).body, "pollinationsFree");
    expect(row).toMatchObject({ kind: "apiKey", billing: "free", keyless: true, accounts: [{ instanceId: added.body.instanceId, keyConfigured: true }] });
    expect(row.keyTest).toBeUndefined();
  });
});

describe("a provider that asks for its own address (Azure OpenAI)", () => {
  it("saves the resource address and deployment with the key, and refuses a wrong address", async () => {
    const api = await serve();
    const bad = await api("POST", "/api/provider-accounts", { provider: "azureOpenai", displayName: "Azure", key: "k", url: "https://example.com/openai/v1", model: "d" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain("your-resource.openai.azure.com");
    const added = await api("POST", "/api/provider-accounts", { provider: "azureOpenai", displayName: "Azure", key: "k", url: "https://example.openai.azure.com/openai/v1/", model: "gpt-5.4-mini" });
    expect(added.status).toBe(201);
    expect(instanceConfigs(cfg, {})[added.body.instanceId]).toMatchObject({ account: "azureOpenai",
      config: { url: "https://example.openai.azure.com/openai/v1", model: "gpt-5.4-mini", apiKeyEnv: "AZURE_OPENAI_API_KEY" } });
    expect(provider((await api("GET", "/api/provider-accounts")).body, "azureOpenai").setup.model.required).toBe(true);
    expect((await api("POST", "/api/provider-accounts", { provider: "claude", displayName: "c", url: "https://x" })).status).toBe(400);
  });
});
