// A refused sign-in is not a Nexus outage: refresh the Chibitek sign-in and
// retry at once; only a refresh that brings nothing new waits like an outage.
import { describe, expect, it } from "vitest";

import { guardNexusClient, UnavailableBackoff } from "./backoff.ts";
import { NexusAuthError, NexusInitializeError, NexusUnavailableError, type NexusToolClient } from "./client.ts";

const NOW = 1_800_000_000_000;

function scripted(outcomes: Array<Error | Record<string, unknown>>): NexusToolClient & { calls: number } {
  const client = {
    calls: 0,
    async call() {
      const next = outcomes[client.calls++];
      if (!next) throw new Error("no more outcomes");
      if (next instanceof Error) throw next;
      return next;
    },
    async close() {},
  };
  return client;
}

describe("guardNexusClient and a refused sign-in", () => {
  it("refreshes and retries at once on the client the new token built, with no wait", async () => {
    const backoff = new UnavailableBackoff();
    const refused = scripted([new NexusAuthError("Nexus answered HTTP 401")]);
    const fresh = scripted([{ success: true, id: "m-1" }]);
    let current: NexusToolClient = refused;
    let refreshes = 0;
    const logs: string[] = [];
    const guarded = guardNexusClient(() => current, backoff, () => NOW, (line) => logs.push(line), {
      refresh: async () => { refreshes += 1; current = fresh; return true; },
    });
    await expect(guarded.call("memory_write", {})).resolves.toEqual({ success: true, id: "m-1" });
    expect(refreshes).toBe(1);
    expect(fresh.calls).toBe(1);
    expect(backoff.remainingMs(NOW)).toBe(0);
    expect(logs.join("\n")).toContain("refreshed the Chibitek sign-in");
  });

  it("waits like an outage only when the refresh brings nothing new", async () => {
    const backoff = new UnavailableBackoff();
    const client = scripted([new NexusAuthError("Unauthorized")]);
    const guarded = guardNexusClient(client, backoff, () => NOW, () => {}, { refresh: async () => false });
    await expect(guarded.call("memory_list", {})).rejects.toBeInstanceOf(NexusAuthError);
    expect(client.calls).toBe(1);
    expect(backoff.remainingMs(NOW)).toBe(60_000);
    // The wait holds: the refused token is not sent again every call.
    await expect(guarded.call("memory_list", {})).rejects.toThrow(/waiting before trying Nexus again/);
    expect(client.calls).toBe(1);
  });

  it("without a way to refresh, a refused sign-in still waits instead of retrying", async () => {
    const backoff = new UnavailableBackoff();
    const guarded = guardNexusClient(scripted([new NexusAuthError("Unauthorized")]), backoff, () => NOW, () => {});
    await expect(guarded.call("memory_list", {})).rejects.toBeInstanceOf(NexusAuthError);
    expect(backoff.remainingMs(NOW)).toBe(60_000);
  });

  it("a refused sign-in during the initialize retry is refreshed too", async () => {
    const backoff = new UnavailableBackoff();
    const client = scripted([new NexusInitializeError("handshake"), new NexusAuthError("Unauthorized"), { success: true }]);
    let refreshes = 0;
    const guarded = guardNexusClient(client, backoff, () => NOW, () => {}, { refresh: async () => { refreshes += 1; return true; } });
    await expect(guarded.call("memory_list", {})).resolves.toEqual({ success: true });
    expect(refreshes).toBe(1);
    expect(client.calls).toBe(3);
  });

  it("an outage still trips the 1, 5, 15, 30 minute wait", async () => {
    const backoff = new UnavailableBackoff();
    const guarded = guardNexusClient(scripted([new NexusUnavailableError("fetch failed")]), backoff, () => NOW, () => {}, { refresh: async () => true });
    await expect(guarded.call("memory_list", {})).rejects.toBeInstanceOf(NexusUnavailableError);
    expect(backoff.remainingMs(NOW)).toBe(60_000);
  });
});
