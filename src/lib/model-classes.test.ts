import { afterAll, describe, expect, it, vi } from "vitest";

// The store module touches window/localStorage at import time.
vi.hoisted(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
});
afterAll(() => vi.unstubAllGlobals());

const { buildClassLookup, classChipLabel, classOfModel } = await import("./model-classes");

const lookup = buildClassLookup({
  models: [
    { id: "gpt-6-astra", label: "GPT-6 Astra", runs: [{ driverKind: "codex", model: "gpt-6-astra" }, { driverKind: "hermesAgent", model: "nous:openai/gpt-6-astra" }],
      modelClass: { modelClass: "Mezcal", source: "baseline", variants: [] } },
    { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", runs: [{ driverKind: "antigravityAgent", model: "gemini-3.8-flash-high", effort: "high" }],
      modelClass: { modelClass: "Reposado", source: "artificial-analysis", variants: [] } },
    { id: "ollama::gemma4:12b", label: "ollama::gemma4:12b", runs: [], overrideOnly: true, modelClass: { modelClass: "Plata", source: "override", variants: [] } },
  ],
});

describe("model classes in the renderer", () => {
  it("finds a model's class by engine and id, by id alone, and calls an ungraded local model Añejo", () => {
    expect(classOfModel(lookup, "codex", "gpt-6-astra")).toEqual({ modelClass: "Mezcal" });
    expect(classOfModel(lookup, "antigravityAgent", "gemini-3.8-flash-high")).toEqual({ modelClass: "Reposado", effort: "high" });
    // Atomic Engine running a Hermes id runs the same model.
    expect(classOfModel(lookup, "customAcp", "nous:openai/gpt-6-astra")).toEqual({ modelClass: "Mezcal" });
    expect(classOfModel(lookup, "ollamaLocal", "ollama::gemma4:12b")).toEqual({ modelClass: "Plata" });
    expect(classOfModel(lookup, "ollamaLocal", "ollama::llama9:8b")).toEqual({ modelClass: "Añejo" });
    expect(classOfModel(lookup, "ollamaLocal", "llama9:8b", true)).toEqual({ modelClass: "Añejo" });
    expect(classOfModel(lookup, "codex", "gpt-9")).toBeUndefined();
    expect(classOfModel(null, "codex", "gpt-6-astra")).toBeUndefined();
  });

  it("labels the chip with the class and a short effort", () => {
    expect(["low", "medium", "high", undefined, "xhigh", "none"].map((effort) => classChipLabel("Mezcal", effort)))
      .toEqual(["Mezcal (Low)", "Mezcal (Med)", "Mezcal (High)", "Mezcal", "Mezcal (X-High)", "Mezcal"]);
    expect(classChipLabel("Añejo", "medium")).toBe("Añejo (Med)");
  });
});
