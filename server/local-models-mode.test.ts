// Local mode: discovery, the right-sized model and the engine it runs on
// (server/local-models-mode.ts). Fixtures are shaped like Ollama's real
// /api/tags, /api/ps and /api/show responses; the names and sizes describe a
// typical well-equipped Mac, not anyone's actual install.
import { describe, expect, it } from "vitest";

import type { BotTier } from "../shared/engine-tiers.ts";
import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import {
  chooseLocalModel,
  largestModelFor,
  lmStudioChatModels,
  LocalModelInventory,
  localEngineFor,
  localModePlacement,
  ollamaChatModels,
  type LocalModel,
  type MemoryInfo,
} from "./local-models-mode.ts";
import { isOllamaCloudModel } from "../shared/local-models.ts";

const GB = 1024 ** 3;

const tag = (name: string, sizeGb: number, family = "", extra: Record<string, unknown> = {}) => ({
  name, model: name, modified_at: "2026-09-20T18:15:28.677264866-04:00", size: Math.round(sizeGb * GB),
  digest: `${name.replace(/\W/g, "")}`.padEnd(64, "0"),
  details: { parent_model: "", format: "gguf", family, families: family ? [family] : null, parameter_size: "", quantization_level: "Q4_K_M" },
  ...extra,
});
const cloudTag = (name: string, remote = "https://ollama.com:443") => ({
  name, model: name, remote_model: name.replace(/:cloud$/, ""), remote_host: remote, modified_at: "2026-09-20T18:15:28Z", size: 340,
  digest: "c".repeat(64), details: { parent_model: "", format: "", family: "", families: null, parameter_size: "", quantization_level: "" },
});

/** GET /api/tags on a machine with small, medium and very large models,
 * embedding models and Ollama Cloud rows (one of them a custom name). */
const TAGS = {
  models: [
    cloudTag("standby-assistant:latest"),
    tag("qwen3:8b", 5.2, "qwen3"),
    cloudTag("glm-5.3-flash:cloud", "https://ollama.com"),
    tag("bge-m3:567m-fp16", 1.1, "bert"),
    tag("qwen3-embedding:8b-fp16", 15.1, "qwen3"),
    tag("nomic-embed-text:latest", 0.3, "nomic-bert"),
    tag("qwen3.6:latest", 23, "qwen35moe"),
    tag("qwen3.6:27b-coding-nvfp4", 19, "qwen3_5"),
    tag("ornith:35b", 21, "qwen35moe"),
    tag("hf.co/unsloth/medgemma-27b-text-it-GGUF:Q8_0", 28, "gemma3"),
    tag("qwen3.8:27b-mlx-bf16", 55, ""),
    tag("gemma4:latest", 9.6, "gemma4"),
    cloudTag("deepseek-v4-pro:cloud"),
  ],
};

const show = (capabilities: string[]) => ({ license: "", modelfile: "", template: "", details: {}, model_info: {}, capabilities,
  modified_at: "2026-09-20T18:15:28Z" });
/** POST /api/show, per model, as Ollama answers it. */
const SHOWS = new Map<string, unknown>([
  ["qwen3:8b", show(["completion", "tools", "thinking"])],
  ["bge-m3:567m-fp16", show(["embedding"])],
  ["qwen3-embedding:8b-fp16", show(["tools", "embedding"])],
  ["qwen3.6:latest", show(["completion", "vision", "tools", "thinking"])],
  ["qwen3.6:27b-coding-nvfp4", show(["completion", "vision", "thinking", "tools"])],
  ["ornith:35b", show(["completion", "tools", "thinking"])],
  ["hf.co/unsloth/medgemma-27b-text-it-GGUF:Q8_0", show(["completion"])],
  ["qwen3.8:27b-mlx-bf16", show(["completion", "vision", "tools", "thinking"])],
  ["gemma4:latest", show(["completion", "vision", "audio", "tools", "thinking"])],
]);
const NOTHING_LOADED = { models: [] };

describe("discovery", () => {
  it("keeps installed chat models and drops Ollama Cloud rows, embedding models and models that cannot chat", () => {
    const models = ollamaChatModels(TAGS, NOTHING_LOADED, SHOWS);
    expect(models.map((model) => model.id)).toEqual([
      "ollama::qwen3:8b",
      "ollama::qwen3.6:latest",
      "ollama::qwen3.6:27b-coding-nvfp4",
      "ollama::ornith:35b",
      "ollama::hf.co/unsloth/medgemma-27b-text-it-GGUF:Q8_0",
      "ollama::qwen3.8:27b-mlx-bf16",
      "ollama::gemma4:latest",
    ]);
    expect(models[0]).toEqual({ id: "ollama::qwen3:8b", sizeBytes: Math.round(5.2 * GB), loaded: false, capabilities: ["completion", "tools", "thinking"] });
  });

  it("treats a remote host or a -cloud tag as Ollama Cloud, whatever the name", () => {
    expect(isOllamaCloudModel({ name: "standby-assistant:latest", remote_host: "https://ollama.com:443" })).toBe(true);
    expect(isOllamaCloudModel({ name: "glm-5.3:cloud" })).toBe(true);
    expect(isOllamaCloudModel({ name: "gpt-oss:120b-cloud" })).toBe(true);
    expect(isOllamaCloudModel({ name: "qwen3:8b" })).toBe(false);
  });

  it("drops a model whose details list capabilities without completion, and keeps one whose details are missing as chat only", () => {
    const tags = { models: [tag("reranker:latest", 0.6), tag("mystery:7b", 4.1)] };
    const models = ollamaChatModels(tags, NOTHING_LOADED, new Map([["reranker:latest", show(["embedding"])]]));
    expect(models).toEqual([{ id: "ollama::mystery:7b", sizeBytes: Math.round(4.1 * GB), loaded: false, capabilities: ["completion"] }]);
  });

  it("marks the models /api/ps lists as loaded", () => {
    const ps = { models: [{ name: "ornith:35b", model: "ornith:35b", size: 24 * GB, digest: "a".repeat(64), details: {},
      expires_at: "2026-09-30T12:00:00Z", size_vram: 24 * GB, context_length: 32768 }] };
    const models = ollamaChatModels(TAGS, ps, SHOWS);
    expect(models.filter((model) => model.loaded).map((model) => model.id)).toEqual(["ollama::ornith:35b"]);
  });

  it("reads LM Studio's model list: chat and vision models, tool use when listed, embeddings left out", () => {
    const models = lmStudioChatModels({ object: "list", data: [
      { id: "qwen2.5-7b-instruct", object: "model", type: "llm", publisher: "lmstudio-community", arch: "qwen2", state: "loaded",
        max_context_length: 32768, capabilities: ["tool_use"] },
      { id: "gemma-3-12b-it", object: "model", type: "vlm", state: "not-loaded", max_context_length: 131072 },
      { id: "text-embedding-nomic-embed-text-v1.5", object: "model", type: "embeddings", state: "not-loaded" },
    ] });
    expect(models).toEqual([
      { id: "lmstudio::qwen2.5-7b-instruct", loaded: true, capabilities: ["completion", "tools"] },
      { id: "lmstudio::gemma-3-12b-it", loaded: false, capabilities: ["completion", "vision"] },
    ]);
  });

  it("reads Ollama through its API and asks /api/show once per model and digest", async () => {
    const asked: string[] = [];
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      const href = String(url);
      if (href.endsWith("/api/tags")) return Response.json({ models: [tag("qwen3:8b", 5.2, "qwen3"), cloudTag("glm-5.3:cloud"), tag("bge-m3:567m-fp16", 1.1)] });
      if (href.endsWith("/api/ps")) return Response.json({ models: [] });
      if (href.endsWith("/api/show")) {
        const name = JSON.parse(String(init?.body)).model as string;
        asked.push(name);
        return Response.json(show(["completion", "tools"]));
      }
      return new Response("not here", { status: 404 });
    }) as typeof fetch;
    const inventory = new LocalModelInventory(fakeFetch);
    expect(inventory.current()).toEqual([]);
    expect((await inventory.refresh()).map((model) => model.id)).toEqual(["ollama::qwen3:8b"]);
    await inventory.refresh();
    // Cloud rows and embedding models are never asked about; the rest once.
    expect(asked).toEqual(["qwen3:8b"]);
    expect(inventory.current()[0]).toMatchObject({ capabilities: ["completion", "tools"] });
  });

  it("finds nothing, without throwing, when no local host answers", async () => {
    const inventory = new LocalModelInventory((async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch);
    expect(await inventory.refresh()).toEqual([]);
  });
});

describe("chooseLocalModel", () => {
  const installed = ollamaChatModels(TAGS, NOTHING_LOADED, SHOWS);
  const bigMac: MemoryInfo = { free: 40 * GB, total: 128 * GB };
  const tools = { tools: true, vision: false };
  const loadedAs = (id: string): LocalModel[] => installed.map((model) => ({ ...model, loaded: model.id === id }));

  const cases: Array<{ name: string; models?: LocalModel[]; tier: BotTier; needs?: { tools: boolean; vision: boolean }; memory?: MemoryInfo; id: string | undefined; reason: RegExp }> = [
    { name: "Routine takes the small fast general model, not the biggest", tier: "routine", id: "ollama::qwen3:8b", reason: /qwen3:8b \(5\.2 GB\): fits in free memory/ },
    { name: "Writing does the same", tier: "writing", id: "ollama::qwen3:8b", reason: /smallest suitable model/ },
    { name: "Research does the same", tier: "research", id: "ollama::qwen3:8b", reason: /qwen3:8b/ },
    { name: "Engineering takes the coding model", tier: "engineering", id: "ollama::qwen3.6:27b-coding-nvfp4", reason: /coding model/ },
    { name: "images need a model that sees them", tier: "writing", needs: { tools: true, vision: true }, id: "ollama::gemma4:latest", reason: /gemma4/ },
    { name: "without tools the smallest chat model still wins over a specialist", tier: "routine", needs: { tools: false, vision: false }, id: "ollama::qwen3:8b", reason: /qwen3:8b/ },
    { name: "a loaded model wins over loading another", models: loadedAs("ollama::ornith:35b"), tier: "routine", id: "ollama::ornith:35b", reason: /already loaded/ },
    { name: "a loaded general model does not replace the coding model Engineering needs", models: loadedAs("ollama::ornith:35b"), tier: "engineering", id: "ollama::qwen3.6:27b-coding-nvfp4", reason: /coding/ },
    { name: "with little free memory a model that fits wins over the 55 GB one", tier: "writing", needs: { tools: true, vision: true }, memory: { free: 2 * GB, total: 64 * GB }, id: "ollama::gemma4:latest", reason: /fits this machine/ },
    { name: "on a 16 GB Mac Engineering has no coding model that fits", tier: "engineering", memory: { free: 6 * GB, total: 16 * GB }, id: undefined, reason: /coding model/ },
    { name: "on a 16 GB Mac Routine still gets the 8B model", tier: "routine", memory: { free: 6 * GB, total: 16 * GB }, id: "ollama::qwen3:8b", reason: /fits this machine/ },
    { name: "on an 8 GB Mac nothing with images fits", tier: "writing", needs: { tools: true, vision: true }, memory: { free: 3 * GB, total: 8 * GB }, id: undefined, reason: /too big/ },
    { name: "only models that cannot use tools: none", models: installed.filter((model) => !model.capabilities.includes("tools")), tier: "routine", id: undefined, reason: /with tools/ },
    { name: "nothing installed", models: [], tier: "writing", id: undefined, reason: /no local chat model is installed/ },
    { name: "a size-unknown LM Studio model comes after one that fits", models: [...lmStudioChatModels({ data: [{ id: "big-unknown", type: "llm", capabilities: ["tool_use"] }] }), installed[0]!], tier: "routine", id: "ollama::qwen3:8b", reason: /qwen3:8b/ },
  ];

  it.each(cases)("$name", ({ models, tier, needs, memory, id, reason }) => {
    const choice = chooseLocalModel({ models: models ?? installed, tier, needs: needs ?? tools, memory: memory ?? bigMac });
    expect(choice.id).toBe(id);
    expect(choice.reason).toMatch(reason);
  });

  it.each([7.8, 8, 16, 64, 128])("largestModelFor(%s GB) is the biggest model chooseLocalModel lets that machine load", (totalGb) => {
    const memory: MemoryInfo = { free: 0, total: totalGb * GB };
    const largest = largestModelFor(memory.total);
    expect(largest).toBeGreaterThan(0);
    const general = (sizeBytes: number): LocalModel => ({ id: "ollama::general:test", sizeBytes, loaded: false, capabilities: ["completion", "tools"] });
    expect(chooseLocalModel({ models: [general(Math.floor(largest) - 1024)], tier: "writing", needs: tools, memory }).id).toBe("ollama::general:test");
    expect(chooseLocalModel({ models: [general(Math.ceil(largest) + 1024 ** 2)], tier: "writing", needs: tools, memory }).id).toBeUndefined();
  });

  it("largestModelFor is 0 on a machine too small for any local model", () => {
    expect(largestModelFor(4 * GB)).toBe(0);
  });

  it("treats Gemma 4 e4b, the setup wizard's default, as a small model for Routine and Writing", () => {
    // What /api/show reports for gemma4 (ollama.com lists tools, vision, thinking).
    const gemma: LocalModel = { id: "ollama::gemma4:e4b", sizeBytes: 6.6 * GB, loaded: false, capabilities: ["completion", "tools", "vision", "thinking"] };
    const sixteen: MemoryInfo = { free: 6 * GB, total: 16 * GB };
    for (const tier of ["routine", "writing"] as const) {
      const choice = chooseLocalModel({ models: [gemma], tier, needs: tools, memory: sixteen });
      expect(choice.id).toBe("ollama::gemma4:e4b");
      expect(choice.reason).toMatch(/gemma4:e4b \(6\.6 GB\)/);
    }
    // Engineering still wants a coding model.
    expect(chooseLocalModel({ models: [gemma], tier: "engineering", needs: tools, memory: sixteen }).id).toBeUndefined();
  });

  it("never picks the 55 GB model while a smaller one does the job", () => {
    for (const tier of ["orchestrator", "research", "writing", "routine", "engineering"] as const) {
      for (const needs of [tools, { tools: true, vision: true }, { tools: false, vision: false }]) {
        const choice = chooseLocalModel({ models: installed, tier, needs, memory: bigMac });
        expect(choice.id).not.toBe("ollama::qwen3.8:27b-mlx-bf16");
      }
    }
  });
});

const candidate = (instanceId: string, overrides: Partial<EngineCandidate> & { local?: string[] } = {}): EngineCandidate => {
  const { local = [], ...rest } = overrides;
  return {
    instanceId, driverKind: instanceId, displayName: instanceId,
    snapshot: { state: "available", authenticated: true } as EngineCandidate["snapshot"],
    models: { default: `${instanceId}-model`, options: [{ id: `${instanceId}-model`, label: "Default" }, ...local.map((id) => ({ id, label: id, custom: true }))] },
    capabilities: { agentsMcp: true },
    ...rest,
  };
};

describe("the engine a local model runs on", () => {
  const QWEN = "ollama::qwen3:8b";

  it("takes a preferred engine that lists the model, then one that is not resting", () => {
    const claude = candidate("claude", { local: [QWEN] });
    const pi = candidate("pi", { local: [QWEN] });
    const codex = candidate("codex");
    expect(localEngineFor(QWEN, { candidates: [claude, pi, codex], needsDelegation: false, prefer: ["pi"] })?.instanceId).toBe("pi");
    expect(localEngineFor(QWEN, { candidates: [claude, pi, codex], needsDelegation: false, resting: (entry) => entry === claude })?.instanceId).toBe("pi");
    // A resting subscription still runs a local model when nothing else can.
    expect(localEngineFor(QWEN, { candidates: [claude, codex], needsDelegation: false, resting: () => true })?.instanceId).toBe("claude");
  });

  it("passes over an engine that cannot drive the turn's computer", () => {
    const plain = candidate("ollamaCloud", { local: [QWEN] });
    const hands = candidate("claude", { local: [QWEN], capabilities: { agentsMcp: true, computerMcp: true, localComputerMcp: true } });
    expect(localEngineFor(QWEN, { candidates: [plain, hands], needsDelegation: false, computer: "local" })?.instanceId).toBe("claude");
    expect(localEngineFor(QWEN, { candidates: [plain], needsDelegation: false, computer: "local" })).toBeUndefined();
    expect(localEngineFor(QWEN, { candidates: [plain, hands], needsDelegation: false })?.instanceId).toBe("ollamaCloud");
  });

  it("passes over engines that do not list it, are chat only, cannot delegate for a bot that must, are refused or unusable", () => {
    const chatOnly = candidate("apple", { local: [QWEN], capabilities: { chatOnly: true } });
    const noAgents = candidate("plain", { local: [QWEN], capabilities: { agentsMcp: false } });
    const refused = candidate("refused", { local: [QWEN] });
    const stalled = candidate("stalled", { local: [QWEN] });
    const context = { candidates: [candidate("codex"), chatOnly, noAgents, refused, stalled], refuse: (entry: EngineCandidate) => entry === refused ? "refused" as const : undefined,
      unusable: (entry: EngineCandidate) => entry === stalled };
    expect(localEngineFor(QWEN, { ...context, needsDelegation: true })).toBeUndefined();
    expect(localEngineFor(QWEN, { ...context, needsDelegation: false })?.instanceId).toBe("plain");
  });

  it("places the turn on the chosen model and an engine that lists it, or says why not", () => {
    const models = ollamaChatModels(TAGS, NOTHING_LOADED, SHOWS);
    const memory = { free: 40 * GB, total: 128 * GB };
    const needs = { tools: true, vision: false };
    const claude = candidate("claude", { local: models.map((model) => model.id) });
    expect(localModePlacement({ models, tier: "routine", needs, memory, candidates: [claude], needsDelegation: false }))
      .toMatchObject({ selection: { instanceId: "claude", model: QWEN } });
    // Only an engine that lists the bigger models: the choice is among what can run.
    const partial = candidate("pi", { local: ["ollama::gemma4:latest", "ollama::ornith:35b"] });
    expect(localModePlacement({ models, tier: "routine", needs, memory, candidates: [partial], needsDelegation: false }).selection)
      .toEqual({ instanceId: "pi", model: "ollama::gemma4:latest" });
    const none = localModePlacement({ models, tier: "routine", needs, memory, candidates: [candidate("cursor")], needsDelegation: false });
    expect(none.selection).toBeUndefined();
    expect(none.reason).toMatch(/no engine here can run/);
  });
});
