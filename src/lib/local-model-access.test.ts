import { describe, expect, it } from "vitest";

import type { InstanceInfo } from "@/state/store";
import { t } from "./i18n";
import { botMustDelegate, enginesRunningLocalModels, localModelBlock } from "./local-model-access";

const engine = (instanceId: string, overrides: Partial<InstanceInfo> & { local?: string[] } = {}): InstanceInfo => {
  const { local = [], ...rest } = overrides;
  return {
    instanceId, driverKind: instanceId, displayName: instanceId[0]!.toUpperCase() + instanceId.slice(1),
    snapshot: { state: "available" },
    models: { default: "default", options: [{ id: "default", label: "Default" }, ...local.map((id) => ({ id, label: id, custom: true }))] },
    capabilities: { agentsMcp: true },
    ...rest,
  };
};

const writer = { tier: "writing" };
const chief = { chiefOfStaff: true };

describe("local models in a bot's model picker", () => {
  it("knows which bots hand work to teammates", () => {
    expect(botMustDelegate({ builtin: "chibi" })).toBe(true);
    expect(botMustDelegate(chief)).toBe(true);
    expect(botMustDelegate({ tier: "orchestrator" })).toBe(true);
    expect(botMustDelegate(writer)).toBe(false);
  });

  it("lets any bot use local models on an engine that can run its tools and teammates", () => {
    expect(localModelBlock(writer, engine("claude"))).toBeUndefined();
    expect(localModelBlock(chief, engine("claude"))).toBeUndefined();
  });

  it("greys them out, with the reason, where the bot cannot work", () => {
    expect(localModelBlock(writer, engine("apple", { capabilities: { chatOnly: true } }))).toBe("model.localBlocked.chatOnly");
    expect(localModelBlock(chief, engine("plain", { capabilities: { agentsMcp: false } }))).toBe("model.localBlocked.delegate");
    expect(localModelBlock(writer, engine("plain", { capabilities: { agentsMcp: false } }))).toBeUndefined();
    // Plain words, one line, no em dash.
    for (const key of ["model.localBlocked.chatOnly", "model.localBlocked.delegate", "model.localElsewhere"] as const) {
      expect(t(key)).not.toMatch(/—/);
    }
  });

  it("names the engines that list local models, for an engine that has none", () => {
    const engines = [
      engine("claude", { local: ["ollama::qwen3:8b"] }),
      engine("cursor"),
      engine("pi", { local: ["ollama::qwen3:8b"], capabilities: { agentsMcp: false } }),
      // Atomic Engine's own default is a Local row, but not a local model.
      engine("atomic", { models: { default: "agent-default", options: [{ id: "agent-default", label: "Atomic Engine default", custom: true }] } }),
      engine("gone", { local: ["ollama::qwen3:8b"], snapshot: { state: "unavailable" } as InstanceInfo["snapshot"] }),
    ];
    expect(enginesRunningLocalModels(writer, engines)).toEqual(["Claude", "Pi"]);
    expect(enginesRunningLocalModels(chief, engines)).toEqual(["Claude"]);
  });
});
