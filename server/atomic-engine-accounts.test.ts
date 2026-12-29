import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { describe, expect, it } from "vitest";

import { ACCOUNTS_ENV, atomicEngineAccounts, writeAtomicEngineAccountsFile, listAccountsForClass } from "./atomic-engine-accounts.ts";
import type { EngineOwner } from "../shared/personal-bot.ts";
import type { InstanceConfigMap } from "./contracts.ts";
import { applyAtomicEngineAccounts } from "./drivers/acp/custom.ts";

const instances: InstanceConfigMap = {
  grok: { driver: "grokAgent" },
  "atomic-engine": { driver: "customAcp", displayName: "Atomic Engine", config: { cli: "atomic acp" } },
  ollamaCloud: { driver: "ollamaCloud", displayName: "Ollama Cloud", environment: { OLLAMA_API_KEY: "ollama-key" } },
  codex: { driver: "codex" },
  claude: { driver: "claudeAgent" },
  "claude-2": { driver: "claudeAgent", displayName: "Claude (second)", account: "claude", config: { configDir: "/tmp/claude-2" } },
  "anthropic-api": { driver: "claudeAgent", displayName: "Anthropic API", account: "anthropic", environment: { ANTHROPIC_API_KEY: "sk-ant-api" } },
  "personal-claude": { driver: "claudeAgent", displayName: "Mine", account: "claude", config: { configDir: "/tmp/mine" } },
  "openai-api": { driver: "openai-compat", account: "openai", environment: { OPENAI_API_KEY: "sk-openai" } },
};

const owner = (id: string): EngineOwner => (id === "personal-claude" ? "personal" : "company");

describe("Atomic Engine accounts", () => {
  it("names the company's subscriptions in failover order, never a pay-per-use key", () => {
    const { accounts } = atomicEngineAccounts({ instances, engineInstanceId: "atomic-engine", owner });
    expect(accounts.map((a) => a.id)).toEqual(["claude", "claude-2", "codex", "ollamaCloud"]);
    expect(accounts[0]).toMatchObject({ provider: "anthropic", kind: "claude-code", model: "claude-opus-5" }); // Chibi's Plata rung, not Añejo Sonnet 5
    expect(accounts[0]!.home).toBeUndefined(); // the default login: Claude Code's own Keychain item
    expect(accounts[1]!.home).toBe(normalize("/tmp/claude-2"));
    expect(accounts[2]).toMatchObject({ provider: "openai-codex", kind: "codex-cli" });
    expect(accounts.some((a) => a.id === "anthropic-api" || a.id === "openai-api")).toBe(false);
  });

  it("passes a Nous Portal key as the Nous subscription, on the engine's nous-api provider", () => {
    const withNous: InstanceConfigMap = {
      ...instances,
      "nous-1": { driver: "openai-compat", displayName: "Nous Research", account: "nous", environment: { NOUS_API_KEY: "nous-portal-key" } },
      "nous-empty": { driver: "openai-compat", account: "nous", environment: { NOUS_API_KEY: " " } },
    };
    const { accounts, env } = atomicEngineAccounts({ instances: withNous, engineInstanceId: "atomic-engine", owner });
    const nous = accounts.find((a) => a.id === "nous-1");
    expect(nous).toMatchObject({ provider: "nous-api", kind: "api-key", billing: "subscription",
      baseUrl: "https://inference-api.nousresearch.com/v1", model: "Hermes-4-405B" });
    expect(env[nous!.keyEnv!]).toBe("nous-portal-key");
    expect(accounts.some((a) => a.id === "nous-empty")).toBe(false);
    expect(env[ACCOUNTS_ENV]).not.toContain("nous-portal-key");
    // Still after the sign-ins: subscriptions by kind, keys last.
    expect(accounts.map((a) => a.id)).toEqual(["claude", "claude-2", "codex", "ollamaCloud", "nous-1"]);
  });

  it("passes every flat-price plan key Atomic knows, on the engine's own providers", () => {
    const withPlans: InstanceConfigMap = {
      ...instances,
      minimax: { driver: "minimax", displayName: "MiniMax M Plan", account: "minimaxPlan", config: { url: "https://api.minimax.io/v1" }, environment: { MINIMAX_API_KEY: "sk-cp-plan" } },
      zai: { driver: "openai-compat", displayName: "Z.ai", account: "zai", config: { url: "https://api.z.ai/api/coding/paas/v4", model: "glm-5.3" }, environment: { ZAI_API_KEY: "zai-plan" } },
      opencode: { driver: "opencodeGo", displayName: "OpenCode Go", account: "opencodeGo", environment: { OPENCODE_API_KEY: "oc-go" } },
      "kimi-code": { driver: "kimiAgent", displayName: "Kimi Code", account: "kimi" },
    };
    const { accounts, env } = atomicEngineAccounts({ instances: withPlans, engineInstanceId: "atomic-engine", owner });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    // MiniMax: the engine's MiniMax provider speaks Anthropic's API, so the
    // instance's OpenAI-style url is not passed.
    expect(byId.get("minimax")).toEqual(expect.objectContaining({ provider: "minimax", kind: "api-key", billing: "subscription", model: "MiniMax-M3" }));
    expect(byId.get("minimax")!.baseUrl).toBeUndefined();
    expect(byId.get("zai")).toMatchObject({ provider: "zai", baseUrl: "https://api.z.ai/api/coding/paas/v4", model: "glm-5.3" });
    expect(byId.get("opencode")).toMatchObject({ provider: "opencode-go", kind: "api-key" });
    // OpenCode Go lists its models live: no model, so it is named for the
    // engine's pool but is not a step in its fallback chain.
    expect(byId.get("opencode")!.model).toBeUndefined();
    expect(env[byId.get("opencode")!.keyEnv!]).toBe("oc-go");
    // Sign-ins the engine cannot read yet, and pay-per-use keys, stay out.
    expect(byId.has("kimi-code") || byId.has("grok") || byId.has("openai-api")).toBe(false);
    expect(env[ACCOUNTS_ENV]).not.toMatch(/sk-cp-plan|zai-plan|oc-go/);
  });

  it("class Auto: each account runs its best model in the asked class, and the asked class goes first", () => {
    const classModels = [
      { modelClass: "Mezcal" as const, runs: [{ driverKind: "claudeAgent", model: "claude-opus-5-5" }] },
      { modelClass: "Plata" as const, runs: [{ driverKind: "claudeAgent", model: "claude-opus-5" }] },
      { modelClass: "Reposado" as const, runs: [{ driverKind: "codex", model: "gpt-6-sol" }, { driverKind: "ollamaCloud", model: "kimi-k3:cloud" }] },
    ];
    const plata = atomicEngineAccounts({ instances, engineInstanceId: "atomic-engine", owner, classModels, classOrder: ["Plata", "Reposado", "Añejo", "Mezcal"] });
    // Claude has a Plata model; Codex and Ollama fall to Reposado, their nearest class.
    expect(plata.accounts.map((a) => [a.id, a.model, a.modelClass])).toEqual([
      ["claude", "claude-opus-5", "Plata"], ["claude-2", "claude-opus-5", "Plata"],
      ["codex", "gpt-6-sol", "Reposado"], ["ollamaCloud", "kimi-k3", "Reposado"],
    ]);
    // Asked for Reposado: Codex and Ollama Cloud lead; Claude's nearest is above (Plata).
    const reposado = atomicEngineAccounts({ instances, engineInstanceId: "atomic-engine", owner, classModels, classOrder: ["Reposado", "Añejo", "Plata", "Mezcal"] });
    expect(reposado.accounts.map((a) => a.id)).toEqual(["codex", "ollamaCloud", "claude", "claude-2"]);
    // Without grades, the fixed models and the kind order hold.
    expect(atomicEngineAccounts({ instances, engineInstanceId: "atomic-engine", owner }).accounts.every((a) => a.modelClass === undefined)).toBe(true);
  });

  it("keeps company and personal accounts apart", () => {
    const personal = atomicEngineAccounts({ instances, engineInstanceId: "atomic-engine", owner: (id): EngineOwner => (id === "atomic-engine" || id === "personal-claude" ? "personal" : "company") });
    expect(personal.accounts.map((a) => a.id)).toEqual(["personal-claude"]);
  });

  it("passes keys only in the child environment, by a name the manifest gives", () => {
    const { accounts, env } = atomicEngineAccounts({ instances, engineInstanceId: "atomic-engine", owner });
    const ollama = accounts.find((a) => a.id === "ollamaCloud")!;
    expect(ollama.keyEnv).toBeDefined();
    expect(env[ollama.keyEnv!]).toBe("ollama-key");
    expect(env[ACCOUNTS_ENV]).not.toContain("ollama-key");
  });

  it("tells the engine when an account rests in Atomic", () => {
    const until = Date.now() + 60_000;
    const { accounts } = atomicEngineAccounts({ instances, engineInstanceId: "atomic-engine", owner, restingUntil: (id) => (id === "claude" ? until : undefined) });
    expect(accounts[0]!.restingUntil).toBe(until);
    expect(accounts[1]!.restingUntil).toBeUndefined();
  });

  it("writes a secret-free, private copy for a standalone atomic", () => {
    const home = mkdtempSync(join(tmpdir(), "atomic-engine-home-"));
    const { accounts } = atomicEngineAccounts({ instances, engineInstanceId: "atomic-engine", owner, restingUntil: () => Date.now() + 1000 });
    writeAtomicEngineAccountsFile(home, accounts);
    const path = join(home, "atomic-accounts.json");
    const text = readFileSync(path, "utf8");
    expect(text).not.toContain("ollama-key");
    expect(text).not.toContain("restingUntil");
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("re-lists the accounts for the class a turn asks for, dropping the keys of the first list", () => {
    const asked: unknown[] = [];
    const env: Record<string, string | undefined> = { [ACCOUNTS_ENV]: "[]", ATOMIC_ACCOUNT_KEY_9: "old", PATH: "/bin" };
    const accounts = (modelClass?: string) => { asked.push(modelClass); return { accounts: [], env: { [ACCOUNTS_ENV]: "[1]", ATOMIC_ACCOUNT_KEY_0: "new" } }; };
    listAccountsForClass(env, "Reposado", accounts);
    expect(asked).toEqual(["Reposado"]);
    expect(env).toEqual({ [ACCOUNTS_ENV]: "[1]", ATOMIC_ACCOUNT_KEY_0: "new", PATH: "/bin" });
    const other = { PATH: "/bin" };
    listAccountsForClass(other, "Reposado", accounts);
    expect(other).toEqual({ PATH: "/bin" });
  });

  it("only the Atomic Engine launch gets the accounts", () => {
    const home = mkdtempSync(join(tmpdir(), "atomic-engine-home-"));
    const result = atomicEngineAccounts({ instances, engineInstanceId: "atomic-engine", owner });
    const env: Record<string, string | undefined> = { HERMES_HOME: home };
    applyAtomicEngineAccounts(env, "atomic-engine", "atomic acp", () => result);
    expect(env[ACCOUNTS_ENV]).toBeDefined();
    const other: Record<string, string | undefined> = {};
    applyAtomicEngineAccounts(other, "my-agent", "my-agent acp", () => result);
    expect(other[ACCOUNTS_ENV]).toBeUndefined();
  });
});
