// Which connection each Nexus call travels on, decided in one place from the
// tool name and the arguments (lanes.ts), and what each lane starts
// (lane-spec.ts). On Dec 23, 2026 every call shared one bridge, and one file
// the bridge could not read ended it for all of them.
import { describe, expect, it } from "vitest";

import type { McpServerSpec } from "../contracts.ts";
import { MCP_NO_BROWSER_ENV } from "../mcp-remote-bridge.ts";
import { BULK_STDIN_MAX_BYTES, MCP_REMOTE_STDIN_MAX_BYTES, MCP_STDIN_MAX_ENV, nexusLaneSpec } from "./lane-spec.ts";
import { carriedBytes, NEXUS_BULK_ARG_BYTES, NEXUS_LANES, nexusLaneFor, type NexusLane } from "./lanes.ts";
import { NEXUS_FILE_MAX_BYTES, outboxLane } from "./outbox.ts";

const base64Length = (bytes: number) => 4 * Math.ceil(bytes / 3);

describe("the lane of a Nexus call", () => {
  it("there are two lanes", () => {
    expect(NEXUS_LANES).toEqual(["interactive", "bulk"]);
  });

  const table: Array<[string, string, Record<string, unknown>, NexusLane]> = [
    // What a person or a bot is waiting for.
    ["memory search", "memory_search", { query: "what did we decide", scope: "work", limit: 8 }, "interactive"],
    ["memory list", "memory_list", { scope: "all", limit: 50 }, "interactive"],
    ["memory get", "memory_get", { id: "m-1" }, "interactive"],
    ["a session outcome, at its longest", "memory_write", { layer: "journal", title: "t", content: "x".repeat(24_000), what: "w", result: "r" }, "interactive"],
    ["memory update", "memory_update", { id: "m-1", content: "x".repeat(20_000) }, "interactive"],
    ["memory delete", "memory_delete", { id: "m-1" }, "interactive"],
    ["About me, read", "about_me_get", {}, "interactive"],
    ["About me, saved at its longest", "about_me_set", { content: "x".repeat(24_000) }, "interactive"],
    ["the first-connect offer", "nexus_first_connect", { harness: "atomic" }, "interactive"],
    ["the relay inbox", "relay_inbox", { bot_id: "b-1" }, "interactive"],
    ["a relay message", "relay_send", { to: "b-2", body: "x".repeat(8_000) }, "interactive"],
    ["the Private Bot key check", "private_scope_status", { public_key: "k" }, "interactive"],
    ["the list of files", "files_list", { scope: "work", limit: 50 }, "interactive"],
    ["deleting a file", "files_delete", { id: "f-1" }, "interactive"],
    // files_get answers with details, a link and at most a small document's text, never the bytes.
    ["one file's details", "files_get", { id: "f-1", include_text: true }, "interactive"],
    // Anything that moves file bodies.
    ["a small file", "files_write", { filename: "note.md", content_base64: "aGVsbG8=" }, "bulk"],
    ["the 8.7 MB image", "files_write", { filename: "shot.png", content_base64: "A".repeat(base64Length(8_726_449)) }, "bulk"],
    ["a queued file, whose bytes are added when it is sent", "files_write", { filename: "shot.png", kind: "media" }, "bulk"],
    ["a PAW push", "paw_push", { files: [{ path: "me/notes.md", content: "short", base_version: 0 }] }, "bulk"],
    ["a PAW pull", "paw_pull", { have: {} }, "bulk"],
    // A caller nobody listed: the arguments still decide.
    ["an unknown tool that carries a file", "some_new_upload", { content_base64: "aGVsbG8=" }, "bulk"],
    ["an unknown tool with an empty file field", "some_new_tool", { content_base64: "" }, "interactive"],
    ["an import that carries more than 256 KiB of text", "import_memories", { harness: "claude", result: "x".repeat(NEXUS_BULK_ARG_BYTES + 1) }, "bulk"],
    ["an import of exactly 256 KiB", "import_memories", { result: "x".repeat(NEXUS_BULK_ARG_BYTES) }, "interactive"],
    ["a large body spread over many small fields", "memory_write", { items: Array.from({ length: 300 }, () => ({ text: "x".repeat(1_000) })) }, "bulk"],
  ];
  it.each(table)("%s (%s) goes on its lane", (_what, tool, args, lane) => {
    expect(nexusLaneFor(tool, args)).toBe(lane);
  });

  it("the Private Bot's proof does not change a call's lane", () => {
    const proof = { private_proof: { v: 1, key_id: "k", ts: 1, nonce: "n", sig: "s" } };
    expect(nexusLaneFor("memory_search", { query: "q", ...proof })).toBe("interactive");
    expect(nexusLaneFor("files_write", { filename: "a.png", content_base64: "AAAA", ...proof })).toBe("bulk");
  });

  it("counts the text a call carries, and stops counting once it knows the answer", () => {
    expect(carriedBytes({})).toBe(0);
    expect(carriedBytes({ a: "abc", b: ["de", { c: "f" }], n: 5, z: null })).toBe(6);
    const large = { content_base64: "A".repeat(base64Length(NEXUS_FILE_MAX_BYTES)), filename: "big.bin" };
    expect(carriedBytes(large)).toBe(34_952_536 + "big.bin".length);
    expect(carriedBytes({ files: Array.from({ length: 1_000 }, () => "x".repeat(1_000)) }, 10_000)).toBeLessThan(13_000);
  });

  it("a queued write is sent on the lane its tool names", () => {
    expect(outboxLane({ tool: "memory_write", args: { title: "t", content: "c" } })).toBe("interactive");
    // The file's bytes sit beside the queued item, not in its arguments.
    expect(outboxLane({ tool: "files_write", args: { filename: "shot.png", kind: "media" } })).toBe("bulk");
  });
});

describe("what each lane starts", () => {
  const BUNDLED = "/Applications/Atomic.app/Contents/Resources/mcp-remote/proxy.js";
  const signedIn = { ATOMIC_STIKI_ACCESS_TOKEN: "test-token", [MCP_NO_BROWSER_ENV]: "1", CHIBITEK_MCP_BRAND: "nexus" };
  const bundled: McpServerSpec = { command: "node", args: [BUNDLED, "https://nexus.example.test/mcp", "--header", "Authorization:Bearer ${ATOMIC_STIKI_ACCESS_TOKEN}"], env: signedIn };

  it("both lanes start the same command with the same sign-in", () => {
    const interactive = nexusLaneSpec(bundled, "interactive").spec;
    const bulk = nexusLaneSpec(bundled, "bulk").spec;
    expect(interactive).toBe(bundled);
    expect(bulk).toMatchObject({ command: "node", args: bundled.args });
    expect("env" in bulk && bulk.env).toMatchObject(signedIn);
  });

  it("the bulk lane's bundled bridge reads a line of 40 MiB and never runs a sign-in", () => {
    const bulk = nexusLaneSpec({ ...bundled, env: { CHIBITEK_MCP_BRAND: "nexus" } }, "bulk");
    expect(BULK_STDIN_MAX_BYTES).toBe(40 * 1024 * 1024);
    expect("env" in bulk.spec && bulk.spec.env).toEqual({ CHIBITEK_MCP_BRAND: "nexus", [MCP_STDIN_MAX_ENV]: "41943040", [MCP_NO_BROWSER_ENV]: "1" });
    // The longest call Nexus takes (a 25 MiB file as base64 plus 1,000,000 bytes) fits.
    expect(bulk.maxLineBytes).toBe(BULK_STDIN_MAX_BYTES - 256 * 1024);
    expect(bulk.maxLineBytes!).toBeGreaterThan(35_952_536);
  });

  it("the interactive lane's bridge keeps the 10 MiB line mcp-remote reads", () => {
    expect(MCP_REMOTE_STDIN_MAX_BYTES).toBe(10_485_760);
    expect(nexusLaneSpec(bundled, "interactive").maxLineBytes).toBe(10_485_760 - 256 * 1024);
  });

  it("an unbundled mcp-remote cannot read a longer line, so the bulk lane keeps 10 MiB there and starts it unchanged", () => {
    const npx: McpServerSpec = { command: "npx", args: ["-y", "mcp-remote@0.14.3", "https://nexus.example.test/mcp"], env: {} };
    const bulk = nexusLaneSpec(npx, "bulk");
    expect(bulk.spec).toBe(npx);
    expect(bulk.maxLineBytes).toBe(10_485_760 - 256 * 1024);
  });

  it("a direct HTTP entry and a stdio command that is not mcp-remote have no known limit and start unchanged", () => {
    const http: McpServerSpec = { type: "http", url: "https://nexus.example.test/mcp", headers: { Authorization: "Bearer test-token" } };
    const other: McpServerSpec = { command: "node", args: ["/opt/own-nexus-server.mjs"], env: {} };
    for (const lane of NEXUS_LANES) {
      expect(nexusLaneSpec(http, lane)).toEqual({ spec: http });
      expect(nexusLaneSpec(other, lane)).toEqual({ spec: other });
    }
  });
});
