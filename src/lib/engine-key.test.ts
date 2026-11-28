import { describe, expect, it, vi } from "vitest";

import { initialKeyScope } from "@/components/EngineKeyPanel";
import {
  keyRoute, keySaved, keySettingsTarget, keyTestRequest, personalProviderFor, saveEngineKey, validateApiKey,
  type KeyAccount,
} from "./engine-key";

/** A stand-in for the OS secure store: entries by name, never read by the UI. */
function mockKeychain() {
  const entries = new Map<string, string>();
  const api = vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
    if (path === "/api/provider-accounts" && init?.method === "POST") return { instanceId: "ollamaCloud.personal1" };
    return {};
  });
  return {
    entries,
    api,
    deps: {
      setCredential: vi.fn(async (name: string, value: string) => {
        entries.set(name, value);
        return { ollamaCloud: { configured: true } } as never;
      }),
      setInstanceKey: vi.fn(async (instanceId: string, value: string) => { entries.set(`instanceKeys.${instanceId}`, value); }),
      api,
    },
  };
}

describe("where the Open button takes you", () => {
  it("goes to the tab that holds the key and focuses that provider's row", () => {
    expect(keySettingsTarget("ollamaCloud")).toEqual({ section: "engines", focus: "key:ollamaCloud" });
    expect(keySettingsTarget("mistral")).toEqual({ section: "connections", focus: "key:mistral" });
    expect(keySettingsTarget("openaiCompat")).toEqual({ section: "connections", focus: "key:openaiCompat" });
  });
});

describe("team vs personal key routing", () => {
  const personal: KeyAccount = { instanceId: "ollamaCloud.mine", displayName: "My Ollama", owner: "personal", keyConfigured: true };
  const company: KeyAccount = { instanceId: "ollamaCloud.team2", displayName: "Second team key", owner: "company", keyConfigured: true };

  it("sends a team key to the workspace entry and a personal key to a personal account", () => {
    expect(keyRoute({ scope: "team", section: "ollamaCloud", accounts: [personal] }))
      .toEqual({ scope: "team", section: "ollamaCloud", credential: "ollamaCloudApiKey" });
    expect(keyRoute({ scope: "personal", section: "ollamaCloud", accounts: [company, personal] }))
      .toEqual({ scope: "personal", provider: "ollamaCloud", instanceId: "ollamaCloud.mine", displayName: "My Ollama" });
    expect(keyRoute({ scope: "personal", section: "ollamaCloud", accounts: [company], providerLabel: "Ollama Cloud" }))
      .toEqual({ scope: "personal", provider: "ollamaCloud", instanceId: null, displayName: "Ollama Cloud (personal)" });
  });

  it("keeps a personal key for a non-Ollama compatible endpoint on the team entry", () => {
    expect(personalProviderFor("openaiCompat")).toBe("ollamaCloud");
    expect(personalProviderFor("openaiCompat", "https://ollama.com/v1")).toBe("ollamaCloud");
    expect(personalProviderFor("openaiCompat", "https://api.openai.com/v1")).toBeNull();
    expect(keyRoute({ scope: "personal", section: "openaiCompat", accounts: [], compatUrl: "https://api.groq.com/openai/v1" }).scope).toBe("team");
  });

  it("starts on the engine's own owner", () => {
    expect(initialKeyScope({ owner: "personal" }, true)).toBe("personal");
    expect(initialKeyScope({ owner: "company" }, true)).toBe("team");
    expect(initialKeyScope({}, true)).toBe("team");
    expect(initialKeyScope({ owner: "personal" }, false)).toBe("team");
  });

  it("saves and loads each scope from its own secure-store entry", async () => {
    const chain = mockKeychain();
    const team = keyRoute({ scope: "team", section: "ollamaCloud", accounts: [] });
    await saveEngineKey(team, "team-secret-123", chain.deps);
    expect(chain.entries.get("ollamaCloudApiKey")).toBe("team-secret-123");

    const fresh = keyRoute({ scope: "personal", section: "ollamaCloud", accounts: [] });
    const created = await saveEngineKey(fresh, "personal-secret-456", chain.deps);
    expect(created.instanceId).toBe("ollamaCloud.personal1");
    // the account is created Personal and the key never rides in that request
    const body = JSON.parse(chain.api.mock.calls[0]![1]!.body!);
    expect(body).toEqual({ provider: "ollamaCloud", displayName: "API (personal)", owner: "personal" });
    expect(chain.entries.get("instanceKeys.ollamaCloud.personal1")).toBe("personal-secret-456");
    // the team entry is untouched by the personal save
    expect(chain.entries.get("ollamaCloudApiKey")).toBe("team-secret-123");

    expect(keySaved(team, { ollamaCloud: { configured: true } } as never, [])).toBe(true);
    expect(keySaved(team, { ollamaCloud: { configured: false } } as never, [])).toBe(false);
    const existing = keyRoute({ scope: "personal", section: "ollamaCloud", accounts: [personal] });
    expect(keySaved(existing, null, [personal])).toBe(true);
    expect(keySaved(fresh, null, [])).toBe(false);
  });

  it("without the desktop store, keys go to the server API", async () => {
    const api = vi.fn(async () => ({}));
    await saveEngineKey(keyRoute({ scope: "team", section: "mistral", accounts: [] }), "mistral-key-1", { api });
    expect(api).toHaveBeenCalledWith("/api/config", { method: "PUT", body: JSON.stringify({ mistral: { key: "mistral-key-1" } }) });
    await saveEngineKey({ scope: "personal", provider: "mistral", instanceId: "mistral.mine", displayName: "Me" }, "mistral-key-2", { api });
    expect(api).toHaveBeenLastCalledWith("/api/provider-accounts/mistral.mine/key", { method: "PUT", body: JSON.stringify({ key: "mistral-key-2" }) });
  });

  it("tests the key on the route that will use it", () => {
    expect(keyTestRequest({ scope: "team", section: "ollamaCloud", credential: "ollamaCloudApiKey" }, "ollamaCloud", ""))
      .toEqual({ path: "/api/keys/test", body: { provider: "ollamaCloud" } });
    expect(keyTestRequest({ scope: "personal", provider: "ollamaCloud", instanceId: "a.b", displayName: "x" }, "ollamaCloud", "draft-key"))
      .toEqual({ path: "/api/provider-accounts/a.b/test", body: { key: "draft-key" } });
    expect(keyTestRequest({ scope: "personal", provider: "ollamaCloud", instanceId: null, displayName: "x" }, "openaiCompat", "draft-key"))
      .toEqual({ path: "/api/keys/test", body: { provider: "ollamaCloud", key: "draft-key" } });
  });
});

describe("key validation", () => {
  it("drops a pasted Bearer prefix and refuses keys that cannot be right", () => {
    expect(validateApiKey("  Bearer abcdefgh12345 ")).toEqual({ ok: true, key: "abcdefgh12345" });
    expect(validateApiKey("")).toEqual({ ok: false, reason: "empty" });
    expect(validateApiKey("abc def ghijkl")).toEqual({ ok: false, reason: "spaces" });
    expect(validateApiKey("short")).toEqual({ ok: false, reason: "short" });
    expect(validateApiKey("x".repeat(513))).toEqual({ ok: false, reason: "long" });
  });
});
