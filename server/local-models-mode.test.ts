// Local mode: discovery, the right-sized model and the engine it runs on
// (server/local-models-mode.ts). The Ollama fixtures are MEASURED DATA: the
// real /api/tags sizes and /api/show answers read from Ollama 0.40.19 on the
// MacBook Pro M5 Max (128 GB) on 2026-12-01 with GET /api/tags and POST
// /api/show only, nothing loaded. The machine fixtures come from the same day's
// load tests (Local Model Picker): one 256-token reply at 16,384 context.
import { describe, expect, it } from "vitest";

import type { BotTier } from "../shared/engine-tiers.ts";
import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import { GB, type MemoryInfo } from "./local-model-memory.ts";
import {
  chooseLocalModel,
  lmStudioChatModels,
  lmStudioV1ChatModels,
  LocalModelInventory,
  localEngineFor,
  localModePlacement,
  ollamaChatModels,
  type LocalModel,
} from "./local-models-mode.ts";
import { isOllamaCloudModel } from "../shared/local-models.ts";

const tag = (name: string, size: number, family = "", extra: Record<string, unknown> = {}) => ({
  name, model: name, modified_at: "2026-11-30T18:15:28.677264866-05:00", size,
  digest: `${name.replace(/\W/g, "")}`.padEnd(64, "0"),
  details: { parent_model: "", format: "gguf", family, families: family ? [family] : null, parameter_size: "", quantization_level: "Q4_K_M" },
  ...extra,
});
const cloudTag = (name: string, remote = "https://ollama.com:443") => ({
  name, model: name, remote_model: name.replace(/:cloud$/, ""), remote_host: remote, modified_at: "2026-11-30T18:15:28Z", size: 340,
  digest: "c".repeat(64), details: { parent_model: "", format: "", family: "", families: null, parameter_size: "", quantization_level: "" },
});

/** GET /api/tags on the M5 Max: sizes in bytes as Ollama reports them, with
 * embedding models and Ollama Cloud rows among them. */
const TAGS = {
  models: [
    cloudTag("cos-standby:latest"),
    tag("qwen3:8b", 5225388164, "qwen3"),
    cloudTag("glm-5.3-flash:cloud", "https://ollama.com"),
    tag("qwen3.8:27b-mlx", 18174721847),
    tag("bge-m3:567m-fp16", 1157672605, "bert"),
    tag("qwen3-embedding:8b-fp16", 15141156646, "qwen3"),
    tag("qwen3.8:latest", 55582573322),
    tag("qwen3.8:27b-mlx-bf16", 55582573322),
    tag("hf.co/unsloth/medgemma-27b-text-it-GGUF:Q8_0", 28707606581, "gemma3"),
    tag("qwen3.6:27b-mlx-bf16", 54733170456),
    tag("qwen3.6:27b-coding-nvfp4", 19763233079),
    tag("qwen3.6:latest", 23938333577, "qwen35moe"),
    tag("ornith:35b", 21166759599, "qwen35moe"),
    tag("gemma4:latest", 9608350718, "gemma4"),
    cloudTag("deepseek-v4-pro:cloud"),
  ],
};

/** The model_info /api/show lists, trimmed to the keys the picker reads. */
const info = (arch: string, fields: Record<string, unknown>) =>
  Object.fromEntries([["general.architecture", arch], ...Object.entries(fields).map(([key, value]) => [`${arch}.${key}`, value])]);
const show = (capabilities: string[], model_info: Record<string, unknown> = {}) => ({ license: "", modelfile: "", template: "", details: {}, model_info,
  capabilities, modified_at: "2026-11-30T18:15:28Z" });
/** qwen3.6 keeps a KV cache in one layer of four: head_count_kv is per layer, 0 elsewhere. */
const QWEN36_KV_HEADS = Array.from({ length: 40 }, (_, layer) => (layer % 4 === 3 ? 2 : 0));
// The MLX rows list no attention details beyond layers and embedding size.
const MLX_INFO = info("qwen3_5", { block_count: 64, context_length: 262144, embedding_length: 5120 });

/** POST /api/show, per model, as Ollama answers it. */
const SHOWS = new Map<string, unknown>([
  ["qwen3:8b", show(["completion", "tools", "thinking"], info("qwen3", { block_count: 36, context_length: 40960, embedding_length: 4096,
    "attention.head_count": 32, "attention.head_count_kv": 8, "attention.key_length": 128, "attention.value_length": 128 }))],
  ["qwen3.8:27b-mlx", show(["completion", "vision", "tools", "thinking"], MLX_INFO)],
  ["bge-m3:567m-fp16", show(["embedding"], info("bert", { block_count: 24, context_length: 8192, embedding_length: 1024 }))],
  ["qwen3-embedding:8b-fp16", show(["embedding"])],
  ["qwen3.8:latest", show(["completion", "vision", "tools", "thinking"], MLX_INFO)],
  ["qwen3.8:27b-mlx-bf16", show(["completion", "vision", "tools", "thinking"], MLX_INFO)],
  ["hf.co/unsloth/medgemma-27b-text-it-GGUF:Q8_0", show(["completion"], info("gemma3", { block_count: 62, context_length: 131072, embedding_length: 5376,
    "attention.head_count": 32, "attention.head_count_kv": 16, "attention.key_length": 128, "attention.value_length": 128 }))],
  ["qwen3.6:27b-mlx-bf16", show(["completion", "vision", "thinking", "tools"], MLX_INFO)],
  ["qwen3.6:27b-coding-nvfp4", show(["completion", "vision", "thinking", "tools"], MLX_INFO)],
  ["qwen3.6:latest", show(["completion", "vision", "tools", "thinking"], info("qwen35moe", { block_count: 40, context_length: 262144, embedding_length: 2048,
    "attention.head_count": 16, "attention.head_count_kv": QWEN36_KV_HEADS, "attention.key_length": 256, "attention.value_length": 256 }))],
  ["ornith:35b", show(["completion", "tools", "thinking"], info("qwen35moe", { block_count: 40, context_length: 262144, embedding_length: 2048,
    "attention.head_count": 16, "attention.head_count_kv": 2, "attention.key_length": 256, "attention.value_length": 256 }))],
  ["gemma4:latest", show(["completion", "vision", "audio", "tools", "thinking"], info("gemma4", { block_count: 42, context_length: 131072, embedding_length: 2560,
    "attention.head_count": 8, "attention.head_count_kv": 2, "attention.key_length": 512, "attention.value_length": 512 }))],
]);
const NOTHING_LOADED = { models: [] };

describe("discovery", () => {
  it("keeps installed chat models and drops Ollama Cloud rows, embedding models and models that cannot chat", () => {
    const models = ollamaChatModels(TAGS, NOTHING_LOADED, SHOWS);
    expect(models.map((model) => model.id)).toEqual([
      "ollama::qwen3:8b",
      "ollama::qwen3.8:27b-mlx",
      "ollama::qwen3.8:latest",
      "ollama::qwen3.8:27b-mlx-bf16",
      "ollama::hf.co/unsloth/medgemma-27b-text-it-GGUF:Q8_0",
      "ollama::qwen3.6:27b-mlx-bf16",
      "ollama::qwen3.6:27b-coding-nvfp4",
      "ollama::qwen3.6:latest",
      "ollama::ornith:35b",
      "ollama::gemma4:latest",
    ]);
  });

  it("reads each model's weights, served window, KV cache shape and loaded size", () => {
    const ps = { models: [{ name: "qwen3.6:latest", model: "qwen3.6:latest", size: 26_000_000_000, size_vram: 26_000_000_000, context_length: 16384 }] };
    const models = new Map(ollamaChatModels(TAGS, ps, SHOWS).map((model) => [model.id, model]));
    expect(models.get("ollama::qwen3:8b")).toEqual({ id: "ollama::qwen3:8b", sizeBytes: 5225388164, loaded: false, capabilities: ["completion", "tools", "thinking"],
      contextTokens: 40960, kvElementsPerToken: 36 * 8 * 256 });
    // One attention layer in four, two KV heads of 256 each for K and for V.
    expect(models.get("ollama::qwen3.6:latest")).toEqual({ id: "ollama::qwen3.6:latest", sizeBytes: 23938333577, loaded: true, loadedBytes: 26_000_000_000,
      capabilities: ["completion", "vision", "tools", "thinking"], contextTokens: 262144, kvElementsPerToken: 10 * 2 * 512 });
    // The MLX rows list only layers and embedding length: the upper bound.
    expect(models.get("ollama::qwen3.8:27b-mlx")).toMatchObject({ contextTokens: 262144, kvElementsPerToken: 64 * 5120 });
  });

  it("treats a remote host or a -cloud tag as Ollama Cloud, whatever the name", () => {
    expect(isOllamaCloudModel({ name: "cos-standby:latest", remote_host: "https://ollama.com:443" })).toBe(true);
    expect(isOllamaCloudModel({ name: "glm-5.3:cloud" })).toBe(true);
    expect(isOllamaCloudModel({ name: "gpt-oss:120b-cloud" })).toBe(true);
    expect(isOllamaCloudModel({ name: "qwen3:8b" })).toBe(false);
  });

  it("drops a model whose details list capabilities without completion, and keeps one whose details are missing as chat only", () => {
    const tags = { models: [tag("reranker:latest", 600_000_000), tag("mystery:7b", 4_100_000_000)] };
    const models = ollamaChatModels(tags, NOTHING_LOADED, new Map([["reranker:latest", show(["embedding"])]]));
    expect(models).toEqual([{ id: "ollama::mystery:7b", sizeBytes: 4_100_000_000, loaded: false, capabilities: ["completion"] }]);
  });

  it("marks the models /api/ps lists as loaded", () => {
    const ps = { models: [{ name: "ornith:35b", model: "ornith:35b", size: 24 * GB, digest: "a".repeat(64), details: {},
      expires_at: "2026-11-30T12:00:00Z", size_vram: 24 * GB, context_length: 32768 }] };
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

  it("reads LM Studio's /api/v1/models: size, loaded context, vision and tool use, embeddings left out", () => {
    // The shape LM Studio documents at lmstudio.ai/docs/developer/rest/list.
    const models = lmStudioV1ChatModels({ models: [
      { type: "llm", key: "google/gemma-4-26b-a4b", size_bytes: 17990911801, max_context_length: 262144, format: "gguf",
        loaded_instances: [{ id: "google/gemma-4-26b-a4b", config: { context_length: 4096 } }], capabilities: { vision: true, trained_for_tool_use: true } },
      { type: "llm", key: "deepseek-r1", size_bytes: 40492610355, max_context_length: 131072, loaded_instances: [], capabilities: { vision: false, trained_for_tool_use: false } },
      { type: "embedding", key: "text-embedding-nomic-embed-text-v1.5", size_bytes: 274290560, max_context_length: 2048, loaded_instances: [] },
    ] });
    expect(models).toEqual([
      { id: "lmstudio::google/gemma-4-26b-a4b", sizeBytes: 17990911801, loaded: true, capabilities: ["completion", "vision", "tools"], contextTokens: 4096 },
      { id: "lmstudio::deepseek-r1", sizeBytes: 40492610355, loaded: false, capabilities: ["completion"], contextTokens: 65536 },
    ]);
  });

  it("reads Ollama through its API and asks /api/show once per model and digest", async () => {
    const asked: string[] = [];
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      const href = String(url);
      if (href.endsWith("/api/tags")) return Response.json({ models: [tag("qwen3:8b", 5225388164, "qwen3"), cloudTag("glm-5.3:cloud"), tag("bge-m3:567m-fp16", 1157672605)] });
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

  it("reads LM Studio's /api/v1/models first and /api/v0/models when that is not there", async () => {
    const answer = (v1: boolean) => (async (url: string | URL) => {
      const href = String(url);
      if (href.endsWith("/api/tags") || href.endsWith("/api/ps")) return Response.json({ models: [] });
      if (href.endsWith("/api/v1/models") && v1) return Response.json({ models: [{ type: "llm", key: "gemma-3-12b-it", size_bytes: 8_000_000_000, loaded_instances: [] }] });
      if (href.endsWith("/api/v0/models")) return Response.json({ data: [{ id: "gemma-3-12b-it", type: "llm", state: "not-loaded" }] });
      return new Response("not here", { status: 404 });
    }) as typeof fetch;
    expect((await new LocalModelInventory(answer(true)).refresh())[0]).toMatchObject({ id: "lmstudio::gemma-3-12b-it", sizeBytes: 8_000_000_000 });
    expect((await new LocalModelInventory(answer(false)).refresh())[0]).toEqual({ id: "lmstudio::gemma-3-12b-it", loaded: false, capabilities: ["completion"] });
  });

  it("finds nothing, without throwing, when no local host answers", async () => {
    const inventory = new LocalModelInventory((async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch);
    expect(await inventory.refresh()).toEqual([]);
  });
});

describe("chooseLocalModel", () => {
  const installed = ollamaChatModels(TAGS, NOTHING_LOADED, SHOWS);
  /** The load tests ran at 16,384 tokens of context. */
  const measured = installed.map((model) => ({ ...model, contextTokens: 16384 }));
  const tools = { tools: true, vision: false };
  const mem = (totalGb: number, overrides: Partial<MemoryInfo> = {}): MemoryInfo => ({ total: totalGb * GB, pressure: "normal", kvCacheType: "q8_0", ...overrides });
  /** A model with no architecture details, for the edges of the rule. Not measured. */
  const synthetic = (name: string, sizeGb: number, extra: Partial<LocalModel> = {}): LocalModel =>
    ({ id: `ollama::${name}`, sizeBytes: Math.round(sizeGb * GB), loaded: false, capabilities: ["completion", "tools"], contextTokens: 16384, ...extra });

  it("checks an automatic ladder model against memory and job requirements without substituting another model", () => {
    const models = [synthetic("too-big", 100), synthetic("small", 4), synthetic("coder", 6)];
    const input = { models, tier: "writing" as const, needs: tools, memory: mem(32) };
    expect(chooseLocalModel({ ...input, modelId: "ollama::too-big" }).id).toBeUndefined();
    expect(chooseLocalModel({ ...input, modelId: "ollama::small" }).id).toBe("ollama::small");
    expect(chooseLocalModel({ ...input, tier: "engineering", modelId: "ollama::small" }).id).toBeUndefined();
    expect(chooseLocalModel({ ...input, needs: { tools: true, vision: true }, modelId: "ollama::small" }).id).toBeUndefined();
  });

  const cases: Array<{ name: string; models?: LocalModel[]; tier?: BotTier; needs?: { tools: boolean; vision: boolean }; memory: MemoryInfo; runs?: boolean; id: string | undefined; reason: RegExp }> = [
    // Measured 2026-12-01.
    { name: "M5 Max 128 GB workstation at the measured 16,384 context: the 55.6 GB qwen3.8 fits within 76.8 GB, so the 18 GB seed is not the largest (not load-tested)", models: measured, memory: mem(128), id: "ollama::qwen3.8:27b-mlx-bf16", reason: /qwen3\.8:27b-mlx-bf16 \(51\.8 GB, about 57\.1 GB in memory\): the largest suitable model within 76\.8 GB$/ },
    { name: "TONYAI M3 Ultra 96 GB, always on, at the measured 16,384 context: qwen3.6:latest, the model it measured 93.3 tok/s on", models: measured, memory: mem(96), runs: true, id: "ollama::qwen3.6:latest", reason: /within 48\.0 GB$/ },
    { name: "TONYAI with f16 KV cache, the conservative reading: still qwen3.6:latest", models: measured, memory: mem(96, { kvCacheType: "f16" }), runs: true, id: "ollama::qwen3.6:latest", reason: /within 48\.0 GB$/ },
    { name: "M5 Max at each model's own window capped at 131,072 (262,144 for the qwen3 family): the 52 GB MLX rows do not fit, qwen3.6:latest is the largest that does", memory: mem(128), id: "ollama::qwen3.6:latest", reason: /qwen3\.6:latest \(22\.3 GB, about 23\.6 GB in memory\).*within 76\.8 GB$/ },
    { name: "M5 Max Engineering at the capped window: the 18.4 GB MLX coding model fits (about 60.9 GB) and is the local pick", tier: "engineering", memory: mem(128), id: "ollama::qwen3.6:27b-coding-nvfp4", reason: /coding model within 76\.8 GB$/ },
    { name: "a 64 GB Mac Engineering: the same coding model needs about 60.9 GB at the capped window, over 38.4 GB, so there is no local pick", tier: "engineering", memory: mem(64), id: undefined, reason: /Engineering needs a local coding model, and none that fits is installed/ },
    { name: "Mac Studio 256 GB: nemotron is listed at 24 GB but loaded as 1.9 GB, so it is not trusted and qwen3.8:27b-mlx is the seed",
      models: [synthetic("nemotron-3.5-bolt", 24, { loaded: true, loadedBytes: Math.round(1.9 * GB) }), measured.find((model) => model.id === "ollama::qwen3.8:27b-mlx")!],
      memory: mem(256), id: "ollama::qwen3.8:27b-mlx", reason: /qwen3\.8:27b-mlx \(16\.9 GB/ },
    // The tiers, needs and edges.
    { name: "Engineering takes the coding model", models: measured, tier: "engineering", memory: mem(128), id: "ollama::qwen3.6:27b-coding-nvfp4", reason: /coding model/ },
    { name: "images need a model that sees them", needs: { tools: true, vision: true }, memory: mem(128), id: "ollama::qwen3.6:latest", reason: /qwen3\.6:latest/ },
    { name: "medgemma is never picked, even when it is the only one that fits", models: measured.filter((model) => model.id.includes("medgemma")), needs: { tools: false, vision: false }, memory: mem(128), id: undefined, reason: /specialist/ },
    { name: "on a 16 GB Mac the 8B model's cache at its own 40,960 window does not fit at f16", memory: mem(16, { kvCacheType: "f16" }), id: undefined, reason: /no installed local model that can do this has a size Atomic can check within the 9\.6 GB/ },
    { name: "on a 16 GB Mac with the q8 cache it does", memory: mem(16), id: "ollama::qwen3:8b", reason: /within 9\.6 GB$/ },
    { name: "only models that cannot use tools: none", models: installed.filter((model) => !model.capabilities.includes("tools")), memory: mem(128), id: undefined, reason: /with tools/ },
    { name: "nothing installed", models: [], memory: mem(128), id: undefined, reason: /no local chat model is installed/ },
    { name: "a model of unknown size is skipped: Atomic cannot check its memory", models: [...lmStudioChatModels({ data: [{ id: "big-unknown", type: "llm", capabilities: ["tool_use"] }] }), synthetic("small", 4)], memory: mem(64), id: "ollama::small", reason: /small/ },
    { name: "a loaded model counts what the server holds when that is more than listed", models: [synthetic("grows", 20, { loaded: true, loadedBytes: 45 * GB }), synthetic("steady", 10)], memory: mem(64), id: "ollama::steady", reason: /steady/ },
    { name: "a model another server already holds in memory is the one to use", models: [synthetic("here", 30), { ...synthetic("there", 30, { loaded: true, loadedBytes: 30 * GB }), id: "lmstudio::there" }], memory: mem(100), id: "lmstudio::there", reason: /there/ },
    { name: "memory another server holds, for a model Atomic would not pick, counts against the budget", models: [synthetic("here", 20), { ...synthetic("elsewhere", 50, { loaded: true, loadedBytes: 50 * GB, capabilities: ["completion"] }), id: "lmstudio::elsewhere" }], memory: mem(100), id: undefined, reason: /no installed local model/ },
  ];

  it.each(cases)("$name", ({ models, tier, needs, memory, runs, id, reason }) => {
    const choice = chooseLocalModel({ models: models ?? installed, tier: tier ?? "routine", needs: needs ?? tools, memory, runsOtherServices: runs ?? false });
    expect(choice.id).toBe(id);
    expect(choice.reason).toMatch(reason);
  });

  it("the load test's models fit where it measured them: qwen3.8:27b-mlx on the M5 Max, qwen3.6:latest on TONYAI", () => {
    const only = (name: string) => measured.filter((model) => model.id === `ollama::${name}`);
    expect(chooseLocalModel({ models: only("qwen3.8:27b-mlx"), tier: "routine", needs: tools, memory: mem(128) }).id).toBe("ollama::qwen3.8:27b-mlx");
    expect(chooseLocalModel({ models: only("qwen3.6:latest"), tier: "routine", needs: tools, memory: mem(96), runsOtherServices: true }).id).toBe("ollama::qwen3.6:latest");
  });

  it("never picks the 55 GB models at the window Atomic requests: their cache bound puts them over 60% of 128 GB", () => {
    for (const tier of ["orchestrator", "research", "writing", "routine", "engineering"] as const) {
      for (const needs of [tools, { tools: true, vision: true }, { tools: false, vision: false }]) {
        const choice = chooseLocalModel({ models: installed, tier, needs, memory: mem(128) });
        expect(choice.id ?? "").not.toMatch(/qwen3\.8:(latest|27b-mlx-bf16)|27b-mlx-bf16/);
      }
    }
  });

  it("takes the largest model that fits, not the smallest", () => {
    const models = [synthetic("small", 4), synthetic("medium", 12), synthetic("large", 20), synthetic("huge", 60)];
    expect(chooseLocalModel({ models, tier: "writing", needs: tools, memory: mem(64) }).id).toBe("ollama::large");
  });

  it("the share of memory is 60% on a workstation and 50% on a computer that runs other services", () => {
    // Weights plus a 16,384-token cache at half the weights (no architecture details): 1.5 times the weights.
    const fits = (weightsGb: number, runs: boolean) => chooseLocalModel({ models: [synthetic("edge", weightsGb)], tier: "writing", needs: tools, memory: mem(100), runsOtherServices: runs }).id === "ollama::edge";
    expect(fits(40, false)).toBe(true); // 60 GB is exactly 60% of 100 GB
    expect(fits(40.1, false)).toBe(false);
    expect(fits(33.3, true)).toBe(true); // 49.95 GB
    expect(fits(34, true)).toBe(false); // 51 GB
    expect(fits(40, true)).toBe(false); // what a workstation takes, an always-on computer does not
  });

  it("each level of memory pressure steps one model down, and never below the smallest", () => {
    const pick = (pressure: MemoryInfo["pressure"]) => chooseLocalModel({ models: installed, tier: "routine", needs: tools, memory: mem(128, { pressure }) }).id;
    // Largest to smallest among the general models that fit on this Mac (the coding one comes last): qwen3.6:latest, ornith:35b, qwen3.8:27b-mlx, gemma4:latest.
    expect(pick("normal")).toBe("ollama::qwen3.6:latest");
    expect(pick("warn")).toBe("ollama::ornith:35b");
    expect(pick("critical")).toBe("ollama::qwen3.8:27b-mlx");
    const one = [synthetic("only", 4)];
    const alone = chooseLocalModel({ models: one, tier: "routine", needs: tools, memory: mem(64, { pressure: "critical" }) });
    expect(alone.id).toBe("ollama::only");
    expect(alone.reason).toMatch(/the only one that fits, with critical memory pressure/);
    expect(chooseLocalModel({ models: installed, tier: "routine", needs: tools, memory: mem(128, { pressure: "warn" }) }).reason).toMatch(/1 below the largest, for warn memory pressure/);
  });

  it("a configured denylist replaces the default", () => {
    const models = [synthetic("medgemma-27b", 20), synthetic("plain", 8)];
    expect(chooseLocalModel({ models, tier: "writing", needs: tools, memory: mem(64) }).id).toBe("ollama::plain");
    expect(chooseLocalModel({ models, tier: "writing", needs: tools, memory: mem(64), denylist: /plain/ }).id).toBe("ollama::medgemma-27b");
  });

  it("a coding model comes after every general one outside Engineering", () => {
    const models = [synthetic("big-coder", 30), synthetic("general", 8)];
    expect(chooseLocalModel({ models, tier: "writing", needs: tools, memory: mem(128) }).id).toBe("ollama::general");
    expect(chooseLocalModel({ models, tier: "engineering", needs: tools, memory: mem(128) }).id).toBe("ollama::big-coder");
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
    const memory: MemoryInfo = { total: 128 * GB, pressure: "normal", kvCacheType: "q8_0" };
    const needs = { tools: true, vision: false };
    const claude = candidate("claude", { local: models.map((model) => model.id) });
    expect(localModePlacement({ models, tier: "routine", needs, memory, candidates: [claude], needsDelegation: false }))
      .toMatchObject({ selection: { instanceId: "claude", model: "ollama::qwen3.6:latest" } });
    // Only an engine that lists the bigger models: the choice is among what can run.
    const partial = candidate("pi", { local: ["ollama::gemma4:latest", "ollama::ornith:35b"] });
    expect(localModePlacement({ models, tier: "routine", needs, memory, candidates: [partial], needsDelegation: false }).selection)
      .toEqual({ instanceId: "pi", model: "ollama::ornith:35b" });
    const none = localModePlacement({ models, tier: "routine", needs, memory, candidates: [candidate("cursor")], needsDelegation: false });
    expect(none.selection).toBeUndefined();
    expect(none.reason).toMatch(/no engine here can run/);
  });

  it.each([
    { name: "nothing fits 8 GB", total: 8, models: ollamaChatModels(TAGS, NOTHING_LOADED, SHOWS).filter((model) => model.id.includes("qwen3.6:latest")) },
    { name: "nothing is installed", total: 128, models: [] as LocalModel[] },
  ])("local mode stays local when $name: no selection, never a cloud engine", ({ total, models }) => {
    const memory: MemoryInfo = { total: total * GB, pressure: "normal", kvCacheType: "q8_0" };
    const cloud = candidate("claude"); // lists no local model: the cloud engine is there, and is not used
    const placed = localModePlacement({ models, tier: "routine", needs: { tools: true, vision: false }, memory, candidates: [cloud], needsDelegation: false });
    expect(placed.selection).toBeUndefined();
    expect(placed.candidate).toBeUndefined();
  });
});
