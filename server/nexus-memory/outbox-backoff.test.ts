// The outbox must not out-wait the shared Nexus breaker. The breaker caps its
// wait at 2 minutes (Dec 11, 2026), but each queued write kept its own climb to
// 30 minutes, and a call the breaker refused without contacting Nexus still
// counted as a failed send. After a 20 minute outage a queued memory sat for
// about half an hour more once Nexus was back.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { guardNexusClient, NEXUS_MAX_WAIT_MS, UnavailableBackoff } from "./backoff.ts";
import { NexusRejectedError, NexusUnavailableError, type NexusToolClient } from "./client.ts";
import { NexusOutbox } from "./outbox.ts";

const START = 1_800_000_000_000;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function outboxAt(now: () => number): NexusOutbox {
  const dir = mkdtempSync(join(tmpdir(), "nexus-outbox-backoff-"));
  dirs.push(dir);
  return new NexusOutbox(dir, now);
}

describe("NexusOutbox retry wait", () => {
  it("resends within the shared 2 minute cap once Nexus is back after a long outage", async () => {
    let t = START;
    const now = () => t;
    const outbox = outboxAt(now);
    const backoff = new UnavailableBackoff();
    let up = false;
    const sent: number[] = [];
    const raw: NexusToolClient = {
      async call() {
        if (!up) throw new NexusUnavailableError("connect ECONNREFUSED", "unreachable");
        sent.push(t);
        return { success: true };
      },
      async close() {},
    };
    const client = guardNexusClient(raw, backoff, now, () => undefined, undefined, { sleep: async () => undefined, random: () => 0 });
    expect(outbox.enqueue({ key: "outcome-1", tool: "memory_write", args: { content: "remember this" } })).toBe(true);

    // The scheduler (NexusMemory.kick): wake when the next item is due, but
    // never before the breaker allows a call.
    const upAt = START + 20 * 60_000;
    for (let step = 0; step < 50 && sent.length === 0; step++) {
      await outbox.drain(client);
      if (outbox.pending().length === 0) break;
      const due = outbox.nextDueAt()!;
      t = Math.max(due, t + backoff.remainingMs(t), t + 1);
      if (t >= upAt) up = true;
    }

    expect(sent).toHaveLength(1);
    expect(sent[0]! - upAt).toBeLessThanOrEqual(NEXUS_MAX_WAIT_MS);
  });

  it("still parks a write Nexus rejected instead of retrying it", async () => {
    let t = START;
    const outbox = outboxAt(() => t);
    outbox.enqueue({ key: "bad", tool: "memory_write", args: { content: "x" } });
    const client: NexusToolClient = {
      async call() { throw new NexusRejectedError("invalid scope"); },
      async close() {},
    };
    await outbox.drain(client);
    t += 1;
    expect(outbox.pending()).toHaveLength(0);
    expect(outbox.failed()).toHaveLength(1);
  });
});
