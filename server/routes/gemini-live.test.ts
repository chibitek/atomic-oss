import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AtomicLiveSessions } from "../atomic-live/session.ts";
import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createGeminiLiveRoutes, type BotDelegationResult } from "./gemini-live.ts";
import { dispatchRoutes } from "./table.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

async function serve(options: {
  auth?: RequestAuth;
  apiKey?: string | null;
  runBotTurn?: (input: { botId: string; request: string; threadId?: string }) => Promise<BotDelegationResult>;
} = {}) {
  const interrupted: string[] = [];
  const createdSessions: Array<{ botName: string; model?: string; apiKey: string }> = [];
  const sessions = new AtomicLiveSessions({
    platform: "darwin",
    control: {
      acquireLease: () => ({ owned: true }),
      releaseLease: () => ({}),
    },
    run: async () => {},
  });
  sessions.start("bot-a");

  const routes = [
    createGeminiLiveRoutes({
      hasBot: (id) => id === "bot-a",
      botName: (id) => (id === "bot-a" ? "Chibi" : "Bot"),
      fromBot: (req) => req.headers.authorization === "Bearer bot-token",
      atomicLiveSessions: sessions,
      interruptBot: (botId) => {
        interrupted.push(botId);
      },
      resolveApiKey: () => (options.apiKey === undefined ? "AIza-SERVER-ONLY-KEY" : options.apiKey),
      createSession: async (opts) => {
        createdSessions.push({ botName: opts.botName, model: opts.model, apiKey: opts.apiKey });
        const model = opts.model === "gemini-live-1" ? "gemini-live-1" : "gemini-live-duplex-1";
        return {
          interactionId: "int_test_1",
          authToken: "auth_tokens/shortlived123",
          expiresAt: "2026-12-19T18:30:00Z",
          model,
          webrtcUrl: "https://generativelanguage.googleapis.com/v1beta/interactions/int_test_1:webrtc",
          dataChannelLabel: "events",
          audioOnly: true,
          store: false,
          groundingEnabled: false,
        };
      },
      revokeToken: vi.fn(async () => true),
      runBotTurn: options.runBotTurn ?? (async ({ request }) => ({ reply: `Done: ${request}` })),
    }),
  ];

  const auth: RequestAuth = options.auth ?? { kind: "loopback", scopes: ["admin", "client"] };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, {
      req,
      res,
      url,
      path: url.pathname,
      method: req.method ?? "GET",
      auth,
      json,
      readBody,
    });
    if (!handled) json(res, 404, { from: "inline" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const send = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  return { send, interrupted, createdSessions, sessions };
}

describe("/api/gemini-live", () => {
  it("blocks bot capability tokens and non-desktop callers", async () => {
    const { send } = await serve();
    expect((await send("/api/gemini-live/status", undefined, { authorization: "Bearer bot-token" })).status).toBe(403);

    const other = await serve({ auth: { kind: "token", scopes: ["client"] } as unknown as RequestAuth });
    expect((await other.send("/api/gemini-live/status")).status).toBe(403);
  });

  it("reports status and mints ephemeral sessions without ever leaking the server API key", async () => {
    const { send, createdSessions } = await serve({ apiKey: "AIza-SERVER-ONLY-KEY" });
    const status = await send("/api/gemini-live/status");
    expect(status.status).toBe(200);
    expect(status.body).toEqual({
      configured: true,
      defaultModel: "gemini-live-duplex-1",
      models: ["gemini-live-duplex-1", "gemini-live-1"],
    });
    expect(JSON.stringify(status.body)).not.toContain("AIza-SERVER-ONLY-KEY");

    const s1 = await send("/api/gemini-live/session", { botId: "bot-a" });
    expect(s1.status).toBe(200);
    expect(s1.body).toMatchObject({
      interactionId: "int_test_1",
      authToken: "auth_tokens/shortlived123",
      model: "gemini-live-duplex-1",
      store: false,
      groundingEnabled: false,
      audioOnly: true,
    });
    expect(JSON.stringify(s1.body)).not.toContain("AIza-SERVER-ONLY-KEY");

    const s2 = await send("/api/gemini-live/session", { botId: "bot-a", model: "gemini-live-1" });
    expect(s2.status).toBe(200);
    expect(s2.body.model).toBe("gemini-live-1");
    expect(createdSessions.map((c) => c.model)).toEqual(["gemini-live-duplex-1", "gemini-live-1"]);
  });

  it("returns 503 when GEMINI_API_KEY is missing", async () => {
    const { send } = await serve({ apiKey: null });
    expect((await send("/api/gemini-live/status")).body).toMatchObject({ configured: false });
    const res = await send("/api/gemini-live/session", { botId: "bot-a" });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("gemini_api_key_missing");
  });

  it("completes fast delegate_to_bot turns inline and handles slow turns asynchronously", async () => {
    const fast = await serve();
    const res = await fast.send("/api/gemini-live/delegate", { botId: "bot-a", request: "check status" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "completed", reply: "Done: check status" });

    let finishSlow!: (val: BotDelegationResult) => void;
    const slow = await serve({
      runBotTurn: () => new Promise<BotDelegationResult>((resolve) => {
        finishSlow = resolve;
      }),
    });
    const pending = await slow.send("/api/gemini-live/delegate", {
      botId: "bot-a",
      request: "run long audit",
      waitMs: 15,
    });
    expect(pending.status).toBe(202);
    expect(pending.body.status).toBe("in_progress");
    const delegationId = String(pending.body.delegationId);

    finishSlow({ reply: "Audit finished cleanly." });
    await new Promise((r) => setTimeout(r, 10));

    const polled = await slow.send(`/api/gemini-live/delegations/${delegationId}`);
    expect(polled.status).toBe(200);
    expect(polled.body).toMatchObject({ status: "completed", reply: "Audit finished cleanly." });
  });

  it("wires control_voice_session (pause, wait, resume, stop) to Atomic Live and interrupts the bot", async () => {
    const { send, interrupted, sessions } = await serve();

    const waited = await send("/api/gemini-live/control", { action: "wait", botId: "bot-a" });
    expect(waited.status).toBe(200);
    expect(sessions.snapshot()).toMatchObject({ state: "paused", pausedBy: "voice" });
    expect(interrupted).toEqual(["bot-a"]);

    const resumed = await send("/api/gemini-live/control", { action: "resume", botId: "bot-a" });
    expect(resumed.status).toBe(200);
    expect(sessions.snapshot()).toMatchObject({ state: "active" });

    const stopped = await send("/api/gemini-live/control", { action: "stop", botId: "bot-a" });
    expect(stopped.status).toBe(200);
    expect(sessions.snapshot()).toMatchObject({ state: "off" });
    expect(interrupted).toEqual(["bot-a", "bot-a"]);
  });
});
