// The memory estimate and budget behind the local-model picker
// (server/local-model-memory.ts). The model_info fixtures are what Ollama 0.40.19
// answered to POST /api/show on the MacBook Pro M5 Max on 2026-12-01.
import { totalmem } from "node:os";
import { describe, expect, it } from "vitest";

import {
  footprintBytes,
  GB,
  kvCacheTypeFrom,
  kvElementsPerToken,
  machineMemory,
  memoryBudget,
  pressureFromFree,
  pressureFromSysctl,
  LOCAL_CONTEXT_CAP,
} from "./local-model-memory.ts";

describe("kvElementsPerToken", () => {
  it("is exact for a dense model: layers times KV heads times key and value length", () => {
    const qwen3 = { "general.architecture": "qwen3", "qwen3.block_count": 36, "qwen3.embedding_length": 4096, "qwen3.attention.head_count": 32,
      "qwen3.attention.head_count_kv": 8, "qwen3.attention.key_length": 128, "qwen3.attention.value_length": 128 };
    expect(kvElementsPerToken(qwen3)).toBe(36 * 8 * (128 + 128));
  });

  it("counts only the layers that keep a cache when head_count_kv is listed per layer", () => {
    const heads = Array.from({ length: 40 }, (_, layer) => (layer % 4 === 3 ? 2 : 0));
    const qwen36 = { "general.architecture": "qwen35moe", "qwen35moe.block_count": 40, "qwen35moe.embedding_length": 2048, "qwen35moe.attention.head_count": 16,
      "qwen35moe.attention.head_count_kv": heads, "qwen35moe.attention.key_length": 256, "qwen35moe.attention.value_length": 256 };
    expect(kvElementsPerToken(qwen36)).toBe(10 * 2 * 512);
  });

  it("takes the head size from the embedding when the key length is not listed, and every head as a KV head when none is", () => {
    const old = { "general.architecture": "llama", "llama.block_count": 32, "llama.embedding_length": 4096, "llama.attention.head_count": 32 };
    expect(kvElementsPerToken(old)).toBe(32 * 32 * (128 + 128));
  });

  it("falls back to layers times embedding length (a KV width of half the embedding) for MLX rows, and to nothing without layers", () => {
    expect(kvElementsPerToken({ "general.architecture": "qwen3_5", "qwen3_5.block_count": 64, "qwen3_5.embedding_length": 5120, "qwen3_5.context_length": 262144 })).toBe(64 * 5120);
    expect(kvElementsPerToken({ "general.architecture": "glm_dsa_moe", "glm_dsa_moe.embedding_length": 0 })).toBeUndefined();
    expect(kvElementsPerToken({})).toBeUndefined();
    expect(kvElementsPerToken(undefined)).toBeUndefined();
  });
});

describe("footprintBytes", () => {
  const qwen36 = { weightsBytes: 23938333577, kvElementsPerToken: 10 * 2 * 512, contextTokens: 131072 };

  it("adds the KV cache for the window to the weights, by cache type", () => {
    const kv = (type: "f16" | "q8_0" | "q4_0") => footprintBytes(qwen36, type) - qwen36.weightsBytes;
    expect(kv("f16")).toBe(10240 * 2 * 131072); // 2.7 GB
    expect(kv("q8_0")).toBeCloseTo(10240 * (34 / 32) * 131072, 0);
    expect(kv("q4_0")).toBeCloseTo(10240 * (18 / 32) * 131072, 0);
  });

  it.each([
    { name: "below the cap, the window as asked", tokens: 65_536, sized: 65_536 },
    { name: "at the cap", tokens: LOCAL_CONTEXT_CAP, sized: LOCAL_CONTEXT_CAP },
    { name: "a 262,144 window is sized at the cap", tokens: 262_144, sized: LOCAL_CONTEXT_CAP },
    { name: "a 1,000,000 window is sized at the cap", tokens: 1_000_000, sized: LOCAL_CONTEXT_CAP },
  ])("caps the window the cache is sized at: $name", ({ tokens, sized }) => {
    expect(LOCAL_CONTEXT_CAP).toBe(131_072);
    for (const model of [qwen36, { weightsBytes: 10 * GB }]) {
      expect(footprintBytes({ ...model, contextTokens: tokens }, "q8_0")).toBe(footprintBytes({ ...model, contextTokens: sized }, "q8_0"));
    }
  });

  it("sizes a model with no architecture details at half its weights per 16,384 tokens", () => {
    expect(footprintBytes({ weightsBytes: 10 * GB, contextTokens: 16384 }, "f16")).toBe(15 * GB);
    expect(footprintBytes({ weightsBytes: 10 * GB, contextTokens: 65536 }, "q8_0")).toBe(30 * GB);
  });
});

describe("budget, pressure and cache type", () => {
  it("lets local models use 60% of total memory on a workstation and 50% when other services run", () => {
    expect(memoryBudget(128 * GB, false)).toBeCloseTo(76.8 * GB, 0);
    expect(memoryBudget(96 * GB, true)).toBe(48 * GB);
  });

  it("reads macOS's pressure level: 1 normal, 2 warning, 4 critical", () => {
    expect(["1\n", "2\n", "4\n", "nonsense"].map(pressureFromSysctl)).toEqual(["normal", "warn", "critical", "normal"]);
  });

  it("reads free memory as pressure elsewhere: under 10% warns, under 5% is critical", () => {
    expect([50, 10, 9.9, 5, 4.9].map((free) => pressureFromFree(free, 100))).toEqual(["normal", "normal", "warn", "warn", "critical"]);
  });

  it("uses a quantized KV cache only when flash attention is on as well", () => {
    const env = (values: Record<string, string>) => (name: string) => values[name];
    expect(kvCacheTypeFrom(env({ OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KV_CACHE_TYPE: "q8_0" }))).toBe("q8_0");
    expect(kvCacheTypeFrom(env({ OLLAMA_FLASH_ATTENTION: "true", OLLAMA_KV_CACHE_TYPE: "q4_0" }))).toBe("q4_0");
    expect(kvCacheTypeFrom(env({ OLLAMA_KV_CACHE_TYPE: "q8_0" }))).toBe("f16");
    expect(kvCacheTypeFrom(env({ OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KV_CACHE_TYPE: "f16" }))).toBe("f16");
    expect(kvCacheTypeFrom(env({}))).toBe("f16");
  });

  it("reads this machine's total memory and the cache type from the environment it is given", () => {
    const memory = machineMemory("linux", { OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KV_CACHE_TYPE: "q8_0" });
    expect(memory.total).toBe(totalmem());
    expect(["normal", "warn", "critical"]).toContain(memory.pressure);
    expect(memory.kvCacheType).toBe("q8_0");
  });
});
