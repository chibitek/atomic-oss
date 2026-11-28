import { describe, expect, it } from "vitest";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EngineRestStore } from "./engine-rest.ts";
import { accountStops, INJECTED_SCOPE, injectedModel, modelScope, refusedModelScope, restScope } from "./injected-model-rest.ts";

const claude = { instanceId: "claude", driverKind: "claudeAgent" };
const hermes = { instanceId: "hermes", driverKind: "hermesAgent" };

describe("models an engine's CLI sends to another host", () => {
  it("rests an Ollama model on Claude alone, never the Claude account", () => {
    expect(injectedModel("ollama::qwen3:8b")).toBe(true);
    expect(restScope(claude, "ollama::qwen3:8b")).toBe(INJECTED_SCOPE);
    expect(accountStops("ollama::qwen3:8b")).toBe(false);
  });

  it("leaves the engine's own models, and Hermes' providers, as they were", () => {
    expect(injectedModel("claude-opus-5-5")).toBe(false);
    expect(restScope(claude, "claude-opus-5-5")).toBeUndefined();
    expect(accountStops("claude-opus-5-5")).toBe(true);
    expect(restScope(hermes, "deepinfra:XiaomiMiMo/MiMo-V2.6-Pro")).toBe("deepinfra");
    expect(restScope(claude, undefined)).toBeUndefined();
    expect(accountStops(undefined)).toBe(true);
  });
});

// 2026-11-10 review: a model refusal had no scope on Claude, so one bot on a
// model the plan does not open benched every bot on Claude's other models.
describe("a model the account may not use", () => {
  const refusal = "There's an issue with the selected model (claude-fable-5-2). It may not exist or you may not have access to it. Run /model to pick a different model.";

  it("gets its own rest scope, and nothing else does", () => {
    expect(refusedModelScope(refusal, "claude-fable-5-2")).toBe("model:claude-fable-5-2");
    expect(refusedModelScope(refusal, undefined)).toBeUndefined();
    expect(refusedModelScope("Login expired \u00b7 Run /login to sign in again, or re-authenticate your Anthropic profile", "claude-opus-5-5")).toBeUndefined();
    expect(refusedModelScope(undefined, "claude-opus-5-5")).toBeUndefined();
    expect(modelScope("claude-opus-5-5")).toBe("model:claude-opus-5-5");
    expect(modelScope(undefined)).toBeUndefined();
  });

  it("rests that model alone: the engine's other models stay free", () => {
    const dir = mkdtempSync(join(tmpdir(), "model-rest-"));
    try {
      const rests = new EngineRestStore(dir);
      rests.rest("claude", undefined, "request_rejected", { scope: refusedModelScope(refusal, "claude-fable-5-2"), model: "claude-fable-5-2", message: refusal });
      // As engineResting reads it: the account first, then the model's own scope.
      const resting = (model: string) => rests.resting("claude", undefined, undefined) ?? rests.resting("claude", undefined, modelScope(model), true);
      expect(resting("claude-fable-5-2")).toMatchObject({ reason: "request_rejected", scope: "model:claude-fable-5-2" });
      expect(resting("claude-opus-5-5")).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
