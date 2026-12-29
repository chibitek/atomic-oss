// A refreshed sign-in replaces the Nexus client. The old one must let the
// calls already on it finish (2026-12-03: closing it at once failed every
// in-flight call and tripped the shared wait).
import { describe, expect, it } from "vitest";

import { retireNexusClient, retirable, type NexusToolClient } from "./client.ts";

function slowClient() {
  let release: (() => void) | undefined;
  const state = { closed: 0 };
  const client: NexusToolClient = {
    call: () => new Promise((resolve) => { release = () => resolve({ success: true }); }),
    close: async () => { state.closed += 1; },
  };
  return { client, state, finish: () => release?.() };
}

describe("retiring a replaced Nexus client", () => {
  it("lets an in-flight call finish, then closes", async () => {
    const slow = slowClient();
    const wrapped = retirable(slow.client);
    const pending = wrapped.call("memory_search", {});
    await retireNexusClient(wrapped);
    expect(slow.state.closed).toBe(0);
    slow.finish();
    await expect(pending).resolves.toEqual({ success: true });
    await Promise.resolve();
    expect(slow.state.closed).toBe(1);
  });

  it("closes at once when nothing is running", async () => {
    const slow = slowClient();
    await retireNexusClient(retirable(slow.client));
    expect(slow.state.closed).toBe(1);
  });

  it("a plain client without retire is just closed", async () => {
    const slow = slowClient();
    await retireNexusClient(slow.client);
    expect(slow.state.closed).toBe(1);
  });
});
