import { describe, expect, it } from "vitest";

import { isOllamaCloudModel, LIGHT_LOCAL_MODEL, localModelFit, RECOMMENDED_LOCAL_MODEL, recommendLocalModel, SUGGESTED_LOCAL_MODELS, suggestedModelBytes, validLocalModelTag } from "./local-models.ts";

const GB = 1024 ** 3;

describe("localModelFit", () => {
  it("sizes a model against this machine's memory", () => {
    expect(localModelFit(5.2 * GB, 16 * GB)).toBe("fits");
    expect(localModelFit(9.3 * GB, 16 * GB)).toBe("tight");
    expect(localModelFit(19 * GB, 16 * GB)).toBe("tooBig");
    expect(localModelFit(65 * GB, 128 * GB)).toBe("fits");
  });

  it("does not warn when memory is unknown", () => {
    expect(localModelFit(65 * GB, 0)).toBe("fits");
  });
});

describe("suggested models", () => {
  it("are valid, unique Ollama tags with a size", () => {
    const tags = SUGGESTED_LOCAL_MODELS.map((model) => model.tag);
    expect(new Set(tags).size).toBe(tags.length);
    for (const model of SUGGESTED_LOCAL_MODELS) {
      expect(validLocalModelTag(model.tag)).toBe(true);
      expect(suggestedModelBytes(model)).toBeGreaterThan(GB);
    }
  });
});

describe("validLocalModelTag", () => {
  it("accepts library, namespaced and Hugging Face tags", () => {
    for (const tag of ["qwen3", "qwen3:8b", "library/llama3.1:latest", "hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M"]) expect(validLocalModelTag(tag)).toBe(true);
  });

  it("rejects paths, blanks and flags", () => {
    for (const tag of ["", "../etc", "a//b", "-rf", "a b", "a:b:c", 3]) expect(validLocalModelTag(tag)).toBe(false);
  });
});

describe("isOllamaCloudModel", () => {
  it("spots Ollama Cloud tags", () => {
    expect(isOllamaCloudModel("gpt-oss:120b-cloud")).toBe(true);
    expect(isOllamaCloudModel("glm-4.6:cloud")).toBe(true);
    expect(isOllamaCloudModel("qwen3:8b")).toBe(false);
  });

  it("spots a /api/tags row that names a remote host or model, whatever its tag", () => {
    expect(isOllamaCloudModel({ name: "standby-assistant:latest", remote_host: "https://ollama.com:443" })).toBe(true);
    expect(isOllamaCloudModel({ model: "kimi-k3", remote_model: "kimi-k3" })).toBe(true);
    expect(isOllamaCloudModel({ name: "glm-5.3:cloud" })).toBe(true);
    expect(isOllamaCloudModel({ name: "qwen3:8b", remote_host: "" })).toBe(false);
  });
});

describe("the setup wizard's local model pick", () => {
  const mac = (arch: string, gb: number) => ({ platform: "darwin", arch, memoryBytes: gb * GB });

  it("installs Gemma 4 e4b by default on Apple silicon with 16 GB or more", () => {
    for (const gb of [16, 24, 36, 128]) {
      const pick = recommendLocalModel(mac("arm64", gb));
      expect(pick).toMatchObject({ kind: "default", model: { tag: "gemma4:e4b", sizeGb: 6.6 } });
    }
  });

  it("offers the small Gemma 4 as optional between 8 GB and 16 GB", () => {
    for (const gb of [8, 12, 15]) {
      expect(recommendLocalModel(mac("arm64", gb))).toMatchObject({ kind: "optional", model: { tag: "gemma4:e2b-it-qat", sizeGb: 4.3 } });
    }
  });

  it("recommends nothing on Intel Macs or small computers, and uses the same tiers on Windows and Linux", () => {
    expect(recommendLocalModel(mac("x64", 64))).toEqual({ kind: "none", reason: "intel" });
    expect(recommendLocalModel(mac("arm64", 4))).toEqual({ kind: "none", reason: "lowMemory" });
    expect(recommendLocalModel({ platform: "linux", arch: "x64", memoryBytes: 64 * GB })).toMatchObject({ kind: "default", model: { tag: "gemma4:e4b" } });
    expect(recommendLocalModel({ platform: "win32", arch: "x64", memoryBytes: 12 * GB })).toMatchObject({ kind: "optional" });
  });

  it("never uses a moving tag", () => {
    expect(RECOMMENDED_LOCAL_MODEL).not.toMatch(/latest/);
    expect(LIGHT_LOCAL_MODEL).not.toMatch(/latest/);
  });
});
