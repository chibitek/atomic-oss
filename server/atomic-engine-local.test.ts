import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ACCOUNTS_ENV, atomicEngineAccounts } from "./atomic-engine-accounts.ts";
import { localPicks, rememberLocalModels, rememberedLocalModels } from "./atomic-engine-local.ts";
import type { MemoryInfo } from "./local-model-memory.ts";
import type { LocalModel } from "./local-models-mode.ts";
import type { InstanceConfigMap } from "./contracts.ts";

describe("local model servers on Atomic Engine's chain", () => {
  const GB = 1024 ** 3;
  const row = (id: string, sizeGb: number, extra: Partial<LocalModel> = {}): LocalModel =>
    ({ id, sizeBytes: Math.round(sizeGb * GB), loaded: false, capabilities: ["completion", "tools"], contextTokens: 16384, ...extra });
  // Not measured: a server with a small model, a larger one that is loaded, one too big for the machine, and one that cannot use tools.
  const models = [
    row("ollama::llama4:8b", 8),
    row("ollama::qwen4:32b", 19, { loaded: true }),
    row("ollama::giant:400b", 90),
    row("ollama::chat-only:70b", 40, { capabilities: ["completion"] }),
    row("local_ollama::qwen4:32b", 19), // the same server under its second id
    row("lmstudio::gemma-5", 12),
  ];
  const memory: MemoryInfo = { total: 64 * GB, pressure: "normal", kvCacheType: "q8_0" };

  it("picks one model per running host: the largest that fits and can use tools, not the first listed", () => {
    expect(localPicks(models, memory, false).map((pick) => [pick.host.id, pick.model])).toEqual([["ollama", "qwen4:32b"], ["lmstudio", "gemma-5"]]);
    // An always-on computer gives local models half of memory: 32 GB leaves the 19 GB model (28.5 GB with its cache) in, and a 22 GB one out.
    expect(localPicks([row("ollama::big:30b", 22), row("ollama::mid:14b", 9)], memory, true).map((pick) => pick.model)).toEqual(["mid:14b"]);
    expect(localPicks([row("ollama::big:30b", 22), row("ollama::mid:14b", 9)], memory, false).map((pick) => pick.model)).toEqual(["big:30b"]);
    expect(localPicks([], memory, false)).toEqual([]);
  });

  it("keeps the latest read of the servers and picks from it with the memory of the moment", () => {
    rememberLocalModels([row("ollama::tiny:1b", 1), row("ollama::small:2b", 2)]);
    expect(rememberedLocalModels(memory).map((pick) => pick.model)).toEqual(["small:2b"]);
    expect(rememberedLocalModels({ ...memory, pressure: "warn" }).map((pick) => pick.model)).toEqual(["tiny:1b"]);
    rememberLocalModels([]);
    expect(rememberedLocalModels()).toEqual([]);
  });

  it("names them after every subscription, keyed only in the child environment", () => {
    const instances: InstanceConfigMap = {
      codex: { driver: "codex" },
      claude: { driver: "claudeAgent" },
      "openai-api": { driver: "openai-compat", account: "openai", environment: { OPENAI_API_KEY: "sk-openai" } },
    };
    const { accounts, env } = atomicEngineAccounts({ instances, engineInstanceId: "atomic-engine", owner: () => "company", local: localPicks(models, memory, false) });
    expect(accounts.map((a) => [a.id, a.kind])).toEqual([
      ["claude", "claude-code"], ["codex", "codex-cli"], ["local-ollama", "local"], ["local-lmstudio", "local"],
    ]);
    expect(accounts[2]).toMatchObject({ provider: "custom", billing: "local", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen4:32b" });
    expect(env[accounts[2]!.keyEnv!]).toBe("ollama");
    expect(accounts.some((a) => a.id === "openai-api")).toBe(false); // pay-per-use still never passed
    expect(JSON.parse(env[ACCOUNTS_ENV]!).accounts.at(-1)).not.toHaveProperty("key");
  });

  // "Use cloud based when best" (Erick, 2026-12-01), read simply: the chain names a local rung only when a
  // local model fits the budget; otherwise it ends at the subscriptions and the engine reaches Atomic's
  // existing pay-per-use notice. No cloud account is added here, and local-only mode never reads this chain.
  const instances: InstanceConfigMap = { codex: { driver: "codex" }, claude: { driver: "claudeAgent" } };
  it.each([
    { name: "a model fits: the local rung follows every subscription", models: [row("ollama::qwen4:32b", 19)], total: 64, ids: ["claude", "codex", "local-ollama"] },
    { name: "the only model is over the budget: no local rung, the subscriptions are the whole chain", models: [row("ollama::giant:400b", 90)], total: 64, ids: ["claude", "codex"] },
    { name: "the same model on a bigger machine: the rung is back", models: [row("ollama::giant:400b", 90)], total: 256, ids: ["claude", "codex", "local-ollama"] },
    { name: "a 262,144-token model is sized at the 131,072 cap, so it fits", models: [row("ollama::long:14b", 14, { contextTokens: 262144, kvElementsPerToken: 40960 })], total: 34, ids: ["claude", "codex", "local-ollama"] },
    { name: "no local server answered: subscriptions only", models: [] as LocalModel[], total: 64, ids: ["claude", "codex"] },
  ])("$name", ({ models, total, ids }) => {
    const local = localPicks(models, { total: total * GB, pressure: "normal", kvCacheType: "q8_0" }, false);
    expect(atomicEngineAccounts({ instances, engineInstanceId: "atomic-engine", owner: () => "company", local }).accounts.map((account) => account.id)).toEqual(ids);
  });

  it("registers each local rung's host with the window cap when the engine starts, and leaves the cloud accounts alone", async () => {
    const { applyAtomicEngineAccounts } = await import("./drivers/acp/custom.ts");
    const { LOCAL_CONTEXT_CAP } = await import("./local-model-memory.ts");
    const home = mkdtempSync(join(tmpdir(), "atomic-engine-local-"));
    try {
      const result = atomicEngineAccounts({ instances, engineInstanceId: "atomic-engine", owner: () => "company", local: localPicks(models, memory, false) });
      applyAtomicEngineAccounts({ HERMES_HOME: home }, "atomic-engine", "atomic acp", () => result);
      const config = readFileSync(join(home, "config.yaml"), "utf8");
      expect(config).toContain(`  ollama:\n    base_url: http://127.0.0.1:11434/v1\n    api_key: ollama\n    context_length: ${LOCAL_CONTEXT_CAP}`);
      expect(config).toContain("  lmstudio:");
      expect(config).not.toMatch(/claude|codex/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
