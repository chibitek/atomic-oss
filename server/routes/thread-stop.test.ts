// POST /api/bots/:botId/threads/:threadId/stop over a real HTTP server: it
// stops only a thread the named bot owns, and does nothing when that thread
// is idle.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { json, readBody } from "../harness/http.ts";
import { dispatchRoutes } from "./table.ts";
import { createThreadStopRoutes } from "./thread-stop.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

async function serve(threads: Record<string, { bot: string; working: boolean }>) {
  const stopped: string[] = [];
  const held: string[] = [];
  const resumed: string[] = [];
  const routes = [createThreadStopRoutes({
    owns: (botId, threadId) => threads[threadId]?.bot === botId,
    working: (_botId, threadId) => threads[threadId]?.working === true,
    stop: async (botId, threadId) => { stopped.push(`${botId}/${threadId}`); },
    hold: async (botId, threadId) => { held.push(`${botId}/${threadId}`); return "held"; },
    resume: async (botId, threadId) => { resumed.push(`${botId}/${threadId}`); return "resumed"; },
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
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string) => {
    const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) });
    return { status: response.status, body: await response.json() as any };
  };
  return { call, stopped, held, resumed };
}

describe("thread stop route", () => {
  it("stops a working thread of the named bot", async () => {
    const { call, stopped } = await serve({ t1: { bot: "b1", working: true } });
    expect(await call("POST", "/api/bots/b1/threads/t1/stop")).toEqual({ status: 200, body: { ok: true, wasWorking: true } });
    expect(stopped).toEqual(["b1/t1"]);
  });

  it("is a no-op on an idle thread", async () => {
    const { call, stopped } = await serve({ t1: { bot: "b1", working: false } });
    expect(await call("POST", "/api/bots/b1/threads/t1/stop")).toEqual({ status: 200, body: { ok: true, wasWorking: false } });
    expect(stopped).toEqual([]);
  });

  it("refuses another bot's thread, an unknown thread and other methods", async () => {
    const { call, stopped } = await serve({ t1: { bot: "b1", working: true }, room: { bot: "someone-else", working: true } });
    expect((await call("POST", "/api/bots/b2/threads/t1/stop")).status).toBe(404);
    expect((await call("POST", "/api/bots/b1/threads/room/stop")).status).toBe(404);
    expect((await call("POST", "/api/bots/b1/threads/missing/stop")).status).toBe(404);
    expect((await call("GET", "/api/bots/b1/threads/t1/stop")).status).toBe(405);
    expect((await call("POST", "/api/bots/b1/interrupt")).body).toEqual({ from: "inline routes" });
    expect(stopped).toEqual([]);
  });

  it("holds and resumes a thread the named bot owns, and refuses another's", async () => {
    const { call, stopped, held, resumed } = await serve({ t1: { bot: "b1", working: true } });
    expect(await call("POST", "/api/bots/b1/threads/t1/pause")).toEqual({ status: 200, body: { ok: true, outcome: "held" } });
    expect(await call("POST", "/api/bots/b1/threads/t1/resume")).toEqual({ status: 200, body: { ok: true, outcome: "resumed" } });
    expect(held).toEqual(["b1/t1"]);
    expect(resumed).toEqual(["b1/t1"]);
    expect(stopped).toEqual([]);
    expect((await call("POST", "/api/bots/b2/threads/t1/pause")).status).toBe(404);
    expect((await call("GET", "/api/bots/b1/threads/t1/pause")).status).toBe(405);
  });
});
