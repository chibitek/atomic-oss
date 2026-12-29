import type { IncomingMessage } from "node:http";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  appendAssistantAudit,
  ConnectedAssistants,
  recentAssistantAudit,
  writeAssistantToken,
} from "./connected-assistants.ts";
import { ASSISTANT_ALLOW, resolveRequestAuth } from "./request-auth.ts";
import { SessionRegistry } from "./sessions.ts";

function request(headers: Record<string, string>, method = "GET"): IncomingMessage {
  // SAFETY: the resolver reads only headers and method; a bare object is the whole contract here
  return { headers, method } as unknown as IncomingMessage;
}

let dir: string;
let assistants: ConnectedAssistants;
let sessions: SessionRegistry;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omb-assistants-"));
  assistants = new ConnectedAssistants({ file: join(dir, "connected-assistants.json") });
  sessions = new SessionRegistry({ file: join(dir, "sessions.json") });
});
afterEach(() => {
  sessions.close();
  rmSync(dir, { recursive: true, force: true });
});

function resolve(token: string, method: string, path: string, headers: Record<string, string> = {}, desktop = true) {
  return resolveRequestAuth(request({ host: "127.0.0.1:8799", authorization: `Bearer ${token}`, ...headers }, method), {
    sessions,
    cookieName: "omb_session_8799_test",
    streamPath: "/api/events",
    url: new URL(`http://127.0.0.1:8799${path}`),
    // A packaged desktop: owner loopback would need this header for writes.
    ...(desktop ? { loopbackMutationToken: "desktop-secret" } : {}),
    assistants,
  });
}

describe("connected assistant tokens", () => {
  it("stores only a hash, 0600, and never a token that round-trips", () => {
    const { token, assistant } = assistants.issue({ label: "Claude Code" });
    expect(token).toMatch(/^omb_asst_[\w-]{43}$/);
    const file = join(dir, "connected-assistants.json");
    const raw = readFileSync(file, "utf8");
    expect(raw).not.toContain(token);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(assistant).not.toHaveProperty("tokenHash");
    // survives a restart
    const reloaded = new ConnectedAssistants({ file });
    expect(reloaded.authenticate(token)?.id).toBe(assistant.id);
  });

  it("writes the token file owner-only", () => {
    const { token, assistant } = assistants.issue({ label: "Claude Code" });
    const file = writeAssistantToken(dir, assistant.id, token);
    expect(readFileSync(file, "utf8").trim()).toBe(token);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("reaches the team's chat routes without the desktop owner header", () => {
    const { token } = assistants.issue({ label: "Claude Code" });
    for (const [method, path] of [
      ["GET", "/api/bots"],
      ["GET", "/api/threads/t1/messages"],
      ["GET", "/api/routines"],
      ["GET", "/api/search"],
      ["POST", "/api/bots/b1/tasks"],
      ["POST", "/api/bots/b1/messages"],
      ["POST", "/api/bots/b1/threads/t1/stop"],
      ["POST", "/api/bots/b1/threads/t1/images"],
      ["GET", "/api/threads/t1/images"],
      ["GET", "/api/threads/t1/images/0b1f7c2e-4d5a-4c3b-9a8e-112233445566.png"],
      ["POST", "/api/groups/g1/messages"],
    ] as const) {
      const result = resolve(token, method, path);
      expect(result.auth?.kind, `${method} ${path}`).toBe("assistant");
      expect(result.auth?.scopes).toEqual(["client"]);
    }
  });

  it("is refused everything a person keeps: approvals, settings, secrets, deletes, interrupts", () => {
    const { token } = assistants.issue({ label: "Claude Code" });
    for (const [method, path] of [
      ["POST", "/api/bots/b1/respond"],
      ["POST", "/api/threads/t1/respond"],
      ["POST", "/api/bots/b1/always-allow"],
      ["PATCH", "/api/bots/b1/cards/m1"],
      ["POST", "/api/bots/b1/secret-cards/c1/resume"],
      ["PUT", "/api/config"],
      ["GET", "/api/config"],
      ["GET", "/api/keys"],
      ["PATCH", "/api/bots/b1"],
      ["DELETE", "/api/bots/b1"],
      ["POST", "/api/bots/b1/interrupt"],
      ["POST", "/api/groups/g1/interrupt"],
      ["POST", "/api/bots/b1/requests/0123456789abcdef/interrupt"],
      ["POST", "/api/local-computer/interrupt"],
      ["GET", "/api/bots/b1/threads/t1/stop"],
      ["POST", "/api/groups/g1/threads/t1/stop"],
      ["POST", "/api/bots/b1/threads/t1/stop/extra"],
      ["POST", "/api/attachments"],
      ["GET", "/api/attachments/0b1f7c2e-4d5a-4c3b-9a8e-112233445566.png"],
      ["POST", "/api/files"],
      ["POST", "/api/threads/t1/images"],
      ["DELETE", "/api/threads/t1/images/x.png"],
      ["POST", "/api/groups/g1/threads/t1/images"],
      ["POST", "/api/routines"],
      ["DELETE", "/api/routines/r1"],
      ["POST", "/api/auth/pairing"],
      ["GET", "/api/auth/sessions"],
      ["GET", "/api/assistants"],
      ["POST", "/api/assistants"],
      ["GET", "/api/events"],
      ["POST", "/api/internal/ask-bot"],
      ["GET", "/api/instances"],
    ] as const) {
      const result = resolve(token, method, path);
      expect(result.auth, `${method} ${path}`).toBeNull();
      expect(result.status, `${method} ${path}`).toBe(403);
    }
  });

  it("creates bots and rooms only with its own switch on", () => {
    const { token, assistant } = assistants.issue({ label: "Claude Code" });
    expect(resolve(token, "POST", "/api/bots").status).toBe(403);
    expect(resolve(token, "POST", "/api/groups").status).toBe(403);
    assistants.setAllowCreate(assistant.id, true);
    expect(resolve(token, "POST", "/api/bots").auth?.kind).toBe("assistant");
    expect(resolve(token, "POST", "/api/groups").auth?.kind).toBe("assistant");
    // the switch never opens anything else
    expect(resolve(token, "POST", "/api/bots/b1/respond").status).toBe(403);
  });

  it("is loopback only: no proxy, no foreign Host, no Origin at all", () => {
    const { token } = assistants.issue({ label: "Claude Code" });
    expect(resolve(token, "GET", "/api/bots", { "x-forwarded-for": "203.0.113.9" }).status).toBe(403);
    expect(resolve(token, "GET", "/api/bots", { forwarded: "for=203.0.113.9" }).status).toBe(403);
    expect(resolve(token, "GET", "/api/bots", { host: "bots.example.com" }).status).toBe(403);
    expect(resolve(token, "GET", "/api/bots", { host: "attacker.test" }).status).toBe(403); // DNS rebinding
    // even a loopback web page cannot ride a token it learned
    expect(resolve(token, "GET", "/api/bots", { origin: "http://127.0.0.1:8799" }).status).toBe(403);
    expect(resolve(token, "GET", "/api/bots", { origin: "https://evil.example" }).status).toBe(403);
  });

  it("stops working the moment it is revoked, and never falls back to owner trust", () => {
    const { token, assistant } = assistants.issue({ label: "Claude Code" });
    expect(resolve(token, "GET", "/api/bots").auth?.kind).toBe("assistant");
    assistants.revoke(assistant.id);
    for (const desktop of [true, false]) {
      const result = resolve(token, "GET", "/api/bots", {}, desktop);
      expect(result.auth).toBeNull();
      expect(result.status).toBe(401);
    }
    expect(resolve("omb_asst_not-a-real-token", "GET", "/api/bots").status).toBe(401);
    // a revoked record cannot be switched back on
    expect(assistants.setAllowCreate(assistant.id, true)).toBeUndefined();
  });

  it("is refused outright when the server has no assistant store", () => {
    const { token } = assistants.issue({ label: "Claude Code" });
    const result = resolveRequestAuth(request({ host: "127.0.0.1", authorization: `Bearer ${token}` }), {
      sessions, cookieName: "c", streamPath: "/api/events", url: new URL("http://127.0.0.1/api/bots"),
    });
    expect(result.status).toBe(401);
  });

  it("allowlist names no answer, delete, settings or interrupt route, and only the one thread stop", () => {
    const stops = ASSISTANT_ALLOW.filter((rule) => /stop/.test(String(rule.path)));
    expect(stops).toEqual([{ methods: ["POST"], path: /^\/api\/bots\/[\w-]+\/threads\/[\w-]+\/stop$/ }]);
    for (const rule of ASSISTANT_ALLOW) {
      expect(rule.methods).not.toContain("DELETE");
      expect(String(rule.path)).not.toMatch(/respond|always-allow|cards|interrupt|config|keys|assistants|internal|attachments|files/);
      if (String(rule.path).includes("auth")) expect(rule).toMatchObject({ methods: ["GET"], path: /^\/api\/auth\/session$/ });
    }
  });
});

describe("assistant audit", () => {
  it("appends 0600 rows and reads them back newest first", async () => {
    await appendAssistantAudit(dir, { assistantId: "a1", method: "GET", path: "/api/bots", status: 200, allowed: true }, new Date("2026-09-01T00:00:00Z"));
    await appendAssistantAudit(dir, { assistantId: "a1", method: "POST", path: "/api/bots/b1/respond", status: 403, allowed: false }, new Date("2026-09-02T00:00:00Z"));
    const rows = recentAssistantAudit(dir, 10);
    expect(rows.map((row) => row.path)).toEqual(["/api/bots/b1/respond", "/api/bots"]);
    expect(rows[0]).toMatchObject({ allowed: false, status: 403 });
    if (process.platform !== "win32") expect(statSync(join(dir, "assistant-audit", "2026-09.ndjson")).mode & 0o777).toBe(0o600);
  });
});
