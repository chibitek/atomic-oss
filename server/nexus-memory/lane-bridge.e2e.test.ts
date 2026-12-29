// The two lanes against Atomic's real bundled mcp-remote bridge
// (resources/mcp-remote/proxy.js) and a local MCP server over plain HTTP.
//
// What was wrong on Dec 23, 2026 is pinned here, not assumed: the bridge reads
// at most 10 MiB in one line of its stdin, an 8.7 MB file is an 11.6 MB line,
// and a longer line ends the bridge and every call on it. The same file goes
// through on the bulk lane, whose bridge is started to read a longer line,
// while a second bridge keeps answering everything else.
import { existsSync, mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { StdioMcpSpec } from "../contracts.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { nexusClientFor, NexusUnavailableError, type NexusToolClient } from "./client.ts";
import { NexusLanes } from "./lane-clients.ts";
import { NEXUS_FILE_MAX_BYTES } from "./outbox.ts";

const BRIDGE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "resources", "mcp-remote", "proxy.js");
const base64Length = (bytes: number) => 4 * Math.ceil(bytes / 3);
/** The file that was stuck in the outbox, as it travels: 11,635,268 bytes of base64. */
const STUCK_FILE_BASE64 = "A".repeat(base64Length(8_726_449));

interface FakeNexus {
  server: Server;
  url: string;
  /** How many times a bridge has said hello. One bridge does it more than
   * once (for itself, then for its caller), so tests compare with what the
   * first bridge needed. */
  handshakes: () => number;
}

/** An MCP server over plain HTTP with no sign-in. `holdUploads`: a files_write
 * is read in full and never answered. */
function fakeNexus(options: { holdUploads?: boolean } = {}): Promise<FakeNexus> {
  let handshakes = 0;
  const server = createServer((req, res) => {
    if (req.method !== "POST") {
      res.writeHead(req.url?.startsWith("/.well-known") ? 404 : 405).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: number; method?: string; params?: { name?: string; protocolVersion?: string; arguments?: { content_base64?: string } } };
      if (message.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const answer = (body: Record<string, unknown>) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...body }));
      };
      if (message.method === "initialize") {
        handshakes += 1;
        return answer({ result: { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake-nexus", version: "1" } } });
      }
      if (message.method === "ping") return answer({ result: {} });
      if (message.method !== "tools/call") return answer({ error: { code: -32601, message: "Method not found" } });
      const tool = message.params?.name;
      if (tool === "files_write" && options.holdUploads) return;
      const received = message.params?.arguments?.content_base64?.length ?? 0;
      return answer({ result: { content: [{ type: "text", text: JSON.stringify({ success: true, tool, received }) }] } });
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, handshakes: () => handshakes });
  }));
}

describe.skipIf(!existsSync(BRIDGE))("the Nexus lanes on the bundled mcp-remote bridge", () => {
  let scratch: string;
  let nexus: FakeNexus | undefined;
  const closers: Array<() => Promise<unknown>> = [];

  beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), "nexus-lane-bridge-")); });
  afterEach(async () => {
    for (const close of closers.splice(0)) await close().catch(() => undefined);
    nexus?.server.closeAllConnections();
    nexus?.server.close();
    nexus = undefined;
    await removeTempDir(scratch);
  });

  /** The bundled bridge as Atomic starts it, with its sign-in files kept in a
   * throwaway folder: nothing of the person's own is read or written. */
  const spec = (url: string): StdioMcpSpec => ({
    command: process.execPath,
    args: [BRIDGE, url, "--allow-http"],
    env: { HOME: scratch, MCP_REMOTE_CONFIG_DIR: join(scratch, ".mcp-auth") },
  });

  function lanesOn(url: string) {
    const logs: string[] = [];
    const lanes = new NexusLanes({ spec: () => spec(url), now: Date.now, log: (line) => logs.push(line), retry: { random: () => 0, sleep: async () => undefined } });
    closers.push(() => lanes.close());
    return { lanes, client: lanes.client()!, logs };
  }

  it("a bridge started as before ends on the 8.7 MB file, and the call beside it fails with it", async () => {
    nexus = await fakeNexus();
    const client: NexusToolClient = nexusClientFor(spec(nexus.url))!;
    closers.push(() => client.close());
    expect(await client.call("memory_search", { query: "q" }, 15_000)).toMatchObject({ success: true });

    const [upload, beside] = await Promise.allSettled([
      client.call("files_write", { filename: "shot.png", content_base64: STUCK_FILE_BASE64 }, 15_000),
      client.call("memory_list", { scope: "all" }, 15_000),
    ]);
    for (const outcome of [upload, beside]) {
      expect(outcome.status).toBe("rejected");
      const error = (outcome as PromiseRejectedResult).reason as NexusUnavailableError;
      expect(error).toBeInstanceOf(NexusUnavailableError);
      expect(error.kind).toBe("bridge");
      expect(error.message).toMatch(/bridge stopped/);
    }
  }, 60_000);

  it("the same file is saved on the bulk lane, and so is the largest file Nexus takes", async () => {
    nexus = await fakeNexus();
    const { client, logs } = lanesOn(nexus.url);
    expect(await client.call("memory_search", { query: "q" }, 15_000)).toMatchObject({ success: true });
    const oneBridge = nexus.handshakes();

    expect(await client.call("files_write", { filename: "shot.png", content_base64: STUCK_FILE_BASE64 })).toMatchObject({ success: true, received: 11_635_268 });
    // Its own bridge, beside the first: two are connected to the same server at once.
    expect(nexus.handshakes()).toBe(2 * oneBridge);
    const largest = "A".repeat(base64Length(NEXUS_FILE_MAX_BYTES));
    expect(await client.call("files_write", { filename: "largest.bin", content_base64: largest })).toMatchObject({ success: true, received: 34_952_536 });

    expect(await client.call("memory_list", { scope: "all" }, 15_000)).toMatchObject({ success: true });
    expect(nexus.handshakes()).toBe(2 * oneBridge);
    expect(logs.join("\n")).toMatch(/file transfers: bridge started/);
    expect(logs.join("\n")).not.toMatch(/bridge stopped/);
  }, 90_000);

  it("an upload Nexus never answers holds up nothing else, and only the file-transfer bridge is restarted", async () => {
    nexus = await fakeNexus({ holdUploads: true });
    const { client, lanes, logs } = lanesOn(nexus.url);
    expect(await client.call("memory_search", { query: "q" }, 15_000)).toMatchObject({ success: true });
    const oneBridge = nexus.handshakes();

    const upload = client.call("files_write", { filename: "shot.png", content_base64: STUCK_FILE_BASE64 }, 4_000).catch((error: unknown) => error);
    for (const tool of ["memory_search", "memory_list", "about_me_get", "relay_inbox"]) {
      const asked = performance.now();
      expect(await client.call(tool, {}, 15_000)).toMatchObject({ success: true, tool });
      expect(performance.now() - asked).toBeLessThan(2_000);
    }
    const failed = await upload;
    expect(failed).toBeInstanceOf(NexusUnavailableError);
    expect(failed).toMatchObject({ kind: "timeout" });

    expect(lanes.link(Date.now())).toMatchObject({ state: "connected", cause: null, retryInMs: 0, transfers: { state: "waiting" } });
    expect(await client.call("memory_search", { query: "q" }, 15_000)).toMatchObject({ success: true });
    // The interactive bridge was not restarted: still the two bridges that connected.
    expect(nexus.handshakes()).toBe(2 * oneBridge);
    expect(logs.join("\n")).toMatch(/file transfers: files_write \(11\.6 MB\) did not finish in 4\.\d s; stopping the file-transfer bridge/);
    expect(logs.join("\n")).toMatch(/file transfers: bridge stopped \(a transfer ran out of time\)/);
  }, 60_000);
});
