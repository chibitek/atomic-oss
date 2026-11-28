import { describe, expect, it } from "vitest";

import { MAX_MCP_SERVERS } from "./mcp-registry.ts";

describe("MCP servers a person can add", () => {
  it("is not held to 20", () => {
    // Erick, 2026-11-22: "You can add at most 20 MCP servers" blocked adding GitHub. Engines with a
    // per-session cap (Hermes: 16) are limited by their own driver, never by refusing to add a server.
    expect(MAX_MCP_SERVERS).toBeGreaterThanOrEqual(500);
  });
});
