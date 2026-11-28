import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { McpClient, stdioSpawner, type ClientState } from "../src/mcp-client";

const server = fileURLToPath(new URL("../../scripts/mcp-server.ts", import.meta.url));

describe("Atomic's real stdio MCP server in assistant mode", () => {
  it("initializes, offers only the assistant tools, and comes back after the process dies", async () => {
    const dir = mkdtempSync(join(tmpdir(), "atomic-vscode-"));
    const tokenFile = join(dir, "vscode.token");
    writeFileSync(tokenFile, "omb_asst_test");
    chmodSync(tokenFile, 0o600);
    const pids: Array<() => void> = [];
    const states: ClientState[] = [];
    const spawner = stdioSpawner(process.execPath, ["--experimental-strip-types", server], {
      PATH: process.env.PATH ?? "",
      HOME: dir,
      OMB_PORT: "9",
      ATOMIC_ASSISTANT_TOKEN_FILE: tokenFile,
    });
    const client = new McpClient(() => {
      const transport = spawner();
      pids.push(() => transport.kill());
      return transport;
    }, { reconnectDelaysMs: [50], onState: (state) => states.push(state) });
    try {
      const init = await client.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
      expect(init.instructions).toMatch(/cannot approve/);
      const listed = await client.request("tools/list", {});
      expect(listed.tools.map((tool: { name: string }) => tool.name).sort()).toEqual(["list_bots", "list_rooms", "list_routines", "post_to_room", "read_image", "read_thread", "send_to_thread", "start_thread", "stop_thread", "wait_thread"]);
      const refused = await client.callTool("list_bots");
      expect(refused.isError).toBe(true);

      pids[0]!();
      await vi.waitFor(() => expect(states).toContain("disconnected"), { timeout: 10_000 });
      await vi.waitFor(() => expect(client.currentState).toBe("ready"), { timeout: 15_000 });
      expect(pids).toHaveLength(2);
      expect((await client.request("tools/list", {})).tools.length).toBe(10);
    } finally {
      client.dispose();
    }
  }, 30_000);
});
