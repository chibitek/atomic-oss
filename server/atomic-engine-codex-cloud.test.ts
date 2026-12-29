import { describe, expect, it } from "vitest";
import { classPick, isOllamaCloudTag, runnableOnProvider } from "./atomic-engine-classes.ts";

const kimi = { id: "kimi-k3", modelClass: "Plata", runs: [
  { driverKind: "codex", model: "kimi-k3:cloud" },
  { driverKind: "ollamaCloud", model: "kimi-k3" },
] } as never;

describe("Codex never gets an Ollama :cloud model", () => {
  it("recognises the cloud tag", () => {
    expect(isOllamaCloudTag("kimi-k3:cloud")).toBe(true);
    expect(isOllamaCloudTag("gpt-5.6-sol")).toBe(false);
    expect(runnableOnProvider("openai-codex", "glm-5.3:cloud")).toBe(false);
    expect(runnableOnProvider("ollama-cloud", "kimi-k3")).toBe(true);
  });
  it("classPick skips a codex run tagged :cloud for a ChatGPT account", () => {
    expect(classPick("openai-codex", [kimi], ["Plata"])).toBeUndefined();
    expect(classPick("ollama-cloud", [kimi], ["Plata"])).toEqual({ model: "kimi-k3", modelClass: "Plata" });
  });
});

