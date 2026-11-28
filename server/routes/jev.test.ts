// /api/jev/answer-checks over a real HTTP server: off by default; changed
// only from the desktop app or a paired session, never from a bot's token,
// a connected assistant or a shared server's service loopback; refused on a
// hosted workspace; values checked; the key is never returned.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createJevRoutes } from "./jev.ts";
import { dispatchRoutes } from "./table.ts";

const KEY = "ts-route-test-key-0123456789";
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

async function serve(options: { auth?: RequestAuth; hosted?: boolean; hipaa?: boolean; key?: boolean } = {}) {
  let stored: unknown;
  const saved: unknown[] = [];
  const routes = [createJevRoutes({
    settings: () => stored,
    save: (value) => { stored = value; saved.push(value); },
    route: () => (options.key === false ? undefined : { via: "typesafe", key: KEY }),
    hosted: () => options.hosted === true,
    hipaa: () => options.hipaa === true,
    fromBot: (req) => req.headers.authorization === "Bearer bot-token",
  })];
  const auth: RequestAuth = options.auth ?? { kind: "loopback", scopes: ["admin", "client"] };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, { req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async (method: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}/api/jev/answer-checks`, { method,
      headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text) };
  };
  return { send, saved };
}

describe("/api/jev/answer-checks", () => {
  it("is off by default and says only whether a key is set", async () => {
    const { send } = await serve();
    const got = await send("GET");
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ enabled: false, threshold: 0.35, keySet: true, via: "typesafe", available: true, refusal: null });
    expect(got.text).not.toContain(KEY);
    expect((await (await serve({ key: false })).send("GET")).body).toMatchObject({ keySet: false, refusal: "no_key" });
  });

  it("turns checks on and sets the threshold from the desktop app", async () => {
    const { send, saved } = await serve();
    const on = await send("PUT", { enabled: true, threshold: 0.4 });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ enabled: true, threshold: 0.4 });
    expect(on.text).not.toContain(KEY);
    expect(saved).toEqual([{ enabled: true, threshold: 0.4 }]);
    expect((await send("PUT", { enabled: false })).body).toMatchObject({ enabled: false, threshold: 0.4 });
  });

  it("accepts a paired client's session", async () => {
    const auth = { kind: "session", via: "bearer", scopes: ["admin", "client"], session: { id: "s1" } } as unknown as RequestAuth;
    expect((await (await serve({ auth })).send("PUT", { enabled: true })).status).toBe(200);
  });

  it("refuses a bot's capability token, a connected assistant and a shared server's loopback", async () => {
    const { send, saved } = await serve();
    expect((await send("PUT", { enabled: true }, { authorization: "Bearer bot-token" })).status).toBe(403);
    const assistant = { kind: "assistant", scopes: ["client"], assistant: { id: "a1" } } as unknown as RequestAuth;
    expect((await (await serve({ auth: assistant })).send("PUT", { enabled: true })).status).toBe(403);
    expect((await (await serve({ auth: { kind: "loopback", scopes: ["client"], trust: "service" } })).send("PUT", { enabled: true })).status).toBe(403);
    expect(saved).toEqual([]);
  });

  it("refuses a hosted workspace and shows why", async () => {
    const hosted = await serve({ hosted: true });
    expect((await hosted.send("PUT", { enabled: true })).status).toBe(409);
    expect((await hosted.send("GET")).body).toMatchObject({ available: false, refusal: "hosted" });
    expect((await (await serve({ hipaa: true })).send("GET")).body).toMatchObject({ available: false, refusal: "hipaa" });
  });

  it("checks the body", async () => {
    const { send, saved } = await serve();
    for (const body of [{}, [], { enabled: "yes" }, { threshold: 0 }, { threshold: 0.99 }, { threshold: "0.3" }, { enabled: true, key: KEY }]) {
      expect((await send("PUT", body)).status).toBe(400);
    }
    expect(saved).toEqual([]);
    expect((await send("DELETE")).status).toBe(405);
  });
});
