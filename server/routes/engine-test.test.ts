// POST /api/engines/:instanceId/test over a real HTTP server: a person's
// Test on an account row. The turn itself is a fake here; what is checked is
// what the route does with its answer, and above all what it does to the
// engine's rest.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { EngineTestResponse } from "../../shared/engine-test.ts";
import type { ProviderSnapshot } from "../contracts.ts";
import { EngineRestStore } from "../engine-rest.ts";
import type { TurnTestResult } from "../engine-turn-test.ts";
import { json, readBody } from "../harness/http.ts";
import { createEngineTestRoutes } from "./engine-test.ts";
import { dispatchRoutes } from "./table.ts";

const servers: Server[] = [];
let dir = "";
let now = 0;
let rests: EngineRestStore;
let snapshots: Record<string, ProviderSnapshot> = {};
let turns: string[] = [];
let lines: string[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omb-engine-test-route-"));
  now = Date.parse("2026-12-23T15:00:00Z");
  rests = new EngineRestStore(dir, () => now);
  snapshots = { grok: { state: "available", authenticated: true, account: { email: "seat@example.test" } } };
  turns = [];
  lines = [];
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  rmSync(dir, { recursive: true, force: true });
});

async function serve(result: TurnTestResult, options: { disabled?: boolean } = {}) {
  const routes = [createEngineTestRoutes({
    describe: async (instanceId) => snapshots[instanceId] ? { instanceId, snapshot: snapshots[instanceId] } : undefined,
    run: async (instanceId) => { turns.push(instanceId); return result; },
    clearRest: (instanceId) => rests.clear(instanceId, "test"),
    disabled: () => Boolean(options.disabled),
    fromBot: (req) => req.headers.authorization === "Bearer bot-token",
    log: (line) => lines.push(line),
  })];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, {
      req, res, url, path: url.pathname, method: req.method ?? "GET",
      auth: { kind: "loopback", scopes: ["admin", "client"] }, json, readBody,
    });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (instanceId: string, headers: Record<string, string> = {}, method = "POST") => {
    const response = await fetch(`${base}/api/engines/${encodeURIComponent(instanceId)}/test`, { method, headers });
    return { status: response.status, body: await response.json() as EngineTestResponse & { error?: string; from?: string } };
  };
}

describe("POST /api/engines/:instanceId/test", () => {
  it("a passing test puts a resting engine back to work, whatever it was resting for", async () => {
    for (const reason of ["usage_limited", "provider_error", "auth_failed", "rate_limited"] as const) {
      rests.rest("grok", "seat@example.test", reason);
      expect(rests.resting("grok", "seat@example.test")).toBeDefined();
      const test = await serve({ ok: true });
      expect(await test("grok")).toEqual({ status: 200, body: { ok: true, restCleared: true, account: { email: "seat@example.test" } } });
      expect(rests.resting("grok", "seat@example.test")).toBeUndefined();
      expect(rests.historyRecords().find((record) => record.reason === reason)).toMatchObject({ endedBy: "test", endedAt: now });
      now += 60_000;
    }
  });

  it("a passing test on an engine that was not resting says so and changes nothing", async () => {
    const test = await serve({ ok: true });
    expect((await test("grok")).body).toEqual({ ok: true, restCleared: false, account: { email: "seat@example.test" } });
    expect(rests.historyRecords()).toEqual([]);
    expect(lines).toEqual(["[accounts] grok test passed"]);
  });

  it("a failing test never shortens a rest, and says what the provider said", async () => {
    const rested = rests.rest("grok", "seat@example.test", "usage_limited");
    const test = await serve({ ok: false, cause: "provider", failure: "usage_limited", message: "usage balance exhausted" });
    expect(await test("grok")).toEqual({ status: 200, body: {
      ok: false, cause: "provider", failure: "usage_limited", message: "usage balance exhausted", account: { email: "seat@example.test" } } });
    expect(rests.resting("grok", "seat@example.test")).toMatchObject({ until: rested.until });
    expect(rests.historyRecords()[0]).not.toHaveProperty("endedBy");
    expect(lines).toEqual(["[accounts] grok test failed: usage_limited"]);
  });

  it("a test that timed out leaves the rest alone too", async () => {
    const rested = rests.rest("grok", "seat@example.test", "provider_error");
    const test = await serve({ ok: false, cause: "timeout" });
    expect((await test("grok")).body).toEqual({ ok: false, cause: "timeout", account: { email: "seat@example.test" } });
    expect(rests.resting("grok", "seat@example.test")).toMatchObject({ until: rested.until });
  });

  it("fails a signed-out or missing engine without sending a turn", async () => {
    snapshots.claude = { state: "available", authenticated: false };
    snapshots.kimi = { state: "unavailable", reason: "Kimi Code is not installed" };
    const test = await serve({ ok: true });
    expect((await test("claude")).body).toEqual({ ok: false, cause: "signed-out" });
    expect((await test("kimi")).body).toEqual({ ok: false, cause: "unavailable", message: "Kimi Code is not installed" });
    expect(turns).toEqual([]);
  });

  it("answers 409 while another test of the engine runs, and 404 for an engine that does not exist", async () => {
    rests.rest("grok", "seat@example.test", "usage_limited");
    expect((await (await serve({ ok: false, cause: "busy" }))("grok")).status).toBe(409);
    expect(rests.resting("grok", "seat@example.test")).toBeDefined();
    expect((await (await serve({ ok: true }))("nobody")).status).toBe(404);
    expect((await (await serve({ ok: false, cause: "unavailable" }))("grok")).status).toBe(404);
  });

  it("is a person's action: refused from a bot and on a hosted workspace, and only POST", async () => {
    rests.rest("grok", "seat@example.test", "usage_limited");
    expect((await (await serve({ ok: true }))("grok", { authorization: "Bearer bot-token" })).status).toBe(403);
    expect((await (await serve({ ok: true }, { disabled: true }))("grok")).status).toBe(403);
    expect((await (await serve({ ok: true }))("grok", {}, "GET")).body).toEqual({ from: "inline routes" });
    expect(turns).toEqual([]);
    expect(rests.resting("grok", "seat@example.test")).toBeDefined();
  });
});
