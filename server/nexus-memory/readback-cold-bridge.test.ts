// The per-turn read-back (and so the bot's Nexus section, and a Chibi bot's
// Nexus calls) must survive a cold bridge that needs longer than the 2.5 second
// read-back budget: that turn starts without the section, the bridge is NOT
// killed, and the next turn finds it connected. Before the fix every turn
// killed the cold bridge mid-initialize, twice, and Nexus was marked
// unavailable for up to 30 minutes.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AppConfig } from "../config.ts";
import { NexusMemory } from "./index.ts";

const SERVER = `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(process.env.STARTS_FILE, "start\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const frame = JSON.parse(line);
  if (frame.id === undefined) return;
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }) + "\\n");
  if (frame.method === "initialize") setTimeout(() => reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "s", version: "1" } }), Number(process.env.INIT_DELAY_MS));
  else if (frame.method === "tools/call") {
    const body = frame.params.name === "memory_list"
      ? { success: true, memories: [{ id: "m-1", title: "Shipped the Nexus fix", result: "Merged and deployed", source: { surface: "atomic-mac", at: "2026-12-10T12:00:00Z" } }] }
      : { success: true, files: [], results: [] };
    reply({ content: [{ type: "text", text: JSON.stringify(body) }] });
  }
});
`;

let dir = "";
const memories: NexusMemory[] = [];
afterEach(() => {
  for (const memory of memories.splice(0)) memory.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("read-back through a bridge that starts slower than the read-back budget", () => {
  it("skips the section once, keeps the one bridge, and the next turn reads Nexus again", async () => {
    dir = mkdtempSync(join(tmpdir(), "nexus-cold-"));
    const script = join(dir, "server.mjs");
    const starts = join(dir, "starts.txt");
    writeFileSync(script, SERVER);
    writeFileSync(starts, "");
    const logs: string[] = [];
    const cfg = { mcpServers: { nexus: { command: process.execPath, args: [script], env: { STARTS_FILE: starts, INIT_DELAY_MS: "3200" } } } } as unknown as AppConfig;
    const memory = new NexusMemory({
      dataDir: dir, config: () => cfg, mdm: () => ({ nexusMemoryAlways: false, hipaaManaged: false }), env: {}, platform: "darwin",
      log: (line) => logs.push(line), retry: { random: () => 0, sleep: async () => undefined },
    });
    memories.push(memory);
    const bot = { id: "bot-sample", name: "Sample Bot" };

    // Turn 1: the 2.5 s budget runs out while the bridge is still starting.
    expect(await memory.readBack({ bot, threadId: "t-1", query: "" })).toBe("");
    // Not a failure: no initialize retry, no wait.
    expect(logs.join("\n")).not.toMatch(/retrying once|waiting before/);

    // Turn 2, a little later (the handshake finished on its own clock).
    await new Promise((done) => setTimeout(done, 1_200));
    const text = await memory.readBack({ bot, threadId: "t-2", query: "" });
    expect(text).toContain("Shipped the Nexus fix");
    expect(readFileSync(starts, "utf8").trim().split("\n")).toHaveLength(1);
    expect(logs.join("\n")).not.toMatch(/initialize failed|waiting before/);
  }, 20_000);
});
