import { describe, expect, it } from "vitest";

import { noCoordinationPrompt } from "./coordination-fallback.ts";

describe("noCoordinationPrompt", () => {
  it("says nothing when the teammate tools are mounted", () => {
    expect(noCoordinationPrompt({ agentsMounted: true, depthCapped: false, engineHasAgents: true, engineName: "Antigravity" })).toBe("");
  });
  it("names the one-handoff limit on a delegated turn instead of the engine (Nov 13 iOS gap)", () => {
    const text = noCoordinationPrompt({ agentsMounted: false, depthCapped: true, engineHasAgents: true, engineName: "Antigravity" });
    expect(text).toMatch(/one handoff per request/);
    expect(text).toMatch(/not that your engine cannot coordinate/);
  });
  it("names the engine when it has no teammate tools at all", () => {
    const text = noCoordinationPrompt({ agentsMounted: false, depthCapped: false, engineHasAgents: false, engineName: "Apple Intelligence" });
    expect(text).toMatch(/Apple Intelligence runs without Atomic's teammate tools/);
  });
});
