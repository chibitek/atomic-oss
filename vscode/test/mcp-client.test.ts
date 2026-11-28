import { describe, expect, it, vi } from "vitest";

import { LineBuffer, McpClient, type Transport } from "../src/mcp-client";

class FakeServer implements Transport {
  written: any[] = [];
  private dataListeners: Array<(chunk: string) => void> = [];
  private exitListeners: Array<(reason: string) => void> = [];
  killed = false;
  constructor(private readonly respond: (message: any, server: FakeServer) => void = FakeServer.standard) {}

  static standard(message: any, server: FakeServer): void {
    if (message.id === undefined) return;
    if (message.method === "initialize") server.reply({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-06-18", instructions: "You cannot approve" } });
    else if (message.method === "tools/call" && message.params.name === "list_bots") {
      server.reply({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "{}" }], structuredContent: { bots: [{ id: "b1", name: "Chibi" }] } } });
    } else if (message.method === "tools/call" && message.params.name === "broken") {
      server.reply({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "Error: nope" }], isError: true } });
    } else if (message.method === "tools/call" && message.params.name === "hang") {
      // never answers
    } else server.reply({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "Invalid params: Unknown tool" } });
  }

  write(line: string): void {
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toContain("\n");
    const message = JSON.parse(line);
    this.written.push(message);
    queueMicrotask(() => this.respond(message, this));
  }
  reply(message: unknown): void {
    this.emit(`${JSON.stringify(message)}\n`);
  }
  emit(chunk: string): void {
    for (const listener of this.dataListeners) listener(chunk);
  }
  onData(listener: (chunk: string) => void): void {
    this.dataListeners.push(listener);
  }
  onExit(listener: (reason: string) => void): void {
    this.exitListeners.push(listener);
  }
  exit(reason = "exit code 1"): void {
    for (const listener of this.exitListeners) listener(reason);
  }
  kill(): void {
    this.killed = true;
  }
}

describe("line framing", () => {
  it("joins partial chunks and splits several messages in one chunk", () => {
    const buffer = new LineBuffer();
    expect(buffer.push('{"a":')).toEqual([]);
    expect(buffer.push('1}\n{"b":2}\r\n{"c"')).toEqual(['{"a":1}', '{"b":2}']);
    expect(buffer.push(":3}\n\n")).toEqual(['{"c":3}']);
  });
});

describe("McpClient", () => {
  it("initializes, then sends newline-delimited JSON-RPC and returns structured tool data", async () => {
    const server = new FakeServer();
    const client = new McpClient(() => server);
    const bots = await client.tool<{ bots: unknown[] }>("list_bots");
    expect(bots.bots).toEqual([{ id: "b1", name: "Chibi" }]);
    expect(server.written.map((message) => message.method)).toEqual(["initialize", "notifications/initialized", "tools/call"]);
    expect(server.written[0]).toMatchObject({ jsonrpc: "2.0", id: 1, params: { protocolVersion: "2025-06-18" } });
    expect(server.written[1].id).toBeUndefined();
    expect(server.written[2]).toMatchObject({ id: 2, params: { name: "list_bots", arguments: {} } });
    expect(client.currentState).toBe("ready");
    client.dispose();
  });

  it("matches replies by id when they arrive out of order and split across chunks", async () => {
    const held: any[] = [];
    const server = new FakeServer((message, fake) => {
      if (message.method === "initialize") fake.reply({ jsonrpc: "2.0", id: message.id, result: {} });
      else if (message.method === "tools/call") held.push(message);
    });
    const client = new McpClient(() => server);
    const first = client.callTool("list_bots", { n: 1 });
    const second = client.callTool("list_bots", { n: 2 });
    await vi.waitFor(() => expect(held).toHaveLength(2));
    const reply = (message: any) => JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: `r${message.params.arguments.n}` }] } });
    const payload = `${reply(held[1])}\nnoise that is not json\n${reply(held[0])}\n`;
    server.emit(payload.slice(0, 20));
    server.emit(payload.slice(20));
    expect((await first).text).toBe("r1");
    expect((await second).text).toBe("r2");
    client.dispose();
  });

  it("turns tool errors and JSON-RPC errors into exceptions", async () => {
    const client = new McpClient(() => new FakeServer());
    await expect(client.tool("broken")).rejects.toThrow("nope");
    await expect(client.tool("create_bot")).rejects.toThrow(/Unknown tool/);
    client.dispose();
  });

  it("times out a request that is never answered and tells the server to cancel it", async () => {
    const server = new FakeServer();
    const client = new McpClient(() => server);
    await client.start();
    await expect(client.callTool("hang", {}, 30)).rejects.toThrow(/did not answer/);
    expect(server.written.at(-1)).toMatchObject({ method: "notifications/cancelled", params: { reason: "timeout" } });
    client.dispose();
  });

  it("fails pending calls when the server exits, then starts a fresh one", async () => {
    const servers: FakeServer[] = [];
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const states: string[] = [];
    const client = new McpClient(
      () => {
        const server = new FakeServer();
        servers.push(server);
        return server;
      },
      { setTimer: (fn, ms) => (timers.push({ fn, ms }), 0 as unknown as ReturnType<typeof setTimeout>), reconnectDelaysMs: [100, 200], onState: (state) => states.push(state) },
    );
    await client.start();
    const hanging = client.callTool("hang");
    await vi.waitFor(() => expect(servers[0]!.written.at(-1).params?.name).toBe("hang"));
    servers[0]!.exit("signal SIGTERM");
    await expect(hanging).rejects.toThrow(/stopped \(signal SIGTERM\)/);
    expect(client.currentState).toBe("disconnected");
    expect(timers).toEqual([{ fn: expect.any(Function), ms: 100 }]);
    timers[0]!.fn();
    await vi.waitFor(() => expect(client.currentState).toBe("ready"));
    expect(servers).toHaveLength(2);
    expect((await client.tool<{ bots: unknown[] }>("list_bots")).bots).toHaveLength(1);
    expect(states).toEqual(["connecting", "ready", "disconnected", "connecting", "ready"]);
    client.dispose();
  });

  it("backs off while the server cannot start, and reconnects on demand", async () => {
    const timers: number[] = [];
    let fail = true;
    const client = new McpClient(
      () => {
        if (fail) throw new Error("Connect this editor in Atomic");
        return new FakeServer();
      },
      { setTimer: (_fn, ms) => (timers.push(ms), 0 as unknown as ReturnType<typeof setTimeout>), reconnectDelaysMs: [100, 200, 400] },
    );
    await expect(client.start()).rejects.toThrow(/Connect this editor/);
    await expect(client.start()).rejects.toThrow(/Connect this editor/);
    await expect(client.start()).rejects.toThrow(/Connect this editor/);
    await expect(client.start()).rejects.toThrow(/Connect this editor/);
    expect(timers).toEqual([100, 200, 400, 400]);
    fail = false;
    expect((await client.tool<{ bots: unknown[] }>("list_bots")).bots).toHaveLength(1);
    client.dispose();
  });

  it("stops everything on dispose and does not reconnect", async () => {
    const server = new FakeServer();
    const timers: number[] = [];
    const client = new McpClient(() => server, { setTimer: (_fn, ms) => (timers.push(ms), 0 as unknown as ReturnType<typeof setTimeout>) });
    await client.start();
    const hanging = client.callTool("hang");
    client.dispose();
    await expect(hanging).rejects.toThrow(/closed/);
    expect(server.killed).toBe(true);
    server.exit();
    expect(timers).toEqual([]);
    await expect(client.start()).rejects.toThrow(/closed/);
  });
});
