import { describe, expect, it } from "vitest";

import { ACCOUNTS_ENV, atomicEngineAccounts } from "./atomic-engine-accounts.ts";
import { localPicks, rememberLocalModels, rememberedLocalModels } from "./atomic-engine-local.ts";
import type { InstanceConfigMap } from "./contracts.ts";

describe("local model servers on Atomic Engine's chain", () => {
  const options = [
    { id: "agent-default" },
    { id: "ollama::llama4:8b" },
    { id: "ollama::qwen4:32b", loaded: true },
    { id: "ollama::kimi-k3:cloud", loaded: true }, // the Ollama Cloud plan, not local
    { id: "local_ollama::qwen4:32b" }, // the same server under its second id
    { id: "lmstudio::gemma-5" },
  ];

  it("picks one model per running host, a loaded one first, never an Ollama Cloud model", () => {
    expect(localPicks(options).map((pick) => [pick.host.id, pick.model])).toEqual([["ollama", "qwen4:32b"], ["lmstudio", "gemma-5"]]);
    rememberLocalModels(options);
    expect(rememberedLocalModels()).toHaveLength(2);
    rememberLocalModels([]);
    expect(rememberedLocalModels()).toEqual([]);
  });

  it("names them after every subscription, keyed only in the child environment", () => {
    const instances: InstanceConfigMap = {
      codex: { driver: "codex" },
      claude: { driver: "claudeAgent" },
      "openai-api": { driver: "openai-compat", account: "openai", environment: { OPENAI_API_KEY: "sk-openai" } },
    };
    const { accounts, env } = atomicEngineAccounts({ instances, engineInstanceId: "atomic-engine", owner: () => "company", local: localPicks(options) });
    expect(accounts.map((a) => [a.id, a.kind])).toEqual([
      ["claude", "claude-code"], ["codex", "codex-cli"], ["local-ollama", "local"], ["local-lmstudio", "local"],
    ]);
    expect(accounts[2]).toMatchObject({ provider: "custom", billing: "local", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen4:32b" });
    expect(env[accounts[2]!.keyEnv!]).toBe("ollama");
    expect(accounts.some((a) => a.id === "openai-api")).toBe(false); // pay-per-use still never passed
    expect(JSON.parse(env[ACCOUNTS_ENV]!).accounts.at(-1)).not.toHaveProperty("key");
  });
});
