import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { vaultLoginsFromCsv } from "../../shared/vault-csv.ts";
import { vaultGranted, vaultUseAllowed, type VaultInput, type VaultItem } from "../../shared/vault.ts";
import { VaultStore } from "./store.ts";

const ownerId = "00000000-0000-4000-8000-000000000001";
const otherOwner = "00000000-0000-4000-8000-000000000009";
const botA = "00000000-0000-4000-8000-000000000002";
const botB = "00000000-0000-4000-8000-000000000003";
// Fictional fixture values only.
const login: VaultInput = { kind: "login", label: "Example login", hints: "", botIds: [], expiresAt: null,
  website: "https://example.com", username: "alex@example.com", password: "fictional-fixture-password" };
const apiKey: VaultInput = { kind: "apiKey", label: "Example key", hints: "", botIds: [], expiresAt: null,
  origins: ["https://api.example.com"], header: "Authorization", prefix: "Bearer ", secret: "fictional-fixture-key" };
const contact: VaultInput = { kind: "contact", label: "Example contact", hints: "", botIds: [], expiresAt: null, origins: ["https://example.com"],
  address: { name: "Alex Example", line1: "1 Example Way", line2: "", city: "Exampleville", region: "EX", postalCode: "00000", country: "Nowhere" },
  email: "", phone: "" };

const directories: string[] = [];
const store = () => {
  const directory = mkdtempSync(join(tmpdir(), "atomic-vault-all-bots-"));
  directories.push(directory);
  return new VaultStore(directory, randomBytes(32));
};
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

describe("a Vault item every bot of its owner may use", () => {
  it("is granted to any bot, including one made later, and still bound to owner, website and expiry", () => {
    const item: VaultItem = { ...login, allBots: true, id: botB, ownerId, createdAt: 1, updatedAt: 1, expiresAt: 200 };
    expect(vaultGranted(item, botA)).toBe(true);
    expect(vaultGranted(item, "00000000-0000-4000-8000-0000000000aa")).toBe(true);
    const actor = { ownerId, botId: botA, destination: "https://example.com/signin" };
    expect(vaultUseAllowed(item, actor, 100)).toBe(true);
    expect(vaultUseAllowed(item, { ...actor, destination: "https://example.com.evil.test" }, 100)).toBe(false);
    expect(vaultUseAllowed(item, { ...actor, ownerId: otherOwner }, 100)).toBe(false);
    expect(vaultUseAllowed(item, actor, 200)).toBe(false);
  });

  it("keeps an item private when every bot is off and none is chosen, and honours a chosen list", () => {
    expect(vaultGranted({ botIds: [] }, botA)).toBe(false);
    expect(vaultGranted({ allBots: false, botIds: [botB] }, botA)).toBe(false);
    expect(vaultGranted({ allBots: false, botIds: [botB] }, botB)).toBe(true);
  });

  it("is how imported logins arrive, so nothing needs choosing per login", () => {
    const { logins } = vaultLoginsFromCsv("name,url,username,password\nExample,https://example.com,alex@example.com,fictional-fixture-password\n");
    expect(logins).toEqual([expect.objectContaining({ kind: "login", allBots: true, botIds: [] })]);
    const vault = store();
    vault.importLogins(ownerId, logins);
    expect(vault.loginsFor(ownerId, botA, 1)).toHaveLength(1);
    expect(vault.loginsFor(ownerId, botB, 1)).toHaveLength(1);
    expect(vault.loginsFor(otherOwner, botA, 1)).toHaveLength(0);
  });

  it("shows in what the owner sees, as on or off", () => {
    const vault = store();
    const on = vault.create(ownerId, { ...login, allBots: true });
    const off = vault.create(ownerId, { ...login, username: "sam@example.com" });
    expect(on.allBots).toBe(true);
    expect(off.allBots).toBe(false);
  });
});

describe("the one click for items saved before", () => {
  it("opens this owner's logins and API keys to all their bots, and nothing else", () => {
    const vault = store();
    vault.create(ownerId, login);
    vault.create(ownerId, apiKey);
    vault.create(ownerId, contact);
    vault.create(ownerId, { ...login, username: "already@example.com", allBots: true });
    vault.create(otherOwner, login);
    expect(vault.loginsFor(ownerId, botA, 1)).toHaveLength(1);
    expect(vault.apiKeysFor(ownerId, botA, 1)).toHaveLength(0);

    expect(vault.allowAllBots(ownerId)).toBe(2);
    expect(vault.loginsFor(ownerId, botA, 1)).toHaveLength(2);
    expect(vault.apiKeysFor(ownerId, botB, 1)).toHaveLength(1);
    expect(vault.list(ownerId).find((item) => item.kind === "contact")!.allBots).toBe(false);
    expect(vault.list(otherOwner)[0]!.allBots).toBe(false);
    expect(vault.loginsFor(otherOwner, botA, 1)).toHaveLength(0);
    // Nothing left to change the second time.
    expect(vault.allowAllBots(ownerId)).toBe(0);
  });
});

describe("API tokens: import, save and use", () => {
  // Fictional fixture tokens only.
  const csv = [
    "name,url,username,password,token,type",
    "Example site,https://example.com,alex@example.com,fictional-fixture-password,,login",
    "Example API,https://api.example.com/v1,,,fixture-token-1,",
    "Typed token,api.other.example.com,,fixture-token-2,,API Credential",
    "No address,,,,fixture-token-3,",
    "Bad token,https://bad.example.com,,,has a space,",
  ].join("\n");

  it("imports a token beside the logins, bound to its own website, sent as Authorization: Bearer", () => {
    const { logins, apiKeys, skipped } = vaultLoginsFromCsv(csv);
    expect(logins).toHaveLength(1);
    expect(apiKeys).toEqual([
      expect.objectContaining({ kind: "apiKey", label: "Example API", origins: ["https://api.example.com"], header: "Authorization", prefix: "Bearer ", secret: "fixture-token-1", allBots: true }),
      expect.objectContaining({ kind: "apiKey", label: "Typed token", origins: ["https://api.other.example.com"], secret: "fixture-token-2" }),
      expect.objectContaining({ kind: "apiKey", label: "No address", origins: [], secret: "fixture-token-3" }),
    ]);
    // a value that cannot be a header is never saved; the token with no address is kept apart (below)
    expect(skipped).toBe(1);
  });

  it("takes a file of tokens alone, with its own header and prefix when given", () => {
    const { logins, apiKeys } = vaultLoginsFromCsv("name,url,token,header,prefix\nKeyed,https://keyed.example.com,fixture-token-4,X-Api-Key,\nPlain,https://plain.example.com,fixture-token-5,,");
    expect(logins).toEqual([]);
    expect(apiKeys.map((key) => [key.label, key.header, key.prefix])).toEqual([["Keyed", "X-Api-Key", ""], ["Plain", "Authorization", ""]]);
    expect(() => vaultLoginsFromCsv("name,notes\nNothing to save,hello")).toThrow(/no password or token column/);
  });

  it("saves them, lets every bot of the owner use them at that address only, and never hands the token back", () => {
    const vault = store();
    const { logins, apiKeys } = vaultLoginsFromCsv(csv);
    expect(vault.importLogins(ownerId, [...logins, ...apiKeys])).toEqual({ added: 4, duplicates: 0 });
    // the same file again adds nothing
    expect(vault.importLogins(ownerId, [...logins, ...apiKeys])).toEqual({ added: 0, duplicates: 4 });
    const listed = vault.apiKeysFor(ownerId, botA, 1);
    expect(listed.map((item) => item.label).sort()).toEqual(["Example API", "No address", "Typed token"]);
    expect(JSON.stringify(vault.list(ownerId))).not.toMatch(/fixture-token|fictional-fixture-password/);
    const item = listed.find((entry) => entry.label === "Example API")!;
    expect(vault.apiKeyFor({ ownerId, botId: botB, destination: "https://api.example.com/v1/things" }, item.id, 1))
      .toMatchObject({ header: "Authorization", value: "Bearer fixture-token-1" });
    expect(vault.apiKeyFor({ ownerId, botId: botB, destination: "https://evil.example.test/" }, item.id, 1)).toBeNull();
    expect(vault.apiKeyFor({ ownerId: otherOwner, botId: botB, destination: "https://api.example.com/" }, item.id, 1)).toBeNull();
  });
});

describe("API keys kept under a name alone, with no website", () => {
  // How many people save them: the service's name, and the key as the password.
  const csv = [
    "Title,Url,Username,Password",
    "ElevenLabs,,,fixture-eleven-key",
    "11 Labs (Fixture project),,,fixture-eleven-key-2",
    "OpenAI,,,fixture-openai-key",
    "Fixture Internal Service,,,fixture-internal-key",
    "Example site,https://example.com,alex@example.com,fictional-fixture-password",
    "Login with no site,,alex@example.com,fictional-fixture-password",
  ].join("\n");

  it("are imported, never ignored: a known service gets its API address and header, any other is saved needing an address", () => {
    const { logins, apiKeys, skipped, needAddress } = vaultLoginsFromCsv(csv);
    expect(logins).toHaveLength(1);
    expect(apiKeys.map((key) => [key.label, key.origins, key.header, key.prefix])).toEqual([
      ["ElevenLabs", ["https://api.elevenlabs.io"], "xi-api-key", ""],
      ["11 Labs (Fixture project)", ["https://api.elevenlabs.io"], "xi-api-key", ""],
      ["OpenAI", ["https://api.openai.com"], "Authorization", "Bearer "],
      ["Fixture Internal Service", [], "Authorization", "Bearer "],
    ]);
    expect(needAddress).toBe(1);
    // only the login with a username and no website has nowhere to be used
    expect(skipped).toBe(1);
  });

  it("a key with no address is stored, shown as such, and cannot be sent anywhere until one is added", () => {
    const vault = store();
    const { apiKeys } = vaultLoginsFromCsv(csv);
    vault.importLogins(ownerId, apiKeys);
    const held = vault.list(ownerId).find((item) => item.label === "Fixture Internal Service")!;
    expect(held.origins).toEqual([]);
    for (const destination of ["https://api.example.com/", "https://evil.example.test/", "https://api.elevenlabs.io/"]) {
      expect(vault.apiKeyFor({ ownerId, botId: botA, destination }, held.id, 1)).toBeNull();
    }
    // the owner adds where it goes, and it works from then on, there only
    vault.update(ownerId, held.id, { kind: "apiKey", label: held.label, hints: "", botIds: [], allBots: true, expiresAt: null,
      origins: ["https://internal.example.com"], header: "Authorization", prefix: "Bearer " });
    expect(vault.apiKeyFor({ ownerId, botId: botA, destination: "https://internal.example.com/v1" }, held.id, 1))
      .toMatchObject({ value: "Bearer fixture-internal-key" });
    expect(vault.apiKeyFor({ ownerId, botId: botA, destination: "https://evil.example.test/" }, held.id, 1)).toBeNull();
  });

  it("a known service's key goes to that service only", () => {
    const vault = store();
    vault.importLogins(ownerId, vaultLoginsFromCsv(csv).apiKeys);
    const eleven = vault.list(ownerId).find((item) => item.label === "ElevenLabs")!;
    expect(vault.apiKeyFor({ ownerId, botId: botB, destination: "https://api.elevenlabs.io/v1/voices" }, eleven.id, 1))
      .toMatchObject({ header: "xi-api-key", value: "fixture-eleven-key" });
    expect(vault.apiKeyFor({ ownerId, botId: botB, destination: "https://api.openai.com/" }, eleven.id, 1)).toBeNull();
  });
});

describe("the services whose API address Atomic fills in from a name", () => {
  it("covers the ones named so far, each sent only to its own hosts", async () => {
    const { API_PROVIDERS, apiProviderFor } = await import("../../shared/vault-api-providers.ts");
    const cases: Array<[string, string, string]> = [
      ["Vercel", "https://api.vercel.com", "Authorization"], ["Supabase", "https://api.supabase.com", "Authorization"],
      ["Railway", "https://backboard.railway.com", "Authorization"], ["Eleven Labs", "https://api.elevenlabs.io", "xi-api-key"],
      ["Ollama", "https://ollama.com", "Authorization"], ["OpenRouter", "https://openrouter.ai", "Authorization"],
      ["Hugging Face", "https://huggingface.co", "Authorization"], ["Nous Research", "https://inference-api.nousresearch.com", "Authorization"],
      ["Anthropic", "https://api.anthropic.com", "x-api-key"], ["OpenAI", "https://api.openai.com", "Authorization"],
    ];
    for (const [name, origin, header] of cases) {
      const found = apiProviderFor(`${name} (Fixture project)`);
      expect(found?.origins[0], name).toBe(origin);
      expect(found?.header, name).toBe(header);
    }
    // "OpenRouter" must not be read as OpenAI, and an unknown name matches nothing.
    expect(apiProviderFor("Open Router key")?.origins).toEqual(["https://openrouter.ai"]);
    expect(apiProviderFor("Fixture Internal Service")).toBeUndefined();
    for (const provider of API_PROVIDERS) {
      expect(provider.origins.length).toBeGreaterThan(0);
      for (const origin of provider.origins) expect(new URL(origin).origin, origin).toBe(origin);
      expect(origin_is_https(provider.origins)).toBe(true);
    }
  });
});

function origin_is_https(origins: readonly string[]): boolean {
  return origins.every((origin) => origin.startsWith("https://"));
}
