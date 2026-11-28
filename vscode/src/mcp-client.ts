// A JSON-RPC client for Atomic's stdio MCP server: one JSON message per line,
// the same framing server/connected-assistants-mcp.e2e.test.ts drives. The
// server process is started from the editor's own "atomic" entry, and is
// started again after it exits.
import { spawn } from "node:child_process";

export interface Transport {
  write(line: string): void;
  onData(listener: (chunk: string) => void): void;
  onExit(listener: (reason: string) => void): void;
  kill(): void;
}

export type Spawner = () => Transport;

export type ClientState = "connecting" | "ready" | "disconnected" | "disposed";

export interface ToolResult {
  isError: boolean;
  text: string;
  data: unknown;
}

export class McpError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
  }
}

interface Pending {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export interface ClientOptions {
  clientInfo?: { name: string; version: string };
  reconnectDelaysMs?: number[];
  requestTimeoutMs?: number;
  onState?: (state: ClientState, detail?: string) => void;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
}

/** Splits a stream into complete lines, holding a partial line until it ends. */
export class LineBuffer {
  private rest = "";
  push(chunk: string): string[] {
    const text = this.rest + chunk;
    const lines = text.split("\n");
    this.rest = lines.pop() ?? "";
    return lines.map((line) => line.replace(/\r$/, "")).filter((line) => line.trim());
  }
}

export class McpClient {
  private transport?: Transport;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private state: ClientState = "disconnected";
  private ready?: Promise<void>;
  private attempt = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private readonly delays: number[];
  private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;

  constructor(private readonly spawner: Spawner, private readonly options: ClientOptions = {}) {
    this.delays = options.reconnectDelaysMs ?? [500, 1_000, 2_000, 5_000, 10_000, 30_000];
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  }

  get currentState(): ClientState {
    return this.state;
  }

  start(): Promise<void> {
    if (this.state === "disposed") return Promise.reject(new McpError("Atomic connection closed"));
    if (this.ready && (this.state === "ready" || this.state === "connecting")) return this.ready;
    this.ready = this.connect();
    return this.ready;
  }

  private setState(state: ClientState, detail?: string): void {
    this.state = state;
    this.options.onState?.(state, detail);
  }

  private async connect(): Promise<void> {
    const generation = ++this.generation;
    this.setState("connecting");
    const lines = new LineBuffer();
    let transport: Transport;
    try {
      transport = this.spawner();
    } catch (error) {
      this.handleExit(generation, (error as Error).message);
      throw error;
    }
    this.transport = transport;
    transport.onData((chunk) => {
      for (const line of lines.push(chunk)) this.handleLine(line);
    });
    transport.onExit((reason) => this.handleExit(generation, reason));
    try {
      await this.send("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: this.options.clientInfo ?? { name: "atomic-vscode", version: "0.3.1" },
      }, 15_000);
    } catch (error) {
      if (generation === this.generation && this.transport === transport) transport.kill();
      throw error;
    }
    this.notify("notifications/initialized", {});
    if (generation !== this.generation) throw new McpError("Atomic connection restarted");
    this.attempt = 0;
    this.setState("ready");
  }

  private handleLine(line: string): void {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!message || typeof message !== "object" || typeof message.id !== "number") return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    if (pending.timer) clearTimeout(pending.timer);
    if (message.error) pending.reject(new McpError(String(message.error.message ?? "Request failed"), message.error.code));
    else pending.resolve(message.result);
  }

  private handleExit(generation: number, reason: string): void {
    if (generation !== this.generation) return;
    this.transport = undefined;
    for (const [id, pending] of this.pending) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(new McpError(`Atomic's MCP server stopped (${reason})`));
      this.pending.delete(id);
    }
    if (this.state === "disposed") return;
    this.ready = undefined;
    this.setState("disconnected", reason);
    const delay = this.delays[Math.min(this.attempt, this.delays.length - 1)]!;
    this.attempt++;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = this.setTimer(() => {
      this.reconnectTimer = undefined;
      if (this.state === "disconnected") this.start().catch(() => undefined);
    }, delay);
  }

  private send(method: string, params: unknown, timeoutMs = this.options.requestTimeoutMs ?? 60_000): Promise<any> {
    const transport = this.transport;
    if (this.state === "disposed") return Promise.reject(new McpError("Atomic connection closed"));
    if (!transport) return Promise.reject(new McpError("Atomic is not connected"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const pending: Pending = { resolve, reject };
      if (timeoutMs > 0) {
        pending.timer = setTimeout(() => {
          this.pending.delete(id);
          this.notify("notifications/cancelled", { requestId: id, reason: "timeout" });
          reject(new McpError(`Atomic did not answer ${method} in time`));
        }, timeoutMs);
      }
      this.pending.set(id, pending);
      try {
        transport.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      } catch (error) {
        this.pending.delete(id);
        if (pending.timer) clearTimeout(pending.timer);
        reject(error as Error);
      }
    });
  }

  private notify(method: string, params: unknown): void {
    try {
      this.transport?.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    } catch {
      // the exit handler reports the broken pipe
    }
  }

  async request(method: string, params: unknown, timeoutMs?: number): Promise<any> {
    await this.start();
    return this.send(method, params, timeoutMs);
  }

  async callTool(name: string, args: Record<string, unknown> = {}, timeoutMs?: number): Promise<ToolResult> {
    const result = await this.request("tools/call", { name, arguments: args }, timeoutMs);
    const content = Array.isArray(result?.content) ? result.content : [];
    const text = content.filter((part: any) => part?.type === "text").map((part: any) => String(part.text)).join("\n");
    return { isError: Boolean(result?.isError), text, data: result?.structuredContent ?? undefined };
  }

  /** callTool that throws on a tool error and returns its structured data. */
  async tool<T>(name: string, args: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    const result = await this.callTool(name, args, timeoutMs);
    if (result.isError) throw new McpError(result.text.replace(/^Error:\s*/, "") || `${name} failed`);
    return (result.data ?? {}) as T;
  }

  dispose(): void {
    this.setState("disposed");
    this.generation++;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(new McpError("Atomic connection closed"));
    }
    this.pending.clear();
    this.transport?.kill();
    this.transport = undefined;
  }
}

/** Starts the entry exactly as the editor's own MCP host would. */
export function stdioSpawner(command: string, args: string[], env: Record<string, string>, onStderr?: (text: string) => void): Spawner {
  return () => {
    const child = spawn(command, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    if (onStderr) child.stderr.on("data", onStderr);
    else child.stderr.resume();
    let exited = false;
    const exitListeners: Array<(reason: string) => void> = [];
    const exit = (reason: string) => {
      if (exited) return;
      exited = true;
      for (const listener of exitListeners) listener(reason);
    };
    child.on("error", (error) => exit(error.message));
    child.on("exit", (code, signal) => exit(signal ? `signal ${signal}` : `exit code ${code}`));
    child.stdin.on("error", () => undefined);
    return {
      write: (line) => {
        child.stdin.write(line);
      },
      onData: (listener) => {
        child.stdout.on("data", listener);
      },
      onExit: (listener) => {
        exitListeners.push(listener);
      },
      kill: () => {
        child.stdin.end();
        child.kill();
      },
    };
  };
}
