import type { IncomingMessage } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DESKTOP_READ_REFUSAL, DESKTOP_WRITE_REFUSAL, desktopLoopbackRefusal } from "./desktop-loopback-gate.ts";
import { resolveRequestAuth } from "./request-auth.ts";
import { ConnectedAssistants } from "./connected-assistants.ts";
import { SessionRegistry } from "./sessions.ts";

const DESKTOP = "desktop-token-0123456789";
const RELAY = "relay-token-0123456789";
const LOCAL = { host: "127.0.0.1:8799" };
const OWNER = { ...LOCAL, "x-chibi-desktop-owner": DESKTOP };

/** Everything a bot's shell could want to read from the workspace. */
const SENSITIVE_READS = [
  "/api/threads/t-1/messages",
  "/api/threads/t-1/messages/m-1/image",
  "/api/threads/t-1/export",
  "/api/search",
  "/api/bots",
  "/api/bots/b-1",
  "/api/personal-bot",
  "/api/config",
  "/api/mcp/servers",
  "/api/instances",
  "/api/events",
  "/api/attachments/a.png",
  "/api/routines",
  "/api/usage",
  "/api/setup/log",
  "/api/some-route-added-later",
];

function request(headers: Record<string, string>, method = "GET"): IncomingMessage {
  // SAFETY: the resolver reads only headers and method; a bare object is the whole contract here
  return { headers, method } as unknown as IncomingMessage;
}

describe("the packaged desktop's loopback gate", () => {
  let dir: string;
  let sessions: SessionRegistry;
  let assistants: ConnectedAssistants;
  const cookieName = "omb_session_8799_env";
  const resolve = (method: string, path: string, headers: Record<string, string>, extra: { desktop?: string | null; trust?: "owner" | "service" } = {}) =>
    resolveRequestAuth(request(headers, method), {
      sessions, cookieName, streamPath: "/api/events", url: new URL(path, "http://x"),
      ...(extra.desktop === null ? {} : { loopbackMutationToken: extra.desktop ?? DESKTOP, companionMutationToken: RELAY }),
      ...(extra.trust ? { loopbackTrust: extra.trust } : {}),
      assistants,
    });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omb-desktop-gate-"));
    sessions = new SessionRegistry({ file: join(dir, "sessions.json") });
    assistants = new ConnectedAssistants({ file: join(dir, "connected-assistants.json") });
  });
  afterEach(() => {
    sessions.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("refuses a local process with no credential every sensitive read", () => {
    for (const path of SENSITIVE_READS) {
      for (const method of ["GET", "HEAD"]) {
        const refused = resolve(method, path, LOCAL);
        expect(refused.auth, `${method} ${path}`).toBeNull();
        expect(refused.status, path).toBe(403);
        expect(refused.error, path).toBe(DESKTOP_READ_REFUSAL);
      }
    }
  });

  it("refuses the same reads with a wrong, empty or not yet delivered desktop capability", () => {
    for (const supplied of ["", "wrong", `${DESKTOP}x`, DESKTOP.slice(1)]) {
      expect(resolve("GET", "/api/threads/t-1/messages", { ...LOCAL, "x-chibi-desktop-owner": supplied }).auth, supplied).toBeNull();
    }
    // Before Electron hands the capability over, the server holds "".
    expect(resolve("GET", "/api/search", LOCAL, { desktop: "" }).auth).toBeNull();
    expect(resolve("GET", "/api/search", { ...LOCAL, "x-chibi-desktop-owner": "" }, { desktop: "" }).auth).toBeNull();
  });

  it("lets the desktop app read and change with its capability", () => {
    for (const path of SENSITIVE_READS) {
      expect(resolve("GET", path, OWNER).auth, path).toMatchObject({ kind: "loopback", scopes: ["admin", "client"] });
    }
    expect(resolve("POST", "/api/bots", OWNER).auth?.kind).toBe("loopback");
    expect(resolve("POST", "/api/bots", LOCAL).error).toBe(DESKTOP_WRITE_REFUSAL);
  });

  it("still honours a paired session, a stream ticket and a connected assistant without the capability", () => {
    const issued = sessions.issue({ label: "Phone", scopes: ["admin", "client"] });
    const bearer = { ...LOCAL, authorization: `Bearer ${issued.token}` };
    expect(resolve("GET", "/api/threads/t-1/messages", bearer).auth).toMatchObject({ kind: "session", via: "bearer" });
    expect(resolve("GET", "/api/config", bearer).auth?.kind).toBe("session");
    const cookie = { ...LOCAL, cookie: `${cookieName}=${issued.token}`, origin: "http://127.0.0.1:8799" };
    expect(resolve("GET", "/api/search", cookie).auth).toMatchObject({ kind: "session", via: "cookie" });
    const { ticket } = sessions.issueStreamTicket(issued.session.id);
    expect(resolve("GET", `/api/events?ticket=${ticket}`, LOCAL).auth).toMatchObject({ kind: "session", via: "ticket" });
    const assistant = { ...LOCAL, authorization: `Bearer ${assistants.issue({ label: "Editor" }).token}` };
    expect(resolve("GET", "/api/threads/t-1/messages", assistant).auth?.kind).toBe("assistant");
    // A revoked session does not fall back to an anonymous local read.
    sessions.revoke(issued.session.id);
    expect(resolve("GET", "/api/threads/t-1/messages", bearer).status).toBe(401);
  });

  it("keeps the anonymous-by-design reads and self-authorized routes open", () => {
    for (const path of ["/api/health", "/api/brand", "/api/auth/sessions", "/api/auth/pairing"]) {
      expect(resolve("GET", path, LOCAL).auth?.kind, path).toBe("loopback");
    }
    // Per-turn capabilities and pairing codes are checked by their handlers.
    for (const [method, path] of [
      ["GET", "/api/internal/accounts/tools"], ["POST", "/api/internal/browser/mcp"],
      ["POST", "/api/testing/internal-capability"], ["POST", "/api/auth/pair"], ["POST", "/api/pair"],
      ["OPTIONS", "/api/bots"],
    ]) expect(resolve(method, path, LOCAL).auth?.kind, path).toBe("loopback");
    // Opening a pairing invitation is a change like any other.
    expect(resolve("POST", "/api/auth/pairing", LOCAL).error).toBe(DESKTOP_WRITE_REFUSAL);
  });

  it("lets the phone relay read for a paired phone, and its own workspace name, with its capability", () => {
    const relay = { ...LOCAL, "x-openmausbot-companion": "1", "x-openmausbot-companion-auth": RELAY };
    expect(resolve("GET", "/api/threads/t-1/messages", { ...relay, "x-openmausbot-companion-device": "phone-1" }).auth)
      .toMatchObject({ kind: "loopback", device: "phone-1" });
    expect(resolve("GET", "/api/config", relay).auth?.kind).toBe("loopback");
    // Its own capability opens that one read only, and only when it is right.
    expect(resolve("GET", "/api/threads/t-1/messages", relay).auth).toBeNull();
    expect(resolve("PUT", "/api/config", relay).auth).toBeNull();
    expect(resolve("GET", "/api/config", { ...relay, "x-openmausbot-companion-auth": "guess" }).auth).toBeNull();
    expect(resolve("GET", "/api/config", { ...relay, "x-openmausbot-companion-auth": DESKTOP }).auth).toBeNull();
  });

  it("changes nothing where the server is not desktop-managed", () => {
    for (const path of SENSITIVE_READS) {
      expect(resolve("GET", path, LOCAL, { desktop: null }).auth, path).toMatchObject({ kind: "loopback", scopes: ["admin", "client"] });
    }
    expect(resolve("POST", "/api/bots", LOCAL, { desktop: null }).auth?.kind).toBe("loopback");
    expect(resolve("GET", "/api/health", LOCAL, { desktop: null, trust: "service" }).auth).toMatchObject({ kind: "loopback", trust: "service" });
    expect(resolve("GET", "/api/config", LOCAL, { desktop: null, trust: "service" }).error).toMatch(/shared server/);
  });

  it("never treats a remote or cross-origin request as local, capability or not", () => {
    expect(resolve("GET", "/api/search", { ...OWNER, "x-forwarded-for": "203.0.113.1" }).auth).toBeNull();
    expect(resolve("GET", "/api/search", { ...OWNER, host: "remote.example" }).auth).toBeNull();
    expect(resolve("GET", "/api/search", { ...OWNER, origin: "https://evil.example" }).auth).toBeNull();
  });

  it("decides on the method and path alone once the capability is absent", () => {
    const refusal = (method: string, path: string) => desktopLoopbackRefusal(request(LOCAL, method), method, path, { desktop: DESKTOP });
    expect(refusal("get", "/api/search")).toBe(DESKTOP_READ_REFUSAL);
    expect(refusal("DELETE", "/api/bots/b-1")).toBe(DESKTOP_WRITE_REFUSAL);
    expect(refusal("GET", "/api/health")).toBeNull();
    expect(refusal("GET", "/api/healthz")).toBe(DESKTOP_READ_REFUSAL);
  });
});
