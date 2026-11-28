import { describe, expect, it } from "vitest";

import type { InstanceInfo } from "@/state/store";
import { modelsByClass, railEntryFor, railInstances } from "./engine-choices";

const instance = (instanceId: string, driverKind: string, displayName: string, options: string[], extra: Partial<InstanceInfo> = {}): InstanceInfo => ({
  instanceId, driverKind, displayName, owner: "company", snapshot: { state: "available", authenticated: true },
  models: { default: options[0] ?? "", options: options.map((id) => ({ id, label: id })) }, ...extra,
});

describe("the model picker's providers rail", () => {
  it("shows OpenCode's Go plan and OpenRouter key as two providers, each with only its own models", () => {
    const rail = railInstances([
      instance("claude", "claudeAgent", "Claude", ["opus"]),
      instance("opencode", "opencodeGo", "OpenCode", ["openrouter/anthropic/claude-fable", "opencode-go/glm-5.2", "openrouter/openai/gpt-6-sol"]),
    ]);
    expect(rail.map((entry) => [entry.railLabel, entry.instanceId, entry.models.options.map((option) => option.id), entry.models.default])).toEqual([
      ["Claude", "claude", ["opus"], "opus"],
      ["OpenCode Go", "opencode", ["opencode-go/glm-5.2"], "opencode-go/glm-5.2"],
      ["OpenRouter", "opencode", ["openrouter/anthropic/claude-fable", "openrouter/openai/gpt-6-sol"], "openrouter/anthropic/claude-fable"],
    ]);
    expect(new Set(rail.map((entry) => entry.railKey)).size).toBe(rail.length);
    expect(railEntryFor(rail, "opencode", "openrouter/openai/gpt-6-sol")?.railLabel).toBe("OpenRouter");
    expect(railEntryFor(rail, "opencode", "opencode-go/glm-5.2")?.railLabel).toBe("OpenCode Go");
  });

  it("orders an entry's models best class first, ungraded last", () => {
    const classOf = (id: string) => ({ a: "Reposado", b: "Mezcal" } as const)[id as "a" | "b"];
    expect(modelsByClass([{ id: "x" }, { id: "a" }, { id: "b" }], classOf)).toEqual([
      { modelClass: "Mezcal", models: [{ id: "b" }] },
      { modelClass: "Reposado", models: [{ id: "a" }] },
      { models: [{ id: "x" }] },
    ]);
  });
});
