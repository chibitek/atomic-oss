// /api/dictation/cleanup and /api/hipaa over a real HTTP server: cleanup is
// for the desktop owner only and never uses a subscription in HIPAA mode or
// without the opt-in; the HIPAA switch is the Administrator's and refuses
// when MDM or the environment decides it.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { json, readBody } from "../harness/http.ts";
import { hipaaState } from "../hipaa.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createDictationRoutes } from "./dictation.ts";
import { dispatchRoutes } from "./table.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

const OWNER: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };

async function serve(options: { auth?: RequestAuth; managed?: "on" | "off" | null; env?: NodeJS.ProcessEnv; saved?: boolean; hosted?: boolean;
  onDevice?: (prompt: string) => Promise<string>; subscription?: (prompt: string) => Promise<string> } = {}) {
  let saved = options.saved ?? false;
  const onDevice = vi.fn(options.onDevice ?? (async () => "Hello there."));
  const subscription = vi.fn(options.subscription ?? (async () => "Hello there."));
  const routeCalls: boolean[] = [];
  const routes = [createDictationRoutes({
    hipaa: () => hipaaState({ env: options.env ?? {}, saved: { enabled: saved }, managed: options.managed ?? null }),
    saveHipaa: (enabled) => { saved = enabled; },
    route: (allowSubscriptions) => {
      routeCalls.push(allowSubscriptions);
      return { onDevice: options.onDevice === undefined && options.subscription ? null : { generateText: onDevice }, subscription: allowSubscriptions ? { generateText: subscription } : null };
    },
    fromBot: (req) => req.headers.authorization === "Bearer bot-token",
    hosted: () => options.hosted === true,
  })];
  const auth = options.auth ?? OWNER;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, { req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, { method, headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() as Record<string, any> };
  };
  return { send, onDevice, subscription, routeCalls, saved: () => saved };
}

describe("/api/dictation/cleanup", () => {
  it("corrects on this Mac and reports the source", async () => {
    const { send, subscription } = await serve();
    const got = await send("POST", "/api/dictation/cleanup", { text: "hello there", app: { name: "Mail" } });
    expect(got).toEqual({ status: 200, body: { text: "Hello there.", source: "apple-intelligence", hipaa: false } });
    expect(subscription).not.toHaveBeenCalled();
  });

  it("uses a subscription only with the opt-in, and never in HIPAA mode", async () => {
    const failing = async () => { throw new Error("not-enabled"); };
    const optedIn = await serve({ onDevice: failing });
    expect((await optedIn.send("POST", "/api/dictation/cleanup", { text: "hello there", allowSubscriptions: true })).body).toMatchObject({ source: "subscription" });
    expect((await optedIn.send("POST", "/api/dictation/cleanup", { text: "hello there" })).body).toMatchObject({ text: null, source: "none" });
    expect(optedIn.routeCalls).toEqual([true, false]);

    for (const hipaa of [{ saved: true }, { managed: "on" as const }, { env: { ATOMIC_HIPAA_MODE: "1" } }]) {
      const locked = await serve({ onDevice: failing, ...hipaa });
      const got = await locked.send("POST", "/api/dictation/cleanup", { text: "hello there", allowSubscriptions: true });
      expect(got.body).toMatchObject({ text: null, hipaa: true });
      expect(locked.subscription).not.toHaveBeenCalled();
      expect(locked.routeCalls).toEqual([false]);
    }
  });

  it("is refused to bots, sessions, assistants and a shared server's loopback", async () => {
    const owner = await serve();
    expect((await owner.send("POST", "/api/dictation/cleanup", { text: "hi" }, { authorization: "Bearer bot-token" })).status).toBe(403);
    const session = { kind: "session", session: {} as never, via: "cookie", scopes: ["admin", "client"] } as RequestAuth;
    for (const auth of [session, { kind: "loopback", scopes: ["client"], trust: "service" } as RequestAuth, { kind: "assistant", assistant: {} as never, scopes: ["client"] } as RequestAuth]) {
      const refused = await serve({ auth });
      expect((await refused.send("POST", "/api/dictation/cleanup", { text: "hi" })).status).toBe(403);
      expect(refused.onDevice).not.toHaveBeenCalled();
    }
    expect((await (await serve({ hosted: true })).send("POST", "/api/dictation/cleanup", { text: "hi" })).status).toBe(409);
  });

  it("passes at most the last two typed chunks as context", async () => {
    const { send, onDevice } = await serve({ onDevice: async () => "and then we hire." });
    const got = await send("POST", "/api/dictation/cleanup", { text: "and then we hire", context: ["One.", 7, "We met Monday.", "The budget is final."] });
    expect(got.body).toMatchObject({ text: "and then we hire.", source: "apple-intelligence" });
    const prompt = String(onDevice.mock.calls[0][0]);
    expect(prompt).toContain("We met Monday. The budget is final.");
    expect(prompt).not.toContain("One.");
  });

  it("checks the body", async () => {
    const { send } = await serve();
    expect((await send("POST", "/api/dictation/cleanup", { words: "hi" })).status).toBe(400);
    expect((await send("GET", "/api/dictation/cleanup")).status).toBe(405);
    expect((await send("POST", "/api/dictation/cleanup", { text: "x".repeat(4_001) })).body).toMatchObject({ text: null, reason: "too-long" });
  });
});

describe("/api/hipaa", () => {
  it("is off by default and an Administrator turns it on and off", async () => {
    const { send, saved } = await serve();
    expect((await send("GET", "/api/hipaa")).body).toEqual({ enabled: false, source: null, locked: false });
    expect(await send("PUT", "/api/hipaa", { enabled: true })).toEqual({ status: 200, body: { enabled: true, source: "setting", locked: false } });
    expect(saved()).toBe(true);
    expect((await send("PUT", "/api/hipaa", { enabled: false })).body.enabled).toBe(false);
  });

  it("an admin session may change it; a bot, a client session or a service loopback may not", async () => {
    const admin = await serve({ auth: { kind: "session", session: {} as never, via: "cookie", scopes: ["admin", "client"] } });
    expect((await admin.send("PUT", "/api/hipaa", { enabled: true })).status).toBe(200);
    const member = await serve({ auth: { kind: "session", session: {} as never, via: "cookie", scopes: ["client"] } });
    expect((await member.send("PUT", "/api/hipaa", { enabled: true })).status).toBe(403);
    const service = await serve({ auth: { kind: "loopback", scopes: ["client"], trust: "service" } });
    expect((await service.send("PUT", "/api/hipaa", { enabled: true })).status).toBe(403);
    const owner = await serve();
    expect((await owner.send("PUT", "/api/hipaa", { enabled: true }, { authorization: "Bearer bot-token" })).status).toBe(403);
  });

  it("refuses a change when MDM or the environment decides it", async () => {
    const mdm = await serve({ managed: "off" });
    expect((await mdm.send("GET", "/api/hipaa")).body).toEqual({ enabled: false, source: "mdm", locked: true });
    expect((await mdm.send("PUT", "/api/hipaa", { enabled: true })).status).toBe(409);
    const env = await serve({ env: { ATOMIC_HIPAA_MODE: "1" } });
    const refused = await env.send("PUT", "/api/hipaa", { enabled: false });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("ATOMIC_HIPAA_MODE");
  });

  it("checks the body", async () => {
    const { send } = await serve();
    expect((await send("PUT", "/api/hipaa", { enabled: "yes" })).status).toBe(400);
    expect((await send("PUT", "/api/hipaa", { enabled: true, extra: 1 })).status).toBe(400);
    expect((await send("DELETE", "/api/hipaa")).status).toBe(405);
  });
});


describe("clipboard semantic actions reuse dictation privacy boundaries", () => {
  it("does not send to subscriptions without explicit opt-in and refuses unknown actions", async () => {
    const local = await serve({ onDevice: async () => "Project review tomorrow." });
    expect((await local.send("POST", "/api/dictation/cleanup", { text: "We review the project tomorrow.", action: "summary" })).body).toMatchObject({ text: "Project review tomorrow.", source: "apple-intelligence" });
    expect(local.subscription).not.toHaveBeenCalled();
    expect((await local.send("POST", "/api/dictation/cleanup", { text: "hi", action: "unknown" })).status).toBe(400);
    const blocked = await serve({ onDevice: async () => { throw new Error("offline"); }, saved: true });
    expect((await blocked.send("POST", "/api/dictation/cleanup", { text: "Project review.", action: "summary", allowSubscriptions: true })).body).toMatchObject({ text: null, hipaa: true });
    expect(blocked.subscription).not.toHaveBeenCalled();
  });
});
