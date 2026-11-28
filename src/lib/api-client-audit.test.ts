// The 30-second default audit: routes that wait on slow server work get the
// long ceiling; quick reads keep 30 seconds so a stalled pane still says so.
import { describe, expect, it } from "vitest";
import { DEFAULT_API_TIMEOUT_MS, LONG_API_TIMEOUT_MS, defaultApiTimeoutMs } from "./api-client";

describe("audited long routes", () => {
  it.each([
    ["PUT", "/api/config"],
    ["PATCH", "/api/config"],
    ["POST", "/api/provider-accounts"],
    ["PUT", "/api/provider-accounts/openrouter-1/key"],
    ["PATCH", "/api/provider-accounts/openrouter-1"],
    ["DELETE", "/api/provider-accounts/openrouter-1"],
    ["PATCH", "/api/instances/claude"],
    ["DELETE", "/api/instances/claude"],
    ["PUT", "/api/engine-owners/claude"],
    ["POST", "/api/instances/claude/refresh-models"],
    ["POST", "/api/instances/codex/auth/start"],
    ["POST", "/api/instances/codex/auth/complete"],
    ["POST", "/api/instances/codex/auth/sign-out"],
    ["GET", "/api/instances"],
    ["POST", "/api/nexus-memory/import-offer"],
    ["GET", "/api/team-library/catalog"],
    ["GET", "/api/team-library/teams/sales"],
    ["POST", "/api/team-library/github"],
    ["GET", "/api/repos/github"],
    ["GET", "/api/tts/voices"],
    ["POST", "/api/repos/worktrees/abc/remove"],
    ["GET", "/api/search?q=invoice"],
    ["GET", "/api/usage?from=2026-11-01"],
  ])("%s %s waits up to 10 minutes", (method, path) => {
    expect(defaultApiTimeoutMs(path, method)).toBe(LONG_API_TIMEOUT_MS);
  });

  it.each([
    ["GET", "/api/config"],
    ["GET", "/api/provider-accounts"],
    ["GET", "/api/instances/claude"],
    ["DELETE", "/api/mcp/servers/github"],
    ["GET", "/api/nexus-memory/items"],
    ["GET", "/api/nexus-memory"],
    ["PUT", "/api/nexus-memory/settings"],
    ["GET", "/api/threads/t1/messages"],
    ["POST", "/api/team-rooms/r1/read"],
    ["PUT", "/api/pins/order"],
  ])("%s %s keeps the 30-second default", (method, path) => {
    expect(defaultApiTimeoutMs(path, method)).toBe(DEFAULT_API_TIMEOUT_MS);
  });

  it("matches the method in any case", () => {
    expect(defaultApiTimeoutMs("/api/config", "put")).toBe(LONG_API_TIMEOUT_MS);
  });
});
