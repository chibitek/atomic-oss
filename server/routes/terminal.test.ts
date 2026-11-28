// The terminal routes are for the person at the desktop: a bot's assistant
// token and a service loopback are refused, the place must be named, the
// server's spec() decides the shell, and a session is only reachable by the
// auth owner that opened it.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { TerminalRegistry } from "../terminal.ts";
import { dispatchRoutes } from "./table.ts";
import { createTerminalRoutes, type TerminalRouteDeps } from "./terminal.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

const OWNER: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };

async function serve(auth: RequestAuth, spec?: TerminalRouteDeps["spec"], registry = new TerminalRegistry()) {
  const resolve = vi.fn(spec ?? (async () => ({ command: "sh", args: ["-c", "echo ready; cat"], cols: 80, rows: 24, label: "fake" })));
  const routes = [createTerminalRoutes({ registry, spec: resolve })];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, { req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, { method, headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() as Record<string, any> };
  };
  return { send, base, resolve, registry };
}

describe("terminal routes", () => {
  it("refuses bots, assistants and service loopbacks", async () => {
    for (const auth of [
      { kind: "assistant", assistant: { id: "a" }, scopes: ["admin"] } as unknown as RequestAuth,
      { kind: "loopback", trust: "service", scopes: ["admin"] } as RequestAuth,
      { kind: "loopback", scopes: ["client"] } as RequestAuth,
    ]) {
      const { send, resolve } = await serve(auth);
      expect((await send("POST", "/api/bots/b1/terminal", { place: "vm" })).status).toBe(403);
      expect(resolve).not.toHaveBeenCalled();
    }
  });

  it("needs a place and passes the server's refusal through", async () => {
    const { send } = await serve(OWNER, async (_bot, place) => {
      throw Object.assign(new Error(`${place} is off`), { status: 403 });
    });
    expect((await send("POST", "/api/bots/b1/terminal", {})).status).toBe(400);
    expect(await send("POST", "/api/bots/b1/terminal", { place: "local" })).toEqual({ status: 403, body: { error: "local is off" } });
  });

  it.skipIf(process.platform === "win32")("opens, streams, takes input and closes for the owner only", async () => {
    const registry = new TerminalRegistry();
    const { send, base, resolve } = await serve(OWNER, undefined, registry);
    const opened = await send("POST", "/api/bots/b1/terminal", { place: "vm", threadId: "t1", cols: 50, rows: 20 });
    expect(opened.status).toBe(200);
    expect(resolve).toHaveBeenCalledWith("b1", "vm", "t1", { cols: 50, rows: 20 });
    const stream = await fetch(`${base}/api/terminal/${opened.body.id}/stream`);
    expect(stream.headers.get("content-type")).toBe("application/x-ndjson");
    expect((await send("POST", `/api/terminal/${opened.body.id}/input`, { data: "hello\n" })).status).toBe(200);
    expect((await send("DELETE", `/api/terminal/${opened.body.id}`)).status).toBe(200);
    const lines = (await stream.text()).trim().split("\n").map((line) => JSON.parse(line));
    expect(lines.map((event) => event.type)).toContain("exit");
    expect(lines.filter((event) => event.type === "output").map((event) => event.data).join("")).toContain("hello");
    expect(registry.size).toBe(0);

    // Another owner cannot see it even while open.
    const other = await serve({ kind: "session", session: { id: "s9" }, via: "cookie", scopes: ["admin"] } as unknown as RequestAuth, undefined, registry);
    const mine = await send("POST", "/api/bots/b1/terminal", { place: "vm" });
    expect((await other.send("DELETE", `/api/terminal/${mine.body.id}`)).status).toBe(404);
    registry.closeAll();
  });

  it.skipIf(process.platform === "win32")("gives each paired phone its own shells", async () => {
    const registry = new TerminalRegistry();
    const phone = await serve({ kind: "loopback", scopes: ["admin", "client"], device: "phone-1" }, undefined, registry);
    const otherPhone = await serve({ kind: "loopback", scopes: ["admin", "client"], device: "phone-2" }, undefined, registry);
    const desktop = await serve(OWNER, undefined, registry);
    const opened = await phone.send("POST", "/api/bots/b1/terminal", { place: "vm" });
    expect(opened.status).toBe(200);
    expect(registry.get(opened.body.id)?.owner).toBe("companion:phone-1");
    expect((await otherPhone.send("POST", `/api/terminal/${opened.body.id}/input`, { data: "x" })).status).toBe(404);
    expect((await desktop.send("DELETE", `/api/terminal/${opened.body.id}`)).status).toBe(404);
    expect((await phone.send("DELETE", `/api/terminal/${opened.body.id}`)).status).toBe(200);
    registry.closeAll();
  });
});
