import { describe, expect, it, vi } from "vitest";
import { CODEX_MCP_RECOVERY_WAITS, codexMcpMissingNotice, recoverCodexMcpCatalog } from "./codex-mcp-recovery.ts";

const mounts = new Map([["mochii_openmausbot", "mochii"]]);
const connected = { name: "mochii_openmausbot", tools: {}, runtimeStatus: "connected" };
function setup(request: (method: string, params: unknown) => Promise<unknown>) {
  return { mounts, threadId: "atomic-thread", nativeThreadId: "native-thread", request, cancelled: () => false, waiting: vi.fn(), notice: vi.fn(), waits: [0, 0], gracePollMs: 0, report: vi.fn() };
}
describe("Codex MCP catalog recovery", () => {
  it("reloads a missing server before allowing work, using its mounted alias", async () => {
    let checks = 0;
    const request = vi.fn(async (method: string) => method === "mcpServerStatus/list" ? { data: ++checks < 3 ? [] : [connected] } : {});
    const options = setup(request);
    await recoverCodexMcpCatalog(options);
    expect(request.mock.calls.map(([method]) => method)).toEqual(["mcpServerStatus/list", "config/mcpServer/reload", "mcpServerStatus/list", "config/mcpServer/reload", "mcpServerStatus/list"]);
    expect(options.report.mock.calls).toEqual([["mochii", "ok"]]);
    expect(options.waiting).toHaveBeenCalledOnce();
    expect(options.notice).not.toHaveBeenCalled();
  });
  it("reports a connector that failed on its own and continues the turn instead of blocking it", async () => {
    const options = setup(vi.fn(async () => ({ data: [{ name: "mochii_openmausbot", tools: {}, runtimeStatus: "failed" }] })));
    await expect(recoverCodexMcpCatalog(options)).resolves.toBeUndefined();
    expect(options.report.mock.calls).toEqual([["mochii", "start-failed"]]);
    expect(options.notice).toHaveBeenCalledOnce();
    expect(options.notice.mock.calls[0]![0]).toContain('"mochii" connector is not available');
  });
  it("accepts a resource-only server and follows pagination", async () => {
    const options = setup(async (_method, params) => (params as {cursor?: string}).cursor ? { data: [connected] } : { data: [], nextCursor: "next" });
    await recoverCodexMcpCatalog(options);
    expect(options.waiting).not.toHaveBeenCalled();
  });
  it.each(["disabled", "cancelled", "notStarted"])("does not treat a %s runtime as a connector failure, and never blocks", async (runtimeStatus) => {
    const options = setup(async () => ({ data: [{ ...connected, runtimeStatus }] }));
    await expect(recoverCodexMcpCatalog(options)).resolves.toBeUndefined();
    expect(options.report).not.toHaveBeenCalled();
  });
  it("gives a starting connector a grace period before counting the attempt as failed", async () => {
    let lists = 0;
    const request = vi.fn(async (method: string) => method !== "mcpServerStatus/list" ? {} : { data: [++lists < 3 ? { ...connected, runtimeStatus: "starting" } : connected] });
    const options = setup(request);
    await recoverCodexMcpCatalog(options);
    expect(lists).toBe(3);
    expect(request.mock.calls.some(([method]) => method === "config/mcpServer/reload")).toBe(false);
    expect(options.waiting).not.toHaveBeenCalled();
    expect(options.report.mock.calls).toEqual([["mochii", "ok"]]);
  });
  it("does not mark a connector that is still starting after the grace period as failed", async () => {
    const options = setup(async () => ({ data: [{ ...connected, runtimeStatus: "starting" }] }));
    await expect(recoverCodexMcpCatalog(options)).resolves.toBeUndefined();
    expect(options.report).not.toHaveBeenCalled();
  });
  it("does not retry an authentication requirement, marks nothing failed, and exposes no raw server errors", async () => {
    const request = vi.fn(async () => ({ data: [{ ...connected, runtimeStatus: "authenticationRequired", toolsError: "sensitive error" }] }));
    const options = setup(request);
    await expect(recoverCodexMcpCatalog(options)).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledOnce();
    expect(options.report).not.toHaveBeenCalled();
    expect(JSON.stringify(options.notice.mock.calls)).not.toContain("sensitive error");
  });
  it("never blocks the turn when the inventory RPC is unsupported, and marks no connector failed", async () => {
    const request = vi.fn(async () => { throw new Error("unsupported sensitive details"); });
    const options = setup(request);
    await expect(recoverCodexMcpCatalog(options)).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledTimes(5);
    expect(options.report).not.toHaveBeenCalled();
  });
  it("marks only the connector that failed on its own, not every mounted connector", async () => {
    const many = new Map([["m_a", "a"], ["m_b", "b"], ["m_c", "c"], ["m_d", "d"]]);
    const options = { ...setup(async () => ({ data: [
      { name: "m_a", tools: {}, runtimeStatus: "connected" },
      { name: "m_b", tools: {}, runtimeStatus: "failed" },
      { name: "m_c", tools: {}, runtimeStatus: "connected" },
    ] })), mounts: many };
    await recoverCodexMcpCatalog(options);
    expect(options.report.mock.calls).toEqual([["a", "ok"], ["b", "start-failed"], ["c", "ok"]]);
    // one summary line for both missing connectors, not one notice each
    expect(options.notice).toHaveBeenCalledOnce();
    expect(options.notice.mock.calls[0]![0]).toBe('2 connectors are not available in this session ("b", "d"), so this request continues without them. Reconnect them in Settings > Marketplace if you need them.');
  });
  it("uses shorter waits than the shared 30 s + 90 s default", () => {
    expect(CODEX_MCP_RECOVERY_WAITS.reduce((sum, wait) => sum + wait, 0)).toBeLessThanOrEqual(15_000);
    expect(codexMcpMissingNotice([])).toBe("");
  });
  it("stops recovery when interrupted without reporting a connector failure", async () => {
    let stopped = false;
    const options = setup(async () => { stopped = true; return { data: [] }; });
    options.cancelled = () => stopped;
    await recoverCodexMcpCatalog(options);
    expect(options.report).not.toHaveBeenCalled();
    expect(options.notice).not.toHaveBeenCalled();
  });
});
