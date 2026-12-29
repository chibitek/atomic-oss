// One write Nexus can never take must not sit at the head of the outbox for
// ever. On Dec 21, 2026 an 8.7 MB image was queued; as base64 it was far over
// the 1,000,000 bytes Nexus then read in one request, Nexus answered without
// the request id, the call timed out, and the write was retried 1,794 times
// (every 2 minutes), restarting the bridge each time. A write that keeps
// failing is now set aside after a bounded number of tries. Nexus has since
// been changed to take a file of up to 25 MiB in one request
// (chibitek/nexus#307), so that image is queued again; a file over the cap, or
// over the person's own media-size setting, is refused before it is queued.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { AppConfig } from "../config.ts";
import { NEXUS_MAX_WAIT_MS } from "./backoff.ts";
import { NexusUnavailableError, type NexusToolClient } from "./client.ts";
import { NexusMemory } from "./index.ts";
import { MAX_ATTEMPTS, NEXUS_FILE_MAX_BYTES, NexusOutbox, type OutboxItem } from "./outbox.ts";

const START = 1_800_000_000_000;
const BOT = { id: "bot-sample", name: "Sample Bot" };
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nexus-stuck-"));
  dirs.push(dir);
  return dir;
}

const timedOut = () => new NexusUnavailableError("Nexus did not answer tools/call in time", "timeout");

describe("a file too large for one Nexus call", () => {
  function memoryIn(dir: string, logs: string[], mediaMaxMb?: number): NexusMemory {
    const idle: NexusToolClient = { call: async () => ({ success: true }), close: async () => undefined };
    return new NexusMemory({
      dataDir: dir, config: () => ({ nexusMemory: mediaMaxMb ? { mediaMaxMb } : {} }) as AppConfig, mdm: () => ({ nexusMemoryAlways: false, hipaaManaged: false }),
      env: {}, platform: "darwin", clientFor: () => idle, log: (line) => logs.push(line),
    });
  }
  const queue = (memory: NexusMemory, dir: string, bytes: number, name = "shot.png") => {
    const shot = join(dir, name);
    writeFileSync(shot, Buffer.alloc(bytes, 7));
    return memory.queueFile({ bot: BOT, threadId: "t-1", path: shot, origin: "person" });
  };

  it("the cap is what Nexus accepts inside one request: 25 MiB", () => {
    // chibitek/nexus src/http/mcp-body.ts MCP_INLINE_FILE_MAX_BYTES.
    expect(NEXUS_FILE_MAX_BYTES).toBe(25 * 1024 * 1024);
  });

  it("queues the 8.7 MB image that used to be more than Nexus read", () => {
    const dir = tempDir();
    const memory = memoryIn(dir, []);
    expect(queue(memory, dir, 8_726_449)).toBe("queued");
    expect(memory.outbox.pending()).toMatchObject([{ tool: "files_write", attempts: 0 }]);
  });

  it("is refused before it is queued when it is over the person's media-size setting, with the reason in the log", () => {
    const dir = tempDir();
    const logs: string[] = [];
    const memory = memoryIn(dir, logs);
    // The setting is 10 MB unless the person changed it: well under the cap, and it still applies.
    expect(queue(memory, dir, 10 * 1024 * 1024 + 1)).toBe("too_large");
    expect(memory.outbox.pending()).toHaveLength(0);
    expect(readdirSync(join(dir, "nexus-outbox", "blobs"))).toHaveLength(0);
    expect(logs.join("\n")).toMatch(/shot\.png.*too large.*10485760 bytes/);
  });

  it("is refused over the cap even with the media-size setting at its highest", () => {
    const dir = tempDir();
    const memory = memoryIn(dir, [], 25);
    expect(queue(memory, dir, NEXUS_FILE_MAX_BYTES + 1)).toBe("too_large");
    expect(memory.outbox.pending()).toHaveLength(0);
  });

  it("is queued at the cap, and the whole request stays under what Nexus reads", () => {
    const dir = tempDir();
    const memory = memoryIn(dir, [], 25);
    const longName = `${"é".repeat(120)}.png`;
    writeFileSync(join(dir, longName), Buffer.alloc(NEXUS_FILE_MAX_BYTES, 7));

    expect(memory.queueFile({ bot: { ...BOT, name: "B".repeat(120) }, threadId: "t".repeat(64), path: join(dir, longName), origin: "person" })).toBe("queued");
    const [item] = memory.outbox.pending();
    const rest = Buffer.byteLength(JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "files_write", arguments: { ...item!.args, content_base64: "" } },
    }));
    // chibitek/nexus src/http/mcp-body.ts mcpBodyLimitBytes: the file as base64 plus 1,000,000 bytes for the rest of the call.
    const base64 = 4 * Math.ceil(NEXUS_FILE_MAX_BYTES / 3);
    expect(base64 + 1_000_000).toBe(35_952_536);
    expect(rest).toBeLessThan(1_000_000);
    expect(base64 + rest).toBeLessThan(35_952_536);
  });
});

describe("a queued write that keeps failing", () => {
  function clientFailing(poisonKey: string, sent: string[]): NexusToolClient {
    return {
      async call(_tool, args) {
        if (args.title === poisonKey) throw timedOut();
        sent.push(String(args.title));
        return { success: true };
      },
      async close() {},
    };
  }

  it("is set aside after MAX_ATTEMPTS tries, and the write behind it is sent in the same drain", async () => {
    let t = START;
    const outbox = new NexusOutbox(tempDir(), () => t);
    const sent: string[] = [];
    const client = clientFailing("poison", sent);
    outbox.enqueue({ key: "a", tool: "memory_write", args: { title: "poison" } });
    outbox.enqueue({ key: "b", tool: "memory_write", args: { title: "behind" } });

    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
      await outbox.drain(client);
      const head = outbox.pending()[0]!;
      expect(head.attempts).toBe(attempt);
      t = head.nextAttemptAt;
    }
    // One try short of the bound: still queued, still first, nothing set aside.
    expect(outbox.pending().map((item) => item.key)).toEqual(["a", "b"]);
    expect(outbox.failed()).toHaveLength(0);
    expect(sent).toEqual([]);

    expect(await outbox.drain(client)).toBe(1);
    expect(sent).toEqual(["behind"]);
    expect(outbox.pending()).toHaveLength(0);
    const [parked] = outbox.failed();
    expect(parked).toMatchObject({ key: "a", attempts: MAX_ATTEMPTS });
    expect(parked!.lastError).toMatch(new RegExp(`${MAX_ATTEMPTS} tries.*did not answer`));
    expect(outbox.status()).toMatchObject({ pending: 0, failed: 1 });
  });

  it("gets one more try when it is already far past the bound, then is set aside without holding the write behind it", async () => {
    const dir = tempDir();
    let t = START;
    const outbox = new NexusOutbox(dir, () => t);
    // The write as it sat on disk on Dec 23, 2026: 1,794 tries, the next one not yet due.
    const stuck: OutboxItem = {
      id: "000000001-stuck", key: "file:t:abc", tool: "files_write", args: { title: "poison", filename: "shot.png" }, blob: "000000001-stuck.bin",
      createdAt: START - 2 * 24 * 60 * 60_000, attempts: 1794, nextAttemptAt: START + 90_000,
      lastError: "Nexus did not answer in time (timeout): Nexus did not answer tools/call in time",
    };
    mkdirSync(join(dir, "items"), { recursive: true });
    writeFileSync(join(dir, "items", `${stuck.id}.json`), JSON.stringify(stuck));
    writeFileSync(join(dir, "blobs", stuck.blob!), Buffer.alloc(1024, 7));
    outbox.enqueue({ key: "b", tool: "memory_write", args: { title: "behind" } });
    const sent: string[] = [];
    const calls: string[] = [];
    const inner = clientFailing("poison", sent);
    const client: NexusToolClient = { call: (tool, args) => { calls.push(String(args.title)); return inner.call(tool, args); }, close: async () => undefined };

    expect(await outbox.drain(client)).toBe(1);
    expect(calls).toEqual(["behind"]);
    expect(outbox.pending().map((item) => item.key)).toEqual(["file:t:abc"]);

    t = START + 90_000;
    expect(await outbox.drain(client)).toBe(0);
    expect(calls).toEqual(["behind", "poison"]);
    expect(outbox.pending()).toHaveLength(0);
    expect(outbox.failed()).toMatchObject([{ key: "file:t:abc", attempts: 1795 }]);
    expect(outbox.failed()[0]!.lastError).toMatch(/1795 tries.*did not answer/);
    expect(readdirSync(join(dir, "blobs"))).toHaveLength(0);
  });

  it("keeps a write through a six hour outage, and sends everything when Nexus is back", async () => {
    let t = START;
    const outbox = new NexusOutbox(tempDir(), () => t);
    let up = false;
    const tried: string[] = [];
    const client: NexusToolClient = {
      async call(_tool, args) {
        tried.push(String(args.title));
        if (!up) throw new NexusUnavailableError("connect ECONNREFUSED", "unreachable");
        return { success: true };
      },
      async close() {},
    };
    outbox.enqueue({ key: "a", tool: "memory_write", args: { title: "first" } });
    outbox.enqueue({ key: "b", tool: "memory_write", args: { title: "second" } });

    while (t < START + 6 * 60 * 60_000) {
      await outbox.drain(client);
      t = outbox.pending()[0]!.nextAttemptAt;
    }
    expect(outbox.failed()).toHaveLength(0);
    expect(outbox.pending()).toHaveLength(2);
    // The drain still stops at the first failure: a down Nexus is not asked once per queued write.
    expect(tried).not.toContain("second");
    expect(outbox.pending()[0]!.attempts).toBeLessThan(MAX_ATTEMPTS);
    // Waits of 5 s, 30 s, then the shared cap between tries: the bound is reached only after this long.
    expect(5_000 + 30_000 + (MAX_ATTEMPTS - 3) * NEXUS_MAX_WAIT_MS).toBeGreaterThan(7.5 * 60 * 60_000);

    up = true;
    expect(await outbox.drain(client)).toBe(2);
    expect(outbox.pending()).toHaveLength(0);
  });
});
