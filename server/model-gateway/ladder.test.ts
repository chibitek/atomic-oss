import { describe, expect, it } from "vitest";

import { autoLadder, modelsFor } from "./ladder.ts";

describe("the atomic/auto ladder", () => {
  const served = ["llama3.3:70b", "qwen3.5:cloud", "kimi-k3:cloud", "glm-5.3:cloud", "deepseek-v4-pro:cloud", "gpt-oss:20b"];

  it("puts the Ollama subscription first, in Erick's locked order, then local models", () => {
    expect(autoLadder(served)).toEqual(["glm-5.3:cloud", "deepseek-v4-pro:cloud", "qwen3.5:cloud", "kimi-k3:cloud", "llama3.3:70b", "gpt-oss:20b"]);
  });

  it("skips a resting model, but tries everything when all of them rest", () => {
    expect(autoLadder(served, (model) => model === "glm-5.3:cloud")[0]).toBe("deepseek-v4-pro:cloud");
    expect(autoLadder(["a:cloud", "b"], () => true)).toEqual(["a:cloud", "b"]);
  });

  it("walks the ladder for atomic/auto and only the asked model otherwise", () => {
    expect(modelsFor("atomic/auto", served)).toHaveLength(6);
    expect(modelsFor("gpt-oss:20b", served)).toEqual(["gpt-oss:20b"]);
    expect(modelsFor("claude-opus-5", served)).toEqual([]);
    expect(modelsFor("atomic/auto", [])).toEqual([]);
  });
});
