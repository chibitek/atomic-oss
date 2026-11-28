import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BotWorkModes, createBotWorkModeRoutes, type WorkMode } from "./bot-work-modes.ts";
import { json, readBody } from "./harness/http.ts";
import type { RequestAuth } from "./request-auth.ts";

it("serves a single-use paired confirmation, isolates bots, and stops on downgrade", async () => {
  const dir = mkdtempSync(join(tmpdir(), "atomic-mode-route-"));
  let drivers = ["codex"];
  let mode: WorkMode = "ask", revision = "initial", busy = false, stopped = 0, live = true;
  let auth: RequestAuth = { kind: "session", via: "bearer", scopes: ["admin"], session: {
    id: "phone", tokenHash: "fixture-hash", label: "Sample phone", scopes: ["admin"], createdAt: 0, lastSeenAt: 0, expiresAt: Date.now() + 600000,
  } };
  const route = createBotWorkModeRoutes({
    modes: new BotWorkModes(join(dir, "modes.json")), desktopManaged: true, live: () => live,
    bot: id => id === "one" ? { busy, revision, drivers, current: mode } : undefined,
    apply: (_id, next) => { mode = next; }, stop: async () => { stopped++; }, changed: () => {},
    affected: allowed => mode === "plan" || allowed.includes(mode) ? [] : ["one"],
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://localhost");
    void route({ req, res, url, path: url.pathname, method: req.method!, auth, json, readBody });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address(); if (!address || typeof address === "string") throw new Error("no port");
  const call = async (body?: object, path = "/api/bots/one/work-mode", method = body ? "POST" : "GET") => {
    const options: RequestInit = { method, headers: { "content-type": "application/json" } };
    if (body) options.body = JSON.stringify(body);
    const res = await fetch(`http://127.0.0.1:${address.port}${path}`, options);
    return { status: res.status, data: await res.json() as { current?: string; confirmation?: { nonce: string } } };
  };
  try {
    expect((await call()).data.current).toBe("ask");
    const request = await call({ mode: "full" });
    const nonce = request.data.confirmation!.nonce;
    expect(mode).toBe("ask");
    revision = "changed";
    expect((await call({ mode: "full", nonce })).status).toBe(409);
    const next = (await call({ mode: "full" })).data.confirmation!.nonce;
    expect((await call({ mode: "full", nonce: next })).data.current).toBe("full");
    expect((await call({ mode: "full", nonce: next })).status).toBe(409);
    busy = true;
    expect((await call({ mode: "plan" })).status).toBe(409);
    expect((await call({ mode: "ask" })).data.current).toBe("ask"); expect(stopped).toBe(1);
    busy = false;
    drivers = ["claudeAgent"];
    expect((await call({ mode: "plan" })).data.current).toBe("plan");
    const approve = (await call({ mode: "ask" })).data.confirmation!.nonce;
    expect(mode).toBe("plan");
    expect((await call({ mode: "ask", nonce: "wrong" })).status).toBe(409);
    expect((await call({ mode: "ask", nonce: approve })).data.current).toBe("ask");
    expect((await call({ mode: "plan" })).data.current).toBe("plan");
    expect((await call({ allowed: ["ask"] }, "/api/work-modes", "PUT")).status).toBe(200);
    expect(mode).toBe("plan"); expect(stopped).toBe(2);
    expect((await call({ mode: "plan" })).status).toBe(409);
    expect((await call({ mode: "edits" })).status).toBe(409);
    live = false; expect((await call()).status).toBe(403); live = true;
    auth = { kind: "loopback", scopes: ["admin", "client"] };
    expect((await call({ mode: "full" })).status).toBe(403);
    expect((await call()).status).toBe(403);
    // an iPad paired through the desktop companion: the same picker works end to end
    auth = { kind: "loopback", scopes: ["admin", "client"], device: "ipad-1" };
    live = false;
    expect((await call()).data.current).toBe("plan");
    expect((await call({ allowed: ["ask", "full"] }, "/api/work-modes", "PUT")).status).toBe(200);
    const approvePlan = (await call({ mode: "ask" })).data.confirmation!.nonce;
    expect((await call({ mode: "ask", nonce: approvePlan })).data.current).toBe("ask");
    const elevate = (await call({ mode: "full" })).data.confirmation!.nonce;
    expect((await call({ mode: "full", nonce: elevate })).data.current).toBe("full");
    expect(mode).toBe("full");
  } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); rmSync(dir, { recursive: true, force: true }); }
});
