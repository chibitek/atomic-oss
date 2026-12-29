// A turn waits up to 2.5 seconds for its Nexus read-back. While Nexus is slow
// or failing, the turns right behind a failed read must not each wait out the
// same 2.5 seconds: the read is skipped for a minute, or until any Nexus call
// succeeds. A bridge that was only still connecting is read again as soon as
// it is connected (readback-cold-bridge.test.ts keeps that promise end to end).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { AppConfig } from "../config.ts";
import { READ_PAUSE_MS, UnavailableBackoff } from "./backoff.ts";
import { NexusConnectingError, NexusUnavailableError, type NexusToolClient } from "./client.ts";
import { NexusMemory } from "./index.ts";

const START = 1_800_000_000_000;
const BOT = { id: "bot-sample", name: "Sample Bot" };
const MEMORIES = { success: true, memories: [{ id: "m-1", title: "Shipped the Nexus fix", result: "Merged and deployed", source: { surface: "atomic-mac", at: "2026-12-10T12:00:00Z" } }] };

let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function harness(fail: () => Error | null, extra: Partial<NexusToolClient> = {}) {
  dir = mkdtempSync(join(tmpdir(), "nexus-readback-pause-"));
  const clock = { t: START };
  const calls: string[] = [];
  const client: NexusToolClient = {
    async call(tool) {
      calls.push(tool);
      const error = fail();
      if (error) throw error;
      return tool === "memory_list" ? MEMORIES : { success: true, files: [], results: [] };
    },
    close: async () => undefined,
    ...extra,
  };
  const memory = new NexusMemory({
    dataDir: dir, config: () => ({}) as AppConfig, mdm: () => ({ nexusMemoryAlways: false, hipaaManaged: false }),
    env: {}, platform: "darwin", clientFor: () => client, now: () => clock.t, log: () => undefined,
    retry: { random: () => 0, sleep: async () => undefined },
  });
  return { memory, calls, clock };
}

describe("read-back after a failed read", () => {
  it("does not call Nexus again for the next turns inside the pause, then tries again", async () => {
    let down = true;
    const { memory, calls, clock } = harness(() => (down ? new NexusUnavailableError("Nexus did not answer memory_list in time", "timeout") : null));

    expect(await memory.readBack({ bot: BOT, threadId: "t-1", query: "" })).toBe("");
    const afterFirst = calls.length;
    expect(afterFirst).toBeGreaterThan(0);

    // 20 s later the shared 15 s outage wait has run out, so nothing but the
    // read pause stands between this turn and another 2.5 s wait.
    clock.t += 20_000;
    expect(await memory.readBack({ bot: BOT, threadId: "t-2", query: "" })).toBe("");
    expect(await memory.readBack({ bot: BOT, threadId: "t-1", query: "" })).toBe("");
    expect(calls).toHaveLength(afterFirst);

    // After the pause the read is tried again, and works once Nexus does.
    clock.t = START + READ_PAUSE_MS + 20_000;
    down = false;
    expect(await memory.readBack({ bot: BOT, threadId: "t-2", query: "" })).toContain("Shipped the Nexus fix");
    expect(calls.length).toBeGreaterThan(afterFirst);
  });

  it("reads again at once when any Nexus call has succeeded since", async () => {
    let down = true;
    const { memory, calls, clock } = harness(() => (down ? new NexusUnavailableError("Nexus did not answer memory_list in time", "timeout") : null));
    expect(await memory.readBack({ bot: BOT, threadId: "t-1", query: "" })).toBe("");

    clock.t += 20_000;
    down = false;
    await memory.recall({ bot: BOT, query: "nexus fix" });
    const before = calls.length;
    expect(await memory.readBack({ bot: BOT, threadId: "t-2", query: "" })).toContain("Shipped the Nexus fix");
    expect(calls.length).toBeGreaterThan(before);
  });

  it("skips the read while a bridge is still connecting, and reads as soon as it is connected", async () => {
    let connecting = true;
    let connected = (): void => undefined;
    const handshake = new Promise<void>((done) => { connected = done; });
    const { memory, calls } = harness(
      () => (connecting ? new NexusConnectingError("Nexus is still connecting; not waiting longer for this call") : null),
      { settle: () => handshake },
    );

    expect(await memory.readBack({ bot: BOT, threadId: "t-1", query: "" })).toBe("");
    const afterFirst = calls.length;
    // The next turn arrives while the bridge is still starting: no second wait.
    expect(await memory.readBack({ bot: BOT, threadId: "t-2", query: "" })).toBe("");
    expect(calls).toHaveLength(afterFirst);

    connecting = false;
    connected();
    await handshake;
    await new Promise((done) => setImmediate(done));
    expect(await memory.readBack({ bot: BOT, threadId: "t-2", query: "" })).toContain("Shipped the Nexus fix");
  });
});

describe("UnavailableBackoff read pause", () => {
  it("pauses reads without starting an outage wait, and a success ends it", () => {
    const backoff = new UnavailableBackoff();
    expect(backoff.readsPausedMs(START)).toBe(0);
    backoff.pauseReads(START);
    expect(backoff.readsPausedMs(START + 1_000)).toBe(READ_PAUSE_MS - 1_000);
    // Writes and a bot's own recall are not held: this is not an outage.
    expect(backoff.remainingMs(START + 1_000)).toBe(0);
    backoff.succeeded();
    expect(backoff.readsPausedMs(START + 1_000)).toBe(0);
  });

  it("also covers an outage wait, so a read never goes out while calls are being refused", () => {
    const backoff = new UnavailableBackoff();
    backoff.failed(START);
    expect(backoff.readsPausedMs(START + 1_000)).toBe(14_000);
  });
});
