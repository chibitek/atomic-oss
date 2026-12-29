import { describe, expect, it, vi } from "vitest";
import { recoverClaudeMcpCatalog } from "./claude-mcp-recovery.ts";

describe("Claude live MCP recovery", () => {
  it("reconnects only the missing configured server before admitting a user message", async () => {
    let reconnected = false;
    const request = vi.fn(async (request: Record<string, unknown>) => {
      if (request.subtype === "mcp_reconnect") { reconnected = true; return {}; }
      return { mcpServers: [{name: "notes", status: "connected"}, ...(reconnected ? [{name: "mochii", status: "connected"}] : [])] };
    });
    const report = vi.fn();
    expect(await recoverClaudeMcpCatalog({names: ["mochii", "notes"], threadId: "t", request, report, cancelled: () => false, notice: () => {}, waits: [0, 0]})).toBe(true);
    expect(request.mock.calls.map(([call]) => call)).toEqual([{subtype: "mcp_status"}, {subtype: "mcp_reconnect", serverName: "mochii"}, {subtype: "mcp_status"}]);
    expect(report.mock.calls).toEqual([["mochii", "ok"], ["notes", "ok"]]);
  });
  it("blocks an exhausted session and names the dependency without raw error text", async () => {
    const notice = vi.fn(); const report = vi.fn();
    expect(await recoverClaudeMcpCatalog({names: ["mochii"], threadId: "t", request: async () => {throw new Error("private error");}, report, notice, cancelled: () => false, waits: [0, 0]})).toBe(false);
    expect(report).toHaveBeenCalledWith("mochii", "start-failed");
    expect(notice.mock.calls.at(-1)?.[0]).toContain("Work blocked");
    expect(JSON.stringify(notice.mock.calls)).not.toContain("private error");
  });
});
