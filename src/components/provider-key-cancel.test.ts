// Cancelling the desktop app's native key confirmation changes nothing: no
// keyless account is left behind, and no "[elevation-cancelled]" text shows.
import { afterEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as Array<{ path: string; method: string }>);
vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  api: vi.fn(async (path: string, init?: { method?: string }) => {
    calls.push({ path, method: init?.method ?? "GET" });
    return path === "/api/provider-accounts" ? { instanceId: "openai-compat-new" } : {};
  }),
}));

import { addProviderAccount } from "./ProviderAccounts";
import { saveErrorText } from "./AvatarImageGenerator";

const CANCELLED = new Error("Error invoking remote method 'instance-key:set': ElevationCancelledError: Cancelled. Nothing was changed. [elevation-cancelled]");
const provider = { id: "openrouter", kind: "apiKey" as const };

afterEach(() => { calls.length = 0; vi.unstubAllGlobals(); });

describe("adding an account when the key confirmation is cancelled", () => {
  it("removes the new account again and passes the cancel on", async () => {
    vi.stubGlobal("window", { ogb: { setInstanceKey: vi.fn(async () => { throw CANCELLED; }) } });
    await expect(addProviderAccount(provider, "Work", "sk-test", "company")).rejects.toBe(CANCELLED);
    expect(calls).toEqual([
      { path: "/api/provider-accounts", method: "POST" },
      { path: "/api/provider-accounts/openai-compat-new", method: "DELETE" },
    ]);
  });

  it("removes the new account when sealing the key fails for another reason", async () => {
    const failure = new Error("Could not seal the key");
    vi.stubGlobal("window", { ogb: { setInstanceKey: vi.fn(async () => { throw failure; }) } });
    await expect(addProviderAccount(provider, "Work", "sk-test")).rejects.toBe(failure);
    expect(calls.map((call) => call.method)).toEqual(["POST", "DELETE"]);
  });

  it("keeps the account when the key is confirmed and sealed", async () => {
    const setInstanceKey = vi.fn(async () => ({}));
    vi.stubGlobal("window", { ogb: { setInstanceKey } });
    await expect(addProviderAccount(provider, "Work", "sk-test", "personal")).resolves.toEqual({ instanceId: "openai-compat-new" });
    expect(setInstanceKey).toHaveBeenCalledWith("openai-compat-new", "sk-test");
    expect(calls.map((call) => call.method)).toEqual(["POST"]);
  });

  it("sends the key to the server, and never deletes, outside the desktop app", async () => {
    vi.stubGlobal("window", {});
    await addProviderAccount(provider, "Work", "sk-test");
    expect(calls).toEqual([{ path: "/api/provider-accounts", method: "POST" }]);
  });
});

describe("avatar image key save errors", () => {
  it("shows nothing when the key confirmation is cancelled", () => {
    expect(saveErrorText(CANCELLED)).toBeNull();
  });

  it("still shows a real failure", () => {
    expect(saveErrorText(new Error("Use a model ID of at most 200 characters"))).toBe("Use a model ID of at most 200 characters");
  });
});
