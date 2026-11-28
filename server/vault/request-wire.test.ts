// Vault wire regression; Atomic Engineering; 2026-11-17.
// Run: pnpm exec vitest run server/vault/request-wire.test.ts
// Only disposable stores and fictional keys; transport goes to loopback.
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { VaultStore } from "./store.ts";
import { vaultRequest } from "./request.ts";

const ownerId = "00000000-0000-4000-8000-000000000001";
const botId = "00000000-0000-4000-8000-000000000002";
const origin = "https://api.elevenlabs.io";

it.each([
  { name: "legacy default", header: "Authorization", prefix: "Bearer ", expected: "fixture-replacement" },
  { name: "automatic", authMode: "auto", header: "Authorization", prefix: "Bearer ", expected: "fixture-replacement" },
  { name: "custom vendor", authMode: "custom", header: "XI-API-KEY", prefix: "", expected: "fixture-replacement" },
  { name: "custom vendor with leftover prefix", authMode: "custom", header: "xi-api-key", prefix: "Bearer ", expected: "fixture-replacement" },
  { name: "legacy vendor with leftover prefix", header: "xi-api-key", prefix: "Bearer ", expected: "fixture-replacement" },
])("captures actual wire serialization and replacement persistence: $name", async ({ name: _name, expected, ...auth }) => {
  const directory = mkdtempSync(join(tmpdir(), "atomic-vault-wire-"));
  const key = randomBytes(32);
  const writer = new VaultStore(directory, key);
  const reader = new VaultStore(directory, key);
  let captured: string[] = [];
  const server = createServer((req, res) => { captured = req.rawHeaders; res.setHeader("content-type", "application/json"); res.end('{"ok":true}'); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const item = writer.create(ownerId, { kind: "apiKey", label: "Example speech key", hints: "", botIds: [botId], expiresAt: null, origins: [origin], secret: "fixture-original", ...auth });
    const input = { item_id: item.id, url: `${origin}/v1/user`, method: "GET" };
    const run = () => vaultRequest(input, { store: reader, ownerId, botId, downloadDir: directory,
      fetch: async (url, init) => {
        expect(url).toBe(input.url);
        return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/user`, init);
      },
    });
    await run();
    writer.update(ownerId, item.id, { secret: "fixture-replacement" });
    expect(await run()).toMatchObject({ ok: true, status: 200 });
    const authHeaders = captured.flatMap((value, index) => index % 2 === 0 && ["xi-api-key", "authorization"].includes(value.toLowerCase()) ? [[value.toLowerCase(), captured[index + 1]]] : []);
    expect(authHeaders).toEqual([["xi-api-key", expected]]);
    expect(writer.list(ownerId)[0]?.id).toBe(item.id);
    console.log(JSON.stringify({ case: _name, method: "GET", path: "/v1/user", headers: { "xi-api-key": expected.startsWith("Bearer ") ? "Bearer [redacted]" : "[redacted]" }, authorizationPresent: false, replacedValueReadByExistingStore: true }));
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(directory, { recursive: true, force: true });
  }
});
