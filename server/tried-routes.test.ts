import { describe, expect, it } from "vitest";

import { restingRoute, wasTried } from "./tried-routes.ts";

const claude = { instanceId: "claude", driverKind: "claudeAgent" };

describe("a turn that starts on a resting model", () => {
  it("rules out only that model when the account itself is free", () => {
    const tried = [restingRoute(claude, "claude-fable-5-2", true)];
    expect(wasTried(tried, claude, "claude-fable-5-2")).toBe(true);
    expect(wasTried(tried, claude, "claude-opus-5")).toBe(false);
  });

  it("rules out the account when the whole engine rests", () => {
    expect(wasTried([restingRoute(claude, "claude-fable-5-2", false)], claude, "claude-opus-5")).toBe(true);
  });
});
