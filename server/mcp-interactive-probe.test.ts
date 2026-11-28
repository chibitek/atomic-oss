import { describe, expect, it, vi } from "vitest";
import { createInteractiveMcpProbe } from "./mcp-interactive-probe.ts";
import type { McpProbeResult } from "./mcp-probe.ts";
import { MCP_SIGN_IN_TIMEOUT_MS } from "./mcp-remote-bridge.ts";

const spec = { command: "node", args: ["proxy.js", "https://example.test/mcp"], env: { ACCOUNT: "fictional-a" } };
const ok: McpProbeResult = { ok: true, tools: [] };

function setup() {
  const resolve: Array<(result: McpProbeResult) => void> = [];
  const run = vi.fn((_spec, _timeout, _signal) => new Promise<McpProbeResult>((done) => resolve.push(done)));
  return { run, resolve, probe: createInteractiveMcpProbe(run) };
}

describe("interactive MCP probes", () => {
  it("shares one five-minute probe across five concurrent clicks, then permits a fresh test", async () => {
    const { run, resolve, probe } = setup();
    const requests = Array.from({ length: 5 }, () => probe(structuredClone(spec)));
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][1]).toBe(300_000);
    expect(MCP_SIGN_IN_TIMEOUT_MS).toBe(300_000);
    resolve[0](ok);
    expect(await Promise.all(requests)).toEqual(Array(5).fill(ok));
    const next = probe(spec);
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(2);
    resolve[1](ok);
    await next;
  });

  it("keeps credentials and auth directories isolated but ignores object property order", async () => {
    const { run, resolve, probe } = setup();
    const requests = [probe(spec), probe({ env: spec.env, args: spec.args, command: spec.command }),
      probe({ ...spec, env: { ACCOUNT: "fictional-b" } }),
      probe({ ...spec, env: { ...spec.env, MCP_REMOTE_CONFIG_DIR: "/fictional/other" } })];
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(3);
    resolve.forEach((done) => done(ok));
    await Promise.all(requests);
  });

  it("cancels one caller without killing the other's callback listener", async () => {
    const { run, resolve, probe } = setup();
    const controller = new AbortController();
    const first = probe(spec, controller.signal);
    const second = probe(spec);
    await Promise.resolve();
    controller.abort();
    expect((await first).ok).toBe(false);
    expect(run.mock.calls[0][2].aborted).toBe(false);
    resolve[0](ok);
    expect(await second).toEqual(ok);
  });

  it("does not start for an already cancelled caller and clears failed starts", async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error("fixture failure")).mockResolvedValue(ok);
    const probe = createInteractiveMcpProbe(run);
    expect((await probe(spec, AbortSignal.abort())).ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
    await expect(probe(spec)).rejects.toThrow("fixture failure");
    expect(probe.has(spec)).toBe(false);
    expect(await probe(spec)).toEqual(ok);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("aborts when the final caller leaves and allows retry", async () => {
    const { run, resolve, probe } = setup();
    const controller = new AbortController();
    const first = probe(spec, controller.signal);
    await Promise.resolve();
    controller.abort();
    await first;
    expect(run.mock.calls[0][2].aborted).toBe(true);
    const next = probe(spec);
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(2);
    resolve.forEach((done) => done(ok));
    expect(await next).toEqual(ok);
  });
});
