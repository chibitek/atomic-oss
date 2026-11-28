import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { json, readBody } from "../harness/http.ts";
import { dispatchRoutes } from "../routes/table.ts";
import { VaultStore } from "./store.ts";
import { createVaultRoutes } from "./routes.ts";

const owner = "00000000-0000-4000-8000-000000000001";
const directories: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))));
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});
async function serve() {
  const directory = mkdtempSync(join(tmpdir(), "atomic-vault-http-"));
  directories.push(directory);
  const store = new VaultStore(directory, randomBytes(32));
  let unlocked = true;
  let authorized = true;
  const route = createVaultRoutes({ store: () => unlocked ? store : null,
    owner: (req) => authorized && req.headers.authorization === "Bearer fixture-owner" ? owner : null });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes([route], { req, res, url, path: url.pathname, method: req.method ?? "GET",
      auth: { kind: "loopback", scopes: ["admin"] }, json, readBody });
    if (!handled) json(res, 404, { error: "not found" });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = (method: string, path = "/api/vault", body?: unknown, token = "fixture-owner") => fetch(url + path, {
    method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { request, lock: () => { unlocked = false; }, revoke: () => { authorized = false; } };
}
const login = { kind: "login", label: "Example", hints: "", botIds: [], expiresAt: null,
  website: "https://example.com", username: "alex@example.com", password: "fictional-password" };

it("manages encrypted items over HTTP without secret read-back", async () => {
  const { request } = await serve();
  const created = await request("POST", "/api/vault", login);
  expect(created.status).toBe(201);
  expect(created.headers.get("cache-control")).toBe("no-store");
  const text = await created.text();
  expect(text).not.toContain(login.password);
  const id = (JSON.parse(text) as { item: { id: string } }).item.id;
  expect((await request("PUT", `/api/vault/${id}`, { ...login, label: "Updated" })).status).toBe(200);
  const listed = await (await request("GET")).text();
  expect(listed).toContain("Updated");
  expect(listed).not.toContain(login.password);
  expect((await request("DELETE", `/api/vault/${id}`)).status).toBe(200);
  expect(await (await request("GET")).json()).toEqual({ items: [] });
});
it("refuses bot callers, ownership injection and revoked authority", async () => {
  const { request, revoke } = await serve();
  expect((await request("GET", "/api/vault", undefined, "bot-token")).status).toBe(403);
  expect((await request("POST", "/api/vault", { ...login, ownerId: owner })).status).toBe(400);
  expect((await request("POST", "/api/vault", { ...login, cvc: "123" })).status).toBe(400);
  revoke();
  expect((await request("GET")).status).toBe(403);
  expect((await request("POST", "/api/vault", login)).status).toBe(403);
});
it("reports locked storage honestly and does not expose a raw-read route", async () => {
  const { request, lock } = await serve();
  expect((await request("GET", "/api/vault/raw")).status).toBe(404);
  expect((await request("PATCH")).status).toBe(405);
  lock();
  expect((await request("GET")).status).toBe(503);
});
it("imports a password manager CSV once, without echoing secrets", async () => {
  const { request } = await serve();
  const csv = "name,url,username,password\nExample,https://example.com,alex@example.com,fictional-password\nBad,,x,y";
  const first = await request("POST", "/api/vault/import", { csv });
  const text = await first.text();
  expect(first.status).toBe(200);
  expect(text).not.toContain("fictional-password");
  expect(JSON.parse(text)).toEqual({ added: 1, duplicates: 0, skipped: 1, needAddress: 0 });
  expect(await (await request("POST", "/api/vault/import", { csv })).json()).toEqual({ added: 0, duplicates: 1, skipped: 1, needAddress: 0 });
  expect((await (await request("GET")).json() as { items: unknown[] }).items).toHaveLength(1);
  const tagged = "Title,Url,Username,Password,Tags\nA,a.example.com,alex,p1,Shared with Grok\nB,b.example.com,alex,p2,Personal";
  expect(await (await request("POST", "/api/vault/import", { csv: tagged, group: "Shared with Grok" })).json()).toEqual({ added: 1, duplicates: 0, skipped: 0, needAddress: 0 });
  expect((await (await request("GET")).json() as { items: { website: string }[] }).items.map((i) => i.website)).not.toContain("https://b.example.com");
  expect((await request("POST", "/api/vault/import", { csv: "title\nA" })).status).toBe(400);
  expect((await request("GET", "/api/vault/import")).status).toBe(405);
  expect((await request("POST", "/api/vault/import", { csv }, "bot-token")).status).toBe(403);
});
