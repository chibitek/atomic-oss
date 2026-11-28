// The remote client against a TEST-ONLY local mock shaped like Addigy's hosted
// server (server/testing/fake-elicit-mcp-server.ts). No real server is reached.
import { afterEach, describe, expect, it } from "vitest";

import { RemoteMcpClient } from "./mcp-http.ts";
import { startFakeElicitMcp, type FakeElicitMcp } from "./testing/fake-elicit-mcp-server.ts";

const KEY = "test-only-key-not-real";
let mock: FakeElicitMcp | undefined;
afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

const signal = () => AbortSignal.timeout(5_000);
const text = (result: unknown) => ((result as { content: Array<{ text: string }> }).content[0]!.text);

describe("RemoteMcpClient elicitation (local mock, test only)", () => {
  it("sends the custom header, reads WhoAmI, and lists policies", async () => {
    mock = await startFakeElicitMcp({ apiKey: KEY });
    const client = new RemoteMcpClient({ type: "http", url: mock.url, headers: { "x-api-key": KEY } });
    await client.initialize("atomic-test", signal());
    expect(JSON.parse(text(await client.request("tools/call", { name: "WhoAmI", arguments: {} }, signal())))).toEqual({ name: "test-key", organization_id: "org-test-0001" });
    expect(JSON.parse(text(await client.request("tools/call", { name: "GetPolicies", arguments: { body: {} } }, signal())))).toHaveLength(2);
    await client.close();
  });

  it("advertises elicitation only with a handler, and the server refuses writes without it", async () => {
    mock = await startFakeElicitMcp({ apiKey: KEY });
    const client = new RemoteMcpClient({ type: "http", url: mock.url, headers: { "x-api-key": KEY } });
    await client.initialize("atomic-test", signal());
    expect(mock.clientCapabilities[0]).toEqual({});
    const result = await client.request("tools/call", { name: "DeletePolicy", arguments: { policy_id: "p1" } }, signal());
    expect(text(result)).toMatch(/does not support elicitation/);
    expect(mock.performed).toEqual([]);
    await client.close();
  });

  it("shows the server's question to the handler and returns accept", async () => {
    mock = await startFakeElicitMcp({ apiKey: KEY });
    const asked: unknown[] = [];
    const client = new RemoteMcpClient(
      { type: "http", url: mock.url, headers: { "x-api-key": KEY } },
      { onElicitation: async (params) => { asked.push(params); return { action: "accept", content: {} }; } },
    );
    await client.initialize("atomic-test", signal());
    expect(mock.clientCapabilities[0]).toEqual({ elicitation: {} });
    const result = await client.request("tools/call", { name: "DeletePolicy", arguments: { policy_id: "p1" } }, signal());
    expect(asked).toEqual([{ message: "Delete policy p1? This cannot be undone.", requestedSchema: { type: "object", properties: {} } }]);
    expect(text(result)).toMatch(/deleted \(mock/);
    expect(mock.answers).toEqual([{ action: "accept", content: {} }]);
    expect(mock.performed).toEqual(["p1"]);
    await client.close();
  });

  it("returns decline, and cancel when the handler fails", async () => {
    mock = await startFakeElicitMcp({ apiKey: KEY });
    let mode: "decline" | "throw" = "decline";
    const client = new RemoteMcpClient(
      { type: "http", url: mock.url, headers: { "x-api-key": KEY } },
      { onElicitation: async () => { if (mode === "throw") throw new Error("card closed"); return { action: "decline" }; } },
    );
    await client.initialize("atomic-test", signal());
    expect(text(await client.request("tools/call", { name: "DeletePolicy", arguments: { policy_id: "p1" } }, signal()))).toMatch(/not deleted: decline/);
    mode = "throw";
    expect(text(await client.request("tools/call", { name: "DeletePolicy", arguments: { policy_id: "p2" } }, signal()))).toMatch(/not deleted: cancel/);
    expect(mock.answers).toEqual([{ action: "decline" }, { action: "cancel" }]);
    expect(mock.performed).toEqual([]);
    await client.close();
  });
});
