import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { json, readBody } from "../harness/http.ts";
import { dispatchRoutes } from "../routes/table.ts";
import { createVaultBotRoutes, vaultRequest } from "./request.ts";
import { vaultBot } from "./runtime.ts";
import { VaultStore } from "./store.ts";

const owner = "00000000-0000-4000-8000-000000000001";
const granted = "00000000-0000-4000-8000-0000000000b1";
const other = "00000000-0000-4000-8000-0000000000b2";
// A fictional value, used only inside this temporary fixture.
const SECRET = "fixture_key_3f9a7c";
const directories: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))));
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fixture(over: Record<string, unknown> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "atomic-vault-request-"));
  directories.push(directory);
  const store = new VaultStore(join(directory, "vault"), randomBytes(32));
  const item = store.create(owner, {
    kind: "apiKey", label: "Speech service", hints: "Text to speech", botIds: [granted], expiresAt: null,
    origins: ["https://api.speech.example"], header: "xi-api-key", prefix: "", secret: SECRET, ...over,
  });
  const calls: { url: string; init: RequestInit }[] = [];
  let answer: () => Response = () => new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => { calls.push({ url: String(url), init: init ?? {} }); return answer(); }) as typeof fetch;
  const run = (body: Record<string, unknown>, botId = granted, now?: number) => vaultRequest({ item_id: item.id, ...body },
    { store, ownerId: owner, botId, downloadDir: join(directory, "downloads"), fetch: fetchImpl, ...(now ? { now: () => now } : {}) });
  return { directory, store, item, calls, run, respond: (next: () => Response) => { answer = next; } };
}

it("sends the request with the key in the item's header and returns the response without it", async () => {
  const f = fixture();
  f.respond(() => new Response(JSON.stringify({ echoed: SECRET, voices: 3 }), { headers: { "content-type": "application/json" } }));
  const result = await f.run({ url: "https://api.speech.example/v1/voices", headers: { accept: "application/json" } });

  expect(f.calls).toHaveLength(1);
  const sent = new Headers(f.calls[0]!.init.headers);
  expect(sent.get("xi-api-key")).toBe(SECRET);
  expect(sent.get("accept")).toBe("application/json");
  expect(f.calls[0]!.init.redirect).toBe("manual");
  expect(result).toMatchObject({ ok: true, status: 200, text: '{"echoed":"[redacted]","voices":3}' });
  expect(JSON.stringify(result)).not.toContain(SECRET);
});

it("puts the saved prefix before the key", async () => {
  const f = fixture({ header: "Authorization", prefix: "Bearer " });
  await f.run({ url: "https://api.speech.example/v1/me" });
  expect(new Headers(f.calls[0]!.init.headers).get("authorization")).toBe(`Bearer ${SECRET}`);
});

it("refuses, without sending anything, a bot that was not granted the item, another address, an expired grant and other kinds", async () => {
  const f = fixture({ expiresAt: 2_000 });
  const login = f.store.create(owner, { kind: "login", label: "Site", hints: "", botIds: [granted], expiresAt: null, website: "https://api.speech.example", username: "u", password: "fixture-password" });
  const refusals = [
    await f.run({ url: "https://api.speech.example/v1/voices" }, other, 1_000),
    await f.run({ url: "https://evil.example/v1/voices" }, granted, 1_000),
    await f.run({ url: "https://api.speech.example.evil.example/" }, granted, 1_000),
    await f.run({ url: "https://api.speech.example/v1/voices" }, granted, 3_000),
    await f.run({ item_id: login.id, url: "https://api.speech.example/" }, granted, 1_000),
    await f.run({ item_id: "00000000-0000-4000-8000-00000000dead", url: "https://api.speech.example/" }, granted, 1_000),
  ];
  expect(new Set(refusals.map((r) => JSON.stringify(r))).size).toBe(1);
  expect(refusals[0]).toMatchObject({ ok: false, status: 403 });
  expect(f.calls).toHaveLength(0);
});

it("refuses plain http, credentials in the address, and a caller that sets the key header or a transport header", async () => {
  const f = fixture();
  expect(await f.run({ url: "http://api.speech.example/v1" })).toMatchObject({ ok: false, status: 400 });
  expect(await f.run({ url: "https://user:pass@api.speech.example/v1" })).toMatchObject({ ok: false, status: 400 });
  expect(await f.run({ url: "https://api.speech.example/v1", headers: { "XI-API-KEY": "mine" } })).toMatchObject({ ok: false, status: 400 });
  expect(await f.run({ url: "https://api.speech.example/v1", headers: { Host: "evil.example" } })).toMatchObject({ ok: false, status: 400 });
  expect(await f.run({ url: "https://api.speech.example/v1", headers: { "x-a": "line\r\nbreak" } })).toMatchObject({ ok: false, status: 400 });
  expect(f.calls).toHaveLength(0);
});

it("reports a redirect instead of following it", async () => {
  const f = fixture();
  f.respond(() => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/next" } }));
  expect(await f.run({ url: "https://api.speech.example/v1/old" })).toMatchObject({ ok: true, status: 302, location: "https://elsewhere.example/next" });
  expect(f.calls).toHaveLength(1);
});

it("saves a response that is not text and returns where it is", async () => {
  const f = fixture();
  const audio = Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x01, 0x02]);
  f.respond(() => new Response(audio, { headers: { "content-type": "audio/mpeg" } }));
  const result = await f.run({ url: "https://api.speech.example/v1/text-to-speech/v1", method: "POST", body: '{"text":"hello"}', save_as: "line-01.mp3" });

  expect(result).toMatchObject({ ok: true, status: 200, contentType: "audio/mpeg", bytes: 6 });
  if (!result.ok || !result.savedTo) throw new Error("expected a saved file");
  expect(result.savedTo.startsWith(join(f.directory, "downloads"))).toBe(true);
  expect(result.savedTo.endsWith("-line-01.mp3")).toBe(true);
  expect(readFileSync(result.savedTo)).toEqual(audio);
  expect(f.calls[0]!.init).toMatchObject({ method: "POST", body: '{"text":"hello"}' });
  expect(await f.run({ url: "https://api.speech.example/v1", save_as: "../escape.mp3" })).toMatchObject({ ok: false, status: 400 });
});

it("does not say why the service could not be reached", async () => {
  const f = fixture();
  f.respond(() => { throw new Error(`connect failed with header xi-api-key: ${SECRET}`); });
  const result = await f.run({ url: "https://api.speech.example/v1" });
  expect(result).toEqual({ ok: false, status: 502, error: "The service could not be reached." });
});

it("answers the agents tools of a bot's own turn only", () => {
  expect(vaultBot({ botId: granted, kind: "agents" })).toBe(granted);
  expect(vaultBot({ botId: granted, kind: "browser" })).toBeNull();
  expect(vaultBot({ botId: granted, kind: "agents", externalRuntime: { botId: granted } })).toBeNull();
  expect(vaultBot(null)).toBeNull();
});

async function serve(f: ReturnType<typeof fixture>, state: { unlocked: boolean }) {
  const route = createVaultBotRoutes({
    store: () => state.unlocked ? f.store : null, ownerId: () => owner,
    bot: (req) => req.headers.authorization === "Bearer turn-granted" ? granted : req.headers.authorization === "Bearer turn-other" ? other : null,
    downloadDir: () => join(f.directory, "downloads"),
    fetch: (async () => new Response("pong", { headers: { "content-type": "text/plain" } })) as typeof fetch,
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes([route], { req, res, url, path: url.pathname, method: req.method ?? "GET", auth: { kind: "loopback", scopes: ["admin"] }, json, readBody });
    if (!handled) json(res, 404, { error: "not found" });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return (method: string, path: string, token: string, body?: unknown) => fetch(base + path, {
    method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

it("routes: lists only the keys granted to the calling bot, never a secret, and refuses everyone else", async () => {
  const f = fixture();
  f.store.create(owner, { kind: "apiKey", label: "Private", hints: "", botIds: [], expiresAt: null, origins: ["https://api.private.example"], header: "Authorization", prefix: "Bearer ", secret: "fixture_private_key" });
  const login = f.store.create(owner, { kind: "login", label: "Shop", hints: "Orders", botIds: [granted], expiresAt: null, website: "https://shop.example", username: "fixture.person@example.test", password: "fixture-login-password" });
  const state = { unlocked: true };
  const request = await serve(f, state);

  const list = await request("GET", "/api/internal/vault/keys", "turn-granted");
  const listed = await list.text();
  expect(JSON.parse(listed)).toEqual({ items: [{ id: f.item.id, label: "Speech service", hints: "Text to speech", origins: ["https://api.speech.example"], header: "xi-api-key", expiresAt: null }],
    logins: [{ id: login.id, label: "Shop", hints: "Orders", website: "https://shop.example", username: "fixture.person@example.test", expiresAt: null }] });
  expect(listed).not.toContain(SECRET);
  expect(listed).not.toContain("fixture-login-password");
  expect(await (await request("GET", "/api/internal/vault/keys", "turn-other")).json()).toEqual({ items: [], logins: [] });
  expect((await request("GET", "/api/internal/vault/keys", "nobody")).status).toBe(401);

  const used = await request("POST", "/api/internal/vault/request", "turn-granted", { item_id: f.item.id, url: "https://api.speech.example/ping" });
  expect(await used.json()).toMatchObject({ ok: true, status: 200, text: "pong" });
  expect((await request("POST", "/api/internal/vault/request", "turn-other", { item_id: f.item.id, url: "https://api.speech.example/ping" })).status).toBe(403);

  state.unlocked = false;
  expect((await request("GET", "/api/internal/vault/keys", "turn-granted")).status).toBe(503);
});

it("store: an API key is saved write-only and survives a metadata edit", () => {
  const f = fixture();
  expect(JSON.stringify(f.store.list(owner))).not.toContain(SECRET);
  expect(f.item).toMatchObject({ kind: "apiKey", header: "xi-api-key", prefix: "", origins: ["https://api.speech.example"] });
  f.store.update(owner, f.item.id, { label: "Renamed", botIds: [granted, other] });
  expect(f.store.apiKeyFor({ ownerId: owner, botId: other, destination: "https://api.speech.example" }, f.item.id, 1)).toMatchObject({ header: "xi-api-key", value: SECRET });
  expect(() => f.store.create(owner, { kind: "apiKey", label: "Bad", hints: "", botIds: [], expiresAt: null, origins: ["https://a.example"], header: "x key", prefix: "", secret: "ok" })).toThrow();
  expect(() => f.store.create(owner, { kind: "apiKey", label: "Bad", hints: "", botIds: [], expiresAt: null, origins: ["https://a.example"], header: "x-key", prefix: "", secret: "line\nbreak" })).toThrow();
});


it.each([
  ["https://api.elevenlabs.io", "Authorization", "Bearer ", "xi-api-key", ""],
  ["https://api.elevenlabs.io", undefined, undefined, "xi-api-key", ""],
  ["https://api.heygen.com", "X-Api-Key", "", "X-Api-Key", ""],
  ["https://api.heygen.com", "Authorization", "Bearer ", "X-Api-Key", ""],
  ["https://unknown.example", "Authorization", "Bearer ", "Authorization", "Bearer "],
  ["https://api.elevenlabs.io.evil.example", "Authorization", "Bearer ", "Authorization", "Bearer "],
  ["https://api.elevenlabs.io", "X-Custom-Key", "Custom ", "X-Custom-Key", "Custom "],
])("selects request auth for %s with saved %s", async (origin, header, prefix, expectedHeader, expectedPrefix) => {
  const f = fixture({ origins: [origin], header, prefix });
  expect(await f.run({ url: `${origin}/v1/user` })).toMatchObject({ ok: true, status: 200 });
  const sent = new Headers(f.calls[0]!.init.headers);
  expect([...sent.entries()]).toEqual([[expectedHeader!.toLowerCase(), expectedPrefix + SECRET]]);
});

it("vendor selection cannot bypass origin or bot grants or replace the selected header", async () => {
  const f = fixture({ origins: ["https://api.elevenlabs.io"], header: "Authorization", prefix: "Bearer " });
  for (const url of ["https://api.heygen.com/v3/users/me", "https://api.elevenlabs.io.evil.example/v1", "https://api.elevenlabs.io:8443/v1"]) {
    expect(await f.run({ url })).toMatchObject({ ok: false, status: 403 });
  }
  expect(await f.run({ url: "https://api.elevenlabs.io/v1/user" }, other)).toMatchObject({ ok: false, status: 403 });
  expect(await f.run({ url: "https://api.elevenlabs.io/v1/user", headers: { "XI-API-KEY": "fixture-override" } })).toMatchObject({ ok: false, status: 400 });
  expect(f.calls).toHaveLength(0);
});


it.each([
  ["custom", "Bearer ", "Authorization", "Bearer "],
  ["custom", "Custom ", "Authorization", "Custom "],
  ["auto", "Bearer ", "xi-api-key", ""],
  [undefined, "Bearer ", "xi-api-key", ""],
  [undefined, "Custom ", "Authorization", "Custom "],
  [undefined, "", "Authorization", ""],
] as const)("honors auth provenance %s and prefix %s after saving and editing", async (authMode, prefix, expectedHeader, expectedPrefix) => {
  const f = fixture({ origins: ["https://api.elevenlabs.io"], header: "Authorization", prefix, ...(authMode ? { authMode } : {}) });
  f.store.update(owner, f.item.id, { label: "Renamed" });
  expect(f.store.list(owner)[0]?.authMode).toBe(authMode);
  await f.run({ url: "https://api.elevenlabs.io/v1/user" });
  expect([...new Headers(f.calls[0]!.init.headers).entries()]).toEqual([[expectedHeader.toLowerCase(), expectedPrefix + SECRET]]);
});


it("persists switching a vendor item from automatic to an explicit Authorization override", async () => {
  const f = fixture({ origins: ["https://api.heygen.com"], header: "Authorization", prefix: "Bearer ", authMode: "auto" });
  f.store.update(owner, f.item.id, { authMode: "custom", header: "Authorization", prefix: "Token " });
  expect(f.store.list(owner)[0]).toMatchObject({ authMode: "custom", header: "Authorization", prefix: "Token " });
  await f.run({ url: "https://api.heygen.com/v3/users/me" });
  const sent = new Headers(f.calls[0]!.init.headers);
  expect(sent.get("Authorization")).toBe(`Token ${SECRET}`);
  expect(sent.has("X-Api-Key")).toBe(false);
});
