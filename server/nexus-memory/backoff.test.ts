// A refused sign-in is not a Nexus outage: refresh the Chibitek sign-in and
// retry at once; only a refresh that brings nothing new waits like an outage.
import { describe, expect, it } from "vitest";

import { guardNexusClient, NEXUS_MAX_WAIT_MS, UnavailableBackoff } from "./backoff.ts";
import { NexusAuthError, NexusClientClosedError, NexusConnectingError, NexusInitializeError, NexusRejectedError, NexusUnavailableError, type NexusToolClient } from "./client.ts";

const NOW = 1_800_000_000_000;
const FAST = { sleep: async () => undefined, random: () => 0 };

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
    const guarded = guardNexusClient(client, backoff, () => NOW, () => {}, { refresh: async () => false }, FAST);
    await expect(guarded.call("memory_list", {})).rejects.toBeInstanceOf(NexusAuthError);
    expect(client.calls).toBe(1);
    expect(backoff.remainingMs(NOW)).toBe(15_000);
    // The wait holds: the refused token is not sent again every call.
    await expect(guarded.call("memory_list", {})).rejects.toThrow(/waiting before trying Nexus again/);
    expect(client.calls).toBe(1);
  });

  it("without a way to refresh, a refused sign-in still waits instead of retrying", async () => {
    const backoff = new UnavailableBackoff();
    const guarded = guardNexusClient(scripted([new NexusAuthError("Unauthorized")]), backoff, () => NOW, () => {}, undefined, FAST);
    await expect(guarded.call("memory_list", {})).rejects.toBeInstanceOf(NexusAuthError);
    expect(backoff.remainingMs(NOW)).toBe(15_000);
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

  it("an outage that a retry cannot fix trips the 15 second wait", async () => {
    const backoff = new UnavailableBackoff();
    const client = scripted([new NexusUnavailableError("fetch failed"), new NexusUnavailableError("fetch failed")]);
    const guarded = guardNexusClient(client, backoff, () => NOW, () => {}, { refresh: async () => true }, FAST);
    await expect(guarded.call("memory_list", {})).rejects.toBeInstanceOf(NexusUnavailableError);
    expect(client.calls).toBe(2);
    expect(backoff.remainingMs(NOW)).toBe(15_000);
  });
});

// Seen 2026-12-03: one dropped bridge failed 3 (then 6) calls at once, and each
// counted as its own failure, so one blip became a 15 then 30 minute wait.
describe("one outage counts once, however many calls it caught", () => {
  /** A client whose every call fails like the bridge did: initialize twice. */
  function droppedBridge(): NexusToolClient {
    return {
      async call() {
        await Promise.resolve();
        throw new NexusInitializeError("Nexus did not answer initialize in time");
      },
      async close() {},
    };
  }

  it.each([3, 6])("%i calls failing together wait 15 seconds, not longer", async (callers) => {
    const backoff = new UnavailableBackoff();
    const guarded = guardNexusClient(droppedBridge(), backoff, () => NOW, () => {}, undefined, FAST);
    const results = await Promise.allSettled(Array.from({ length: callers }, () => guarded.call("memory_search", { query: "x" })));
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    expect(backoff.remainingMs(NOW)).toBe(15_000);
  });

  it("a call that starts after the wait and fails again still steps up to 30 seconds", async () => {
    const backoff = new UnavailableBackoff();
    let t = NOW;
    const guarded = guardNexusClient(droppedBridge(), backoff, () => t, () => {}, undefined, FAST);
    await Promise.allSettled([guarded.call("memory_search", {}), guarded.call("memory_search", {})]);
    expect(backoff.remainingMs(t)).toBe(15_000);
    t += 16_000;
    await expect(guarded.call("memory_search", {})).rejects.toBeInstanceOf(NexusInitializeError);
    expect(backoff.remainingMs(t)).toBe(30_000);
  });

  it("a call in flight across a counted failure adds nothing", () => {
    const backoff = new UnavailableBackoff();
    backoff.failed(NOW + 1_000, NOW);
    backoff.failed(NOW + 20_000, NOW);
    backoff.failed(NOW + 20_000, NOW + 500);
    // One counted failure at NOW + 1 s: 15 s wait, ending at NOW + 16 s. The
    // two calls that began before it added nothing (a second count would end later).
    expect(backoff.remainingMs(NOW + 10_000)).toBe(6_000);
    expect(backoff.remainingMs(NOW + 20_000)).toBe(0);
  });

  it("Atomic closing its own bridge mid-call starts no wait", async () => {
    const backoff = new UnavailableBackoff();
    const guarded = guardNexusClient(scripted([new NexusClientClosedError("Nexus bridge closed")]), backoff, () => NOW, () => {}, undefined, FAST);
    await expect(guarded.call("memory_search", {})).rejects.toBeInstanceOf(NexusClientClosedError);
    expect(backoff.remainingMs(NOW)).toBe(0);
  });

  it("logs why initialize failed", async () => {
    const logs: string[] = [];
    const guarded = guardNexusClient(droppedBridge(), new UnavailableBackoff(), () => NOW, (line) => logs.push(line), undefined, FAST);
    await expect(guarded.call("memory_search", {})).rejects.toBeInstanceOf(NexusInitializeError);
    expect(logs.join("\n")).toContain("did not answer initialize in time");
  });
});

describe("one retry with jitter before Nexus is called unavailable", () => {
  it("retries a read that failed with an outage once, after a jittered pause, and then succeeds without a wait", async () => {
    const backoff = new UnavailableBackoff();
    const client = scripted([new NexusUnavailableError("fetch failed"), { memories: [] }]);
    const pauses: number[] = [];
    const guarded = guardNexusClient(client, backoff, () => NOW, () => {}, undefined, { sleep: async (ms) => { pauses.push(ms); }, random: () => 0.5 });
    await expect(guarded.call("memory_list", {})).resolves.toEqual({ memories: [] });
    expect(client.calls).toBe(2);
    expect(pauses).toEqual([250 + 250]);
    expect(backoff.remainingMs(NOW)).toBe(0);
  });

  it("the pause is jittered between 250 and 750 ms", async () => {
    const pauses: number[] = [];
    for (const random of [0, 0.999]) {
      const guarded = guardNexusClient(scripted([new NexusInitializeError("x"), {}]), new UnavailableBackoff(), () => NOW, () => {}, undefined, { sleep: async (ms) => { pauses.push(ms); }, random: () => random });
      await guarded.call("memory_list", {});
    }
    expect(pauses[0]).toBe(250);
    expect(pauses[1]).toBeGreaterThanOrEqual(250);
    expect(pauses[1]).toBeLessThan(750);
  });

  it("never repeats a write that may have reached Nexus", async () => {
    const backoff = new UnavailableBackoff();
    const client = scripted([new NexusUnavailableError("Nexus did not answer tools/call in time"), { success: true }]);
    const guarded = guardNexusClient(client, backoff, () => NOW, () => {}, undefined, FAST);
    await expect(guarded.call("memory_write", {})).rejects.toBeInstanceOf(NexusUnavailableError);
    expect(client.calls).toBe(1);
    expect(backoff.remainingMs(NOW)).toBe(15_000);
  });

  it("repeats a write whose handshake failed, since nothing was sent", async () => {
    const client = scripted([new NexusInitializeError("Nexus did not answer initialize in time"), { success: true }]);
    const guarded = guardNexusClient(client, new UnavailableBackoff(), () => NOW, () => {}, undefined, FAST);
    await expect(guarded.call("memory_write", {})).resolves.toEqual({ success: true });
    expect(client.calls).toBe(2);
  });

  it("a caller that stopped waiting for a slow start is not an outage: no retry, no wait", async () => {
    const backoff = new UnavailableBackoff();
    const client = scripted([new NexusConnectingError("Nexus is still connecting; not waiting longer for this call")]);
    const guarded = guardNexusClient(client, backoff, () => NOW, () => {}, undefined, FAST);
    await expect(guarded.call("memory_list", {})).rejects.toBeInstanceOf(NexusConnectingError);
    expect(client.calls).toBe(1);
    expect(backoff.remainingMs(NOW)).toBe(0);
  });

  it("a final refusal from Nexus is neither retried nor waited on", async () => {
    const backoff = new UnavailableBackoff();
    const client = scripted([new NexusRejectedError("kind must be document")]);
    const guarded = guardNexusClient(client, backoff, () => NOW, () => {}, undefined, FAST);
    await expect(guarded.call("memory_list", {})).rejects.toBeInstanceOf(NexusRejectedError);
    expect(client.calls).toBe(1);
    expect(backoff.remainingMs(NOW)).toBe(0);
  });
});

describe("the wait is capped at two minutes", () => {
  it("climbs 15 s, 30 s, 1 min, 2 min and stays there, however long the outage lasts", () => {
    const backoff = new UnavailableBackoff();
    let t = NOW;
    const seen: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      backoff.failed(t, t);
      seen.push(backoff.remainingMs(t));
      t += seen[seen.length - 1]! + 1;
    }
    expect(seen.slice(0, 5)).toEqual([15_000, 30_000, 60_000, 120_000, 120_000]);
    expect(Math.max(...seen)).toBe(NEXUS_MAX_WAIT_MS);
    expect(NEXUS_MAX_WAIT_MS).toBeLessThanOrEqual(120_000);
  });

  it("jitter only shortens a wait (by at most 20%), so the cap holds", () => {
    for (const random of [0, 0.5, 1]) {
      const backoff = new UnavailableBackoff(() => random);
      let t = NOW;
      for (let i = 0; i < 10; i += 1) {
        backoff.failed(t, t);
        expect(backoff.remainingMs(t)).toBeLessThanOrEqual(120_000);
        expect(backoff.remainingMs(t)).toBeGreaterThanOrEqual(12_000);
        t += 130_000;
      }
    }
  });

  it("a recovery clears the wait at once", () => {
    const backoff = new UnavailableBackoff();
    backoff.failed(NOW);
    backoff.succeeded();
    expect(backoff.remainingMs(NOW)).toBe(0);
  });
});
