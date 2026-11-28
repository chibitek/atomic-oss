// The production path: the harness speaks MCP over stdio to the configured
// `nexus` server (on a Chibitek install, the mcp-remote bridge). A tiny stdio
// server stands in for it here.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { nexusClientFor, NexusAuthError, NexusInitializeError, NexusRejectedError, NexusUnavailableError, parseToolResult } from "./client.ts";

const STDIO_SERVER = `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const frame = JSON.parse(line);
  if (frame.id === undefined) return;
  let result;
  if (frame.method === "initialize") result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "stdio-nexus", version: "1" } };
  else if (frame.method === "tools/call") {
    const { name, arguments: args } = frame.params;
    const body = name === "memory_write"
      ? { success: true, id: "m-1", echoed: args.write_source }
      : { success: false, error: "kind must be document, handoff, media or attachment" };
    result = { content: [{ type: "text", text: JSON.stringify(body) }], isError: body.success === false };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }) + "\\n");
});
`;

let dir: string;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("stdio Nexus client", () => {
  it("handshakes once, calls tools, and classifies a refusal as permanent", async () => {
    dir = mkdtempSync(join(tmpdir(), "nexus-stdio-"));
    const script = join(dir, "server.mjs");
    writeFileSync(script, STDIO_SERVER);
    const client = nexusClientFor({ command: process.execPath, args: [script], env: {} })!;
    try {
      const written = await client.call("memory_write", { title: "t", write_source: { surface: "atomic-mac" } }, 10_000);
      expect(written).toMatchObject({ success: true, id: "m-1", echoed: { surface: "atomic-mac" } });
      await expect(client.call("files_write", {}, 10_000)).rejects.toBeInstanceOf(NexusRejectedError);
      // the child is reused for the next call
      await expect(client.call("memory_write", { title: "again" }, 10_000)).resolves.toMatchObject({ id: "m-1" });
    } finally {
      await client.close();
    }
  });

  it("reports a bridge that cannot start as unavailable, to be retried", async () => {
    const client = nexusClientFor({ command: process.execPath, args: ["-e", "process.exit(3)"], env: {} })!;
    await expect(client.call("memory_list", {}, 5_000)).rejects.toBeInstanceOf(NexusUnavailableError);
    await client.close();
  });

  it("logs bridge phases with the sign-in url and token removed", async () => {
    dir = mkdtempSync(join(tmpdir(), "nexus-stdio-"));
    const script = join(dir, "die.mjs");
    writeFileSync(script, `
process.stderr.write("Connecting to remote server: https://auth.example/sign-in?code=super-secret-value\\n");
process.stderr.write("Bearer token: super-secret-value\\n", () => process.exit(1));
`);
    const logs: string[] = [];
    const client = nexusClientFor({ command: process.execPath, args: [script], env: {} }, (line) => logs.push(line))!;
    try {
      await expect(client.call("memory_list", {}, 5_000)).rejects.toBeInstanceOf(NexusInitializeError);
    } finally {
      await client.close();
    }
    const text = logs.join("\n");
    expect(text).toContain("bridge: Connecting to remote server: [url]");
    expect(text).toContain("token: [redacted]");
    expect(text).not.toContain("https://");
    expect(text).not.toContain("super-secret-value");
  });
});

describe("a bridge whose sign-in was refused", () => {
  it("is a NexusAuthError, not an outage, whether it says so or exits 77", async () => {
    const marker = nexusClientFor({ command: process.execPath, args: ["-e", "process.stderr.write('ATOMIC_MCP_SIGN_IN_REQUIRED: needs a sign-in\\n'); process.exit(77)"], env: {} })!;
    await expect(marker.call("memory_list", {}, 5_000)).rejects.toBeInstanceOf(NexusAuthError);
    await marker.close();
    const exit77 = nexusClientFor({ command: process.execPath, args: ["-e", "process.exit(77)"], env: {} })!;
    await expect(exit77.call("memory_list", {}, 5_000)).rejects.toBeInstanceOf(NexusAuthError);
    await exit77.close();
  });
});

describe("tool results", () => {
  it("separates retryable failures from refusals", () => {
    expect(parseToolResult({ content: [{ type: "text", text: '{"success":true,"id":"x"}' }] })).toEqual({ success: true, id: "x" });
    // A refused sign-in is its own kind (refresh and retry), still "try later" for older callers.
    expect(() => parseToolResult({ isError: true, content: [{ type: "text", text: '{"success":false,"error":"Unauthorized — provide a valid Bearer token"}' }] }))
      .toThrow(NexusAuthError);
    expect(() => parseToolResult({ isError: true, content: [{ type: "text", text: '{"success":false,"error":"Unauthorized — provide a valid Bearer token"}' }] }))
      .toThrow(NexusUnavailableError);
    expect(() => parseToolResult({ isError: true, content: [{ type: "text", text: '{"success":false,"error":"Nexus is temporarily unavailable"}' }] }))
      .toThrow(NexusUnavailableError);
    expect(() => parseToolResult({ isError: true, content: [{ type: "text", text: '{"success":false,"error":"Nexus is temporarily unavailable"}' }] }))
      .not.toThrow(NexusAuthError);
    expect(() => parseToolResult({ isError: true, content: [{ type: "text", text: '{"success":false,"error":"write_source.surface must be one of atomic-mac"}' }] }))
      .toThrow(NexusRejectedError);
    expect(() => parseToolResult(null)).toThrow(NexusUnavailableError);
  });
});
