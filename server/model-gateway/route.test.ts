// The gateway through a real HTTP socket, with a fake upstream standing in
// for Ollama (docs/specs/atomic-model-source, Testing strategy).
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS } from "../routes/table.ts";
import { GatewayRests } from "./failover.ts";
import { createModelGatewayRoutes, fromLoopback } from "./route.ts";

const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve)))); });

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const assistant = { kind: "assistant", assistant: { id: "asst_1", label: "Codex" }, scopes: [] } as unknown as RequestAuth;

async function setup(options: { failing?: string[]; auth?: RequestAuth } = {}) {
  const seen: Array<{ path: string; model: string; authorization?: string; stream: boolean }> = [];
  const upstream = await listen(createServer(async (req, res) => {
    if (req.url === "/v1/models") return json(res, 200, { data: [{ id: "llama3.3:70b" }, { id: "glm-5.3:cloud" }, { id: "deepseek-v4-pro:cloud" }] });
    const body = await readBody(req);
    seen.push({ path: req.url!, model: body.model, authorization: req.headers.authorization, stream: body.stream === true });
    if (options.failing?.includes(body.model)) return json(res, 429, { error: "rate limit" });
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: {\"delta\":\"hel\"}\n\n");
      return res.end("data: {\"delta\":\"lo\"}\n\ndata: [DONE]\n\n");
    }
    return json(res, 200, { model: body.model, output_text: "hello" });
  }));
  const lines: string[] = [];
  const route = createModelGatewayRoutes({ upstream: () => ({ baseUrl: `${upstream}/v1`, apiKey: "ollama" }), rests: new GatewayRests(), log: (line) => lines.push(line) });
  const gateway = await listen(createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    const out = await route({ req, res, url, path: url.pathname, method: req.method!, auth: options.auth ?? assistant, json, readBody });
    if (out === PASS) json(res, 418, { passed: true });
  }));
  return { gateway, seen, lines };
}

const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer omb_asst_secret" }, body: JSON.stringify(body) });

describe("Atomic as a model source (atomic/auto)", () => {
  it("lists atomic/auto first, then what Ollama serves", async () => {
    const { gateway } = await setup();
    const body = await (await fetch(`${gateway}/api/v1/models`)).json() as { data: Array<{ id: string; display_name?: string }> };
    expect(body.data.map((row: { id: string }) => row.id)).toEqual(["atomic/auto", "llama3.3:70b", "glm-5.3:cloud", "deepseek-v4-pro:cloud"]);
    expect(body.data[0].display_name).toBe("Atomic Engine (Auto)");
  });

  it("answers Codex's Responses call on the first subscription model, never forwarding the caller's token", async () => {
    const { gateway, seen, lines } = await setup();
    const res = await post(`${gateway}/api/v1/responses`, { model: "atomic/auto", input: "say hi" });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-atomic-model")).toBe("glm-5.3:cloud");
    expect(await res.json()).toEqual({ model: "glm-5.3:cloud", output_text: "hello" });
    expect(seen).toEqual([{ path: "/v1/responses", model: "glm-5.3:cloud", authorization: "Bearer ollama", stream: false }]);
    expect(lines.join("\n")).not.toContain("say hi");
  });

  it("fails over mid-list before the first byte and streams Claude Code's Messages call through", async () => {
    const { gateway, seen } = await setup({ failing: ["glm-5.3:cloud"] });
    const res = await post(`${gateway}/api/v1/messages`, { model: "atomic/auto", stream: true, messages: [{ role: "user", content: "hi" }] });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(res.headers.get("x-atomic-model")).toBe("deepseek-v4-pro:cloud");
    expect(await res.text()).toBe("data: {\"delta\":\"hel\"}\n\ndata: {\"delta\":\"lo\"}\n\ndata: [DONE]\n\n");
    expect(seen.map((row) => row.model)).toEqual(["glm-5.3:cloud", "deepseek-v4-pro:cloud"]);
  });

  it("passes Chat Completions for one named model, and refuses one it does not serve", async () => {
    const { gateway } = await setup();
    expect((await post(`${gateway}/api/v1/chat/completions`, { model: "llama3.3:70b", messages: [] })).headers.get("x-atomic-model")).toBe("llama3.3:70b");
    expect((await post(`${gateway}/api/v1/chat/completions`, { model: "claude-opus-5", messages: [] })).status).toBe(404);
  });

  it("refuses a request without a connected assistant's token", async () => {
    const { gateway } = await setup({ auth: { kind: "loopback", scopes: [] } as unknown as RequestAuth });
    expect((await fetch(`${gateway}/api/v1/models`)).status).toBe(401);
  });

  it("leaves every other path to the next route", async () => {
    const { gateway } = await setup();
    expect((await fetch(`${gateway}/api/bots`)).status).toBe(418);
    expect((await fetch(`${gateway}/api/v1/responses`)).status).toBe(418);
  });

  it("answers only on this computer", () => {
    expect(fromLoopback("127.0.0.1", "127.0.0.1:8799")).toBe(true);
    expect(fromLoopback("::1", "[::1]:8799")).toBe(true);
    expect(fromLoopback("192.168.1.20", "127.0.0.1:8799")).toBe(false);
    expect(fromLoopback("127.0.0.1", "atomic.example.com")).toBe(false);
  });
});
