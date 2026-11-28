// Gateway hygiene through a real HTTP socket: a silent upstream is bounded,
// a caller that hangs up cancels its upstream request, the caller's model
// string cannot forge log lines, and the spend cap and usage ledger see
// every call.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS } from "../routes/table.ts";
import { GatewayRests } from "./failover.ts";
import { createModelGatewayRoutes, type ModelGatewayDeps } from "./route.ts";
import { usageMeter } from "./usage.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); })));
});

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const assistant = { kind: "assistant", assistant: { id: "asst_1", label: "Codex" }, scopes: [] } as unknown as RequestAuth;
type Booked = Parameters<NonNullable<ModelGatewayDeps["book"]>>[0];

async function setup(answer: (req: IncomingMessage, res: ServerResponse, model: string) => void, deps: Partial<ModelGatewayDeps> = {}) {
  const calls: string[] = [];
  const upstream = await listen(createServer(async (req, res) => {
    calls.push(req.url!);
    if (req.url === "/v1/models") return json(res, 200, { data: [{ id: "llama3.3:70b" }] });
    const body = await readBody(req);
    answer(req, res, body.model);
  }));
  const lines: string[] = [];
  const booked: Booked[] = [];
  const route = createModelGatewayRoutes({ upstream: () => ({ baseUrl: `${upstream}/v1` }), rests: new GatewayRests(), log: (line) => lines.push(line), book: (row) => booked.push(row), ...deps });
  const gateway = await listen(createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    const out = await route({ req, res, url, path: url.pathname, method: req.method!, auth: assistant, json, readBody });
    if (out === PASS) json(res, 418, { passed: true });
  }));
  return { gateway, calls, lines, booked };
}

const post = (url: string, body: unknown, signal?: AbortSignal) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10)); };

describe("model gateway hygiene", () => {
  it("gives up on an upstream that never answers", async () => {
    const { gateway, lines } = await setup(() => { /* never answers */ }, { idleTimeoutMs: 80 });
    const started = Date.now();
    const res = await post(`${gateway}/api/v1/chat/completions`, { model: "llama3.3:70b", messages: [] });
    expect(res.status).toBe(502);
    expect((await res.json() as { error: string }).error).toContain("no answer in");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(lines[0]).toContain("used=none failovers=llama3.3:70b");
  });

  it("cuts a stream that goes silent partway, and leaves a steady one alone", async () => {
    const stalled = await setup((_req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.write("data: {}\n\n"); }, { idleTimeoutMs: 80 });
    const res = await post(`${stalled.gateway}/api/v1/chat/completions`, { model: "llama3.3:70b", stream: true });
    await expect(res.text()).rejects.toThrow();

    const steady = await setup((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      let sent = 0;
      const timer = setInterval(() => { res.write(`data: {"n":${sent}}\n\n`); if (++sent === 6) { clearInterval(timer); res.end(); } }, 30);
    }, { idleTimeoutMs: 120 });
    expect((await (await post(`${steady.gateway}/api/v1/chat/completions`, { model: "llama3.3:70b", stream: true })).text()).split("\n\n").filter(Boolean)).toHaveLength(6);
  });

  it("cancels the upstream request when the caller hangs up", async () => {
    let upstreamClosed = false;
    let reached = false;
    const { gateway, booked } = await setup((req) => { reached = true; req.socket.on("close", () => { upstreamClosed = true; }); });
    const caller = new AbortController();
    const pending = post(`${gateway}/api/v1/responses`, { model: "llama3.3:70b", input: "hi" }, caller.signal).catch((error: Error) => error);
    await until(() => reached);
    caller.abort();
    await pending;
    await until(() => upstreamClosed);
    expect(upstreamClosed).toBe(true);
    expect(booked).toEqual([]);
  });

  it("logs a hostile model string on one bounded line", async () => {
    const asked = `nope\n[model-gateway] responses asked=atomic/auto used=forged\r\n\u001b[31m${"x".repeat(5_000)}`;
    const served = await setup((_req, res) => json(res, 200, {}));
    // A served model is the only way to reach the log line, so serve the hostile name.
    const route = createModelGatewayRoutes({
      fetchImpl: async (input) => String(input).endsWith("/models") ? Response.json({ data: [{ id: asked }] }) : Response.json({}),
      upstream: () => ({ baseUrl: "http://127.0.0.1:9/v1" }), log: (line) => served.lines.push(line),
    });
    const gate = await listen(createServer(async (req, res) => {
      const url = new URL(req.url!, "http://127.0.0.1");
      await route({ req, res, url, path: url.pathname, method: req.method!, auth: assistant, json, readBody });
    }));
    expect((await post(`${gate}/api/v1/responses`, { model: asked })).status).toBe(200);
    expect(served.lines).toHaveLength(1);
    expect(["\r", "\n", "\u001b"].some((char) => served.lines[0].includes(char))).toBe(false);
    expect(served.lines[0].length).toBeLessThan(450);
    expect(served.lines[0]).toContain("asked=nope?[model-gateway]");
  });

  it("refuses a call over the spend cap before the upstream hears of it", async () => {
    const refusal = Object.assign(new Error("this workspace has reached its monthly spend limit of $5.00"), { status: 409, code: "spend_cap" });
    const { gateway, calls, booked } = await setup((_req, res) => json(res, 200, {}), { withinBudget: () => { throw refusal; } });
    const res = await post(`${gateway}/api/v1/messages`, { model: "atomic/auto", messages: [] });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: refusal.message, code: "spend_cap" });
    expect(calls).toEqual([]);
    expect(booked).toEqual([]);
    expect((await fetch(`${gateway}/api/v1/models`)).status).toBe(200);
  });

  it("books each answered call with the tokens the upstream reported", async () => {
    const { gateway, booked } = await setup((_req, res, model) => json(res, 200, { model, usage: { prompt_tokens: 12, completion_tokens: 34 } }));
    await (await post(`${gateway}/api/v1/chat/completions`, { model: "llama3.3:70b", messages: [] })).text();
    await until(() => booked.length === 1);
    expect(booked).toEqual([{
      botId: "assistant:asst_1", botName: "Codex", threadId: "model-gateway", instanceId: "ollama", driverKind: "ollama",
      model: "llama3.3:70b", input: 12, output: 34, costUsd: null, trigger: { kind: "owner" }, source: "atomic/auto",
    }]);
  });

  it("reads usage out of Responses and Messages event streams, and reports none when there is none", () => {
    const feed = (type: string, text: string) => { const meter = usageMeter(type); for (const part of text.match(/[\s\S]{1,7}/g) ?? []) meter.push(new TextEncoder().encode(part)); return meter.total(); };
    expect(feed("text/event-stream", "event: response.completed\ndata: {\"response\":{\"usage\":{\"input_tokens\":5,\"output_tokens\":9}}}\n\n")).toEqual({ input: 5, output: 9 });
    expect(feed("text/event-stream; charset=utf-8", "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":7,\"output_tokens\":1}}}\n\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":20}}\n\n")).toEqual({ input: 7, output: 20 });
    expect(feed("application/json", "{\"output_text\":\"usage\"}")).toBeNull();
    expect(feed("application/json", "not json")).toBeNull();
  });
});
