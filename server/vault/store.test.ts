import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { vaultInputSchema, vaultMetadata, vaultOrigin, vaultUseAllowed, type VaultInput, type VaultItem } from "../../shared/vault.ts";
import { VaultStore } from "./store.ts";

const ownerId = "00000000-0000-4000-8000-000000000001";
const botId = "00000000-0000-4000-8000-000000000002";
const other = "00000000-0000-4000-8000-000000000003";
// Fictional security fixture values, never product seed data.
const login: VaultInput = { kind: "login", label: "Example login", hints: "Example task", botIds: [botId], expiresAt: null,
  website: "https://example.com", username: "alex@example.com", password: "fictional-fixture-password" };
const directories: string[] = [];
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "atomic-vault-test-"));
  directories.push(directory);
  const key = randomBytes(32);
  return { directory, key, file: join(directory, "vault.enc"), store: new VaultStore(directory, key) };
}
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

describe("Vault contracts", () => {
  it("binds grants to owner, bot, exact origin and expiry", () => {
    const item: VaultItem = { ...login, id: other, ownerId, createdAt: 1, updatedAt: 1, expiresAt: 200 };
    const actor = { ownerId, botId, destination: "https://example.com/signin" };
    expect(vaultUseAllowed(item, actor, 100)).toBe(true);
    for (const destination of ["http://example.com", "https://example.com.evil.test", "https://sub.example.com", "https://example.com:444", "https://example.com@evil.test", "https://example.com./"]) {
      expect(vaultUseAllowed(item, { ...actor, destination }, 100)).toBe(false);
    }
    expect(vaultUseAllowed(item, { ...actor, ownerId: other }, 100)).toBe(false);
    expect(vaultUseAllowed(item, { ...actor, botId: other }, 100)).toBe(false);
    expect(vaultUseAllowed(item, actor, 200)).toBe(false);
    expect(vaultUseAllowed(item, actor, NaN)).toBe(false);
  });
  it("normalizes origins but rejects ambiguous URLs and unknown fields", () => {
    expect(vaultOrigin("https://EXAMPLE.com:443/login")).toBe("https://example.com");
    for (const value of ["https://examp\nle.com", "https://example.com\\@evil.test", "file:///tmp/a", "https://user:password@example.com"]) expect(vaultOrigin(value)).toBeNull();
    expect(vaultInputSchema.safeParse({ ...login, cvc: "123" }).success).toBe(false);
    expect(vaultInputSchema.safeParse({ ...login, botIds: [botId, botId] }).success).toBe(false);
    expect(vaultInputSchema.safeParse({ ...login, password: "" }).success).toBe(false);
  });
  it("returns only approved metadata, including masked cards", () => {
    const item: VaultItem = { ...login, id: other, ownerId, createdAt: 1, updatedAt: 1 };
    expect(JSON.stringify(vaultMetadata(item))).not.toContain(login.password);
    expect(vaultMetadata(item)).not.toHaveProperty("ownerId");
    const card: VaultItem = { id: other, ownerId, createdAt: 1, updatedAt: 1, kind: "card", label: "Example card", hints: "", botIds: [], expiresAt: null,
      origins: ["https://example.com"], number: "4242424242424242", expiryMonth: 12, expiryYear: 2099,
      billing: { name: "Alex Example", line1: "Example Street", line2: "", city: "Example", region: "", country: "Example", postalCode: "00000" } };
    const metadata = vaultMetadata(card);
    expect(metadata.lastFour).toBe("4242");
    expect(metadata).not.toHaveProperty("number");
    expect(metadata.billing?.name).toBe("Alex Example");
    expect(vaultInputSchema.safeParse({ ...card, id: undefined, ownerId: undefined, createdAt: undefined, updatedAt: undefined, cvc: "123" }).success).toBe(false);
  });
});

describe("encrypted Vault persistence", () => {
  it("persists across restarts without plaintext and scopes all management by owner", () => {
    const { store, directory, key, file } = fixture();
    const saved = store.create(ownerId, login);
    const bytes = readFileSync(file, "utf8");
    expect(bytes).not.toContain(login.password);
    expect(bytes).not.toContain(login.username);
    expect(bytes).not.toContain(login.label);
    const restarted = new VaultStore(directory, key);
    expect(restarted.list(ownerId)).toEqual([saved]);
    expect(restarted.list(other)).toEqual([]);
    expect(() => restarted.update(other, saved.id, login)).toThrow("Vault item is unavailable.");
    expect(() => restarted.remove(other, saved.id)).toThrow("Vault item is unavailable.");
    expect(restarted.list(ownerId)).toEqual([saved]);
  });
  it("fails closed on wrong keys or corrupted data without overwriting the file", () => {
    const { store, file, directory } = fixture();
    store.create(ownerId, login);
    const original = readFileSync(file, "utf8");
    expect(() => new VaultStore(directory, randomBytes(32)).list(ownerId)).toThrow("Vault is locked or unreadable.");
    expect(readFileSync(file, "utf8")).toBe(original);
    writeFileSync(file, "broken");
    expect(() => store.create(ownerId, login)).toThrow("Vault is locked or unreadable.");
    expect(readFileSync(file, "utf8")).toBe("broken");
  });
  it("keeps edits and removals durable and isolates owner identities", () => {
    const { store, directory, key } = fixture();
    const first = store.create(ownerId, login);
    const second = store.create(other, login);
    store.update(ownerId, first.id, { label: "Updated example", botIds: [] });
    expect(store.list(ownerId)[0]?.botIds).toEqual([]);
    expect(() => store.update(ownerId, first.id, { password: "" })).toThrow("Invalid Vault item.");
    expect(() => store.update(ownerId, first.id, { ownerId: other })).toThrow("Invalid Vault item.");
    store.remove(ownerId, first.id);
    const restarted = new VaultStore(directory, key);
    expect(restarted.list(ownerId)).toEqual([]);
    expect(restarted.list(other)).toEqual([second]);
  });
  it("preserves API keys on omitted or blank edits and persists replacements", () => {
    const { store, directory, key } = fixture();
    const actor = { ownerId, botId, destination: "https://api.example.com" };
    const saved = store.create(ownerId, { kind: "apiKey", label: "Example key", hints: "", botIds: [botId], expiresAt: null,
      origins: [actor.destination], secret: "fictional-original-key" });
    for (const patch of [{ hints: "Edited" }, { secret: "", label: "Renamed key" }, { secret: "   " }]) {
      store.update(ownerId, saved.id, patch);
      expect(new VaultStore(directory, key).apiKeyFor(actor, saved.id, 1)?.secret).toBe("fictional-original-key");
    }
    store.update(ownerId, saved.id, { secret: "fictional-replacement-key" });
    const reopened = new VaultStore(directory, key);
    expect(reopened.apiKeyFor(actor, saved.id, 1)?.secret).toBe("fictional-replacement-key");
    expect(JSON.stringify(reopened.list(ownerId))).not.toContain("fictional-");
    expect(() => store.update(ownerId, saved.id, { secret: "invalid key" })).toThrow("Invalid Vault item.");
    expect(reopened.apiKeyFor(actor, saved.id, 1)?.secret).toBe("fictional-replacement-key");
  });
  it("rejects invalid writes without leaking validation inputs or damaging saved entries", () => {
    const { store } = fixture();
    const saved = store.create(ownerId, login);
    expect(() => store.create(ownerId, { ...login, password: 23 })).toThrow("Invalid Vault item.");
    expect(() => store.create("../someone", login)).toThrow("Invalid Vault owner.");
    expect(store.list(ownerId)).toEqual([saved]);
  });
  it("imports up to 3000 items and refuses an import that would go past that", () => {
    const { store, directory, key } = fixture();
    const many = (count: number, from = 0) => Array.from({ length: count }, (_, n) => ({ ...login, username: `user${from + n}@example.com` }));
    expect(store.importLogins(ownerId, many(3000))).toEqual({ added: 3000, duplicates: 0 });
    expect(() => store.importLogins(ownerId, many(1, 3000))).toThrow(/up to 3000/);
    expect(new VaultStore(directory, key).list(ownerId)).toHaveLength(3000);
  });
});
