import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { json, readBody } from "./harness/http.ts";
import { PermissionSettingsStore, type PermissionsSetResult } from "./permission-settings-store.ts";
import type { RequestAuth } from "./request-auth.ts";
import { createPermissionsRoutes } from "./routes/permissions.ts";
import { dispatchRoutes } from "./routes/table.ts";

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "atomic-permissions-"));
  dirs.push(dir);
  return join(dir, "permissions.json");
}
const REQUEST_ID = "123e4567-e89b-42d3-a456-426614174000";
const block = { id: "b1", decision: "block", description: "Never force push", action: "shell", match: "--force", app: "", enabled: true };
const allow = { id: "a1", decision: "allow", description: "Allow reads", action: "read", match: "", app: "", enabled: true };

describe("PermissionSettingsStore", () => {
  it("starts from the defaults and saves tightening changes durably and privately", () => {
    const file = tempFile();
    const store = new PermissionSettingsStore({ file });
    expect(store.get()).toEqual({ version: 1, rules: [], localExecution: "approval-level" });
    const saved = store.save({ rules: [block], localExecution: "ask" }, false);
    expect(saved.ok).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ rules: [block], localExecution: "ask" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(new PermissionSettingsStore({ file }).get().rules).toEqual([block]);
  });

  it("refuses a loosening change unless it came over the trusted port", () => {
    const store = new PermissionSettingsStore({ file: tempFile() });
    expect(store.save({ rules: [allow] }, false)).toMatchObject({ ok: false, status: 403, code: "needs-desktop-confirmation" });
    expect(store.save({ localExecution: "always" }, false)).toMatchObject({ ok: false, status: 403 });
    expect(store.get().rules).toEqual([]);
    expect(store.save({ rules: [allow] }, true)).toMatchObject({ ok: true });
    expect(store.save({ rules: [{ ...allow, whatever: 1 }] }, true)).toMatchObject({ ok: false, status: 400 });
  });

  it("answers permissions-set over the private port and ignores other messages", () => {
    const posted: PermissionsSetResult[] = [];
    const store = new PermissionSettingsStore({ file: tempFile(), post: (message) => posted.push(message) });
    expect(store.receive({ type: "god-mode-set" })).toBe(false);
    expect(store.receive(null)).toBe(false);
    expect(store.receive({ type: "permissions-set", requestId: "nope", settings: {} })).toBe(true);
    expect(posted).toEqual([]);
    expect(store.receive({ type: "permissions-set", requestId: REQUEST_ID, settings: { rules: [allow], localExecution: "always" } })).toBe(true);
    expect(posted[0]).toMatchObject({ type: "permissions-set-result", requestId: REQUEST_ID, ok: true, settings: { localExecution: "always" } });
    expect(store.get().localExecution).toBe("always");
    store.receive({ type: "permissions-set", requestId: REQUEST_ID, settings: { localExecution: "maybe" } });
    expect(posted[1]).toMatchObject({ ok: false, error: expect.stringMatching(/This computer/) });
  });

  it("reports an unreadable file instead of pretending nothing was saved", () => {
    const file = tempFile();
    writeFileSync(file, "{ not json");
    const store = new PermissionSettingsStore({ file });
    expect(store.loadError).toBeTruthy();
    expect(store.get().rules).toEqual([]);
  });
});

async function serve(auth: RequestAuth) {
  const store = new PermissionSettingsStore({ file: tempFile() });
  const routes = [createPermissionsRoutes({ store, fromBot: (req) => req.headers.authorization === "Bearer bot", desktopBridge: () => true })];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, { req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const send = async (method: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + "/api/permissions", {
      method, headers: { ...headers, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  return { send, store, base };
}

describe("/api/permissions", () => {
  const owner: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };

  it("reads, tightens and refuses loosening over HTTP", async () => {
    const { send } = await serve(owner);
    expect((await send("GET")).body).toEqual({ settings: { version: 1, rules: [], localExecution: "approval-level" }, loadError: null, desktopConfirmation: true });
    const saved = await send("PUT", { version: 1, rules: [block], localExecution: "never" });
    expect(saved.status).toBe(200);
    expect(saved.body.settings).toMatchObject({ localExecution: "never" });
    const loosen = await send("PUT", { version: 1, rules: [block], localExecution: "always" });
    expect(loosen.status).toBe(403);
    expect(loosen.body.code).toBe("needs-desktop-confirmation");
    expect((await send("PUT", { rules: "x" })).status).toBe(400);
    expect((await send("DELETE")).status).toBe(405);
  });

  it("refuses a bot's token and anyone who is not an Administrator", async () => {
    const { send } = await serve(owner);
    expect((await send("PUT", { rules: [block] }, { authorization: "Bearer bot" })).status).toBe(403);
    const service = await serve({ kind: "loopback", scopes: ["admin"], trust: "service" });
    expect((await service.send("PUT", { rules: [block] })).status).toBe(403);
  });

  it("passes other paths through", async () => {
    const { base } = await serve(owner);
    expect(await (await fetch(base + "/api/permissionsx")).json()).toEqual({ from: "inline routes" });
  });
});
