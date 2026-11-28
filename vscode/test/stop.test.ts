import { describe, expect, it } from "vitest";

import { AtomicApi, StopUnsupported } from "../src/atomic";
import { McpError, type McpClient } from "../src/mcp-client";

function api(tool: (name: string, args: Record<string, unknown>) => Promise<unknown>) {
  // SAFETY: AtomicApi only calls tool(); the rest of McpClient is not reached here
  return new AtomicApi({ tool } as unknown as McpClient);
}

describe("stop_thread", () => {
  it("stops the named bot's thread", async () => {
    const calls: unknown[] = [];
    const result = await api(async (name, args) => {
      calls.push([name, args]);
      return { bot_id: "b1", thread_id: "t1", was_working: true };
    }).stopThread("Chibi", "t1");
    expect(result).toEqual({ wasWorking: true });
    expect(calls).toEqual([["stop_thread", { bot: "Chibi", thread_id: "t1" }]]);
  });

  it("asks to update Atomic when the connected Atomic has no stop_thread", async () => {
    const old = api(async () => { throw new McpError("Invalid params: Unknown tool: stop_thread", -32602); });
    await expect(old.stopThread("Chibi", "t1")).rejects.toBeInstanceOf(StopUnsupported);
    await expect(old.stopThread("Chibi", "t1")).rejects.toThrow("Update Atomic to stop from the editor");
  });

  it("passes other failures through", async () => {
    await expect(api(async () => { throw new McpError("no such conversation for this bot"); }).stopThread("Chibi", "t1")).rejects.toThrow("no such conversation");
  });
});
