// How the harness itself calls Nexus tools. Bots reach Nexus through the
// configured `nexus` MCP server: on a Chibitek install, the bundled mcp-remote
// bridge carrying the person's Chibitek (Stiki) sign-in from Atomic itself
// (server/chibitek-mcp-credentials.ts), or its own cached browser sign-in
// when nobody signed in to Atomic. The harness speaks MCP to that same server, so
// every write lands under the signed-in person and no auth code changes.
// A remote `nexus` entry (url + headers) is spoken to over HTTP instead.

import type { McpServerSpec, RemoteMcpSpec, StdioMcpSpec } from "../contracts.ts";
import { PROVIDER_CREDENTIAL_ENV, stripWorkspaceCredentialEnv } from "../config.ts";
import { augmentedPath } from "../env-path.ts";
import { createLineSplitter } from "../mcp-bridge.ts";
import { McpHttpError, RemoteMcpClient } from "../mcp-http.ts";
import { isRemoteMcpServer } from "../mcp-registry.ts";
import { exitMeansSignInRequired, MCP_SIGN_IN_REQUIRED_MARKER } from "../mcp-remote-bridge.ts";
import { killCliTree, spawnCli } from "../procs.ts";

/** Nexus could not be reached (offline, signed out, timed out): retry later. */
export class NexusUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NexusUnavailableError";
  }
}

/** The MCP initialize handshake failed. One of these is retried; the next trips the breaker. */
export class NexusInitializeError extends NexusUnavailableError {
  constructor(message: string) {
    super(message);
    this.name = "NexusInitializeError";
  }
}

/** Nexus refused the sign-in (401, an expired or rejected token, or a bridge
 * that would need a browser sign-in). Not an outage: the caller refreshes the
 * Chibitek sign-in and retries at once (backoff.ts). */
export class NexusAuthError extends NexusUnavailableError {
  constructor(message: string) {
    super(message);
    this.name = "NexusAuthError";
  }
}

/** Nexus answered and refused this call (bad input): retrying will not help. */
export class NexusRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NexusRejectedError";
  }
}

export interface NexusToolClient {
  call(tool: string, args: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const PROTOCOL_VERSION = "2025-06-18";
/** Messages that mean "try again later", not "this input is wrong". */
const PRIVATE_SCOPE_ANSWER = /\b(?:private_scope_\w+|private_proof_invalid|personal_scope_requires_private_bot|personal_memory_cannot_be_shared)\b/;
/** Messages that mean "the sign-in was refused", checked before TRANSIENT. */
const AUTH_REFUSED = /unauthori[sz]ed|sign ?in|\btoken\b|\b401\b|ATOMIC_MCP_SIGN_IN_REQUIRED/i;
const TRANSIENT = /timed? ?out|timeout|ECONN|ENOTFOUND|EAI_AGAIN|fetch failed|network|socket|503|502|504|429|temporar|unavailable|not provisioned/i;

/** The error a refusal message stands for: sign-in, try-later, or final. */
function refusalError(message: string): Error {
  if (AUTH_REFUSED.test(message)) return new NexusAuthError(message);
  return TRANSIENT.test(message) ? new NexusUnavailableError(message) : new NexusRejectedError(message);
}
const BRIDGE_URL = /https?:\/\/[^\s"'<>]+/gi;
const BRIDGE_SECRET = /\b(bearer|token|access_token|refresh_token|id_token|authorization|client_secret|api[_-]?key|password|code)\b(\s*[:=]\s*)\S+/gi;
const BRIDGE_JWT = /\beyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{8,}){2}\b/g;

/** Bridge stderr, safe to log: no URLs, tokens, or sign-in links. */
function redactBridgeLine(line: string): string {
  return line
    .replace(BRIDGE_URL, "[url]")
    .replace(BRIDGE_SECRET, "$1$2[redacted]")
    .replace(BRIDGE_JWT, "[jwt]")
    .trim()
    .slice(0, 240);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Turn an MCP tools/call result into Nexus's JSON body, or throw. */
export function parseToolResult(result: unknown): Record<string, unknown> {
  if (!isRecord(result)) throw new NexusUnavailableError("Nexus returned no result");
  const content = Array.isArray(result.content) ? result.content : [];
  const text = content
    .filter((part): part is { type: string; text: string } => isRecord(part) && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("");
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { success: result.isError !== true, text };
  }
  const parsed = isRecord(body) ? body : { success: true, value: body };
  if (result.isError === true || parsed.success === false) {
    const message = typeof parsed.error === "string" ? parsed.error : text || "Nexus refused the call";
    // Nexus's private-scope answers are final, never "try later" (chibitek/nexus#151).
    if (PRIVATE_SCOPE_ANSWER.test(message)) throw new NexusRejectedError(message);
    throw refusalError(message);
  }
  return parsed;
}

// ── HTTP ─────────────────────────────────────────────────────────────────

class HttpNexusClient implements NexusToolClient {
  private client: RemoteMcpClient | null = null;
  private ready: Promise<RemoteMcpClient> | null = null;

  private readonly spec: RemoteMcpSpec;

  constructor(spec: RemoteMcpSpec) {
    this.spec = spec;
  }

  private connect(signal: AbortSignal): Promise<RemoteMcpClient> {
    this.ready ??= (async () => {
      const client = new RemoteMcpClient(this.spec);
      try {
        await client.initialize("Atomic Nexus writeback", signal);
      } catch (error) {
        await client.close().catch(() => undefined);
        if (error instanceof McpHttpError && error.kind === "status" && error.status === 401) throw new NexusAuthError("Nexus answered HTTP 401");
        throw new NexusInitializeError(error instanceof Error ? error.message : "Nexus initialize failed");
      }
      this.client = client;
      return client;
    })().catch((error) => {
      this.ready = null;
      throw error instanceof NexusInitializeError || error instanceof NexusAuthError ? error : new NexusInitializeError(error instanceof Error ? error.message : "Nexus initialize failed");
    });
    return this.ready;
  }

  async call(tool: string, args: Record<string, unknown>, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Record<string, unknown>> {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const client = await this.connect(signal);
      return parseToolResult(await client.request("tools/call", { name: tool, arguments: args }, signal));
    } catch (error) {
      if (error instanceof NexusRejectedError || error instanceof NexusUnavailableError) throw error;
      // A dropped session must re-handshake next time.
      await this.reset();
      if (error instanceof McpHttpError && error.kind === "status" && error.status === 401) {
        throw new NexusAuthError("Nexus answered HTTP 401");
      }
      if (error instanceof McpHttpError && error.kind === "status" && error.status && error.status < 500 && ![401, 403, 408, 429].includes(error.status)) {
        throw new NexusRejectedError(`Nexus answered HTTP ${error.status}`);
      }
      throw new NexusUnavailableError(error instanceof Error ? error.message : String(error));
    }
  }

  private async reset(): Promise<void> {
    const client = this.client;
    this.client = null;
    this.ready = null;
    await client?.close().catch(() => undefined);
  }

  close(): Promise<void> {
    return this.reset();
  }
}

// ── stdio (the mcp-remote bridge) ──────────────────────────────────────────

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/** One long-lived child per server, started on first use and stopped after
 * a quiet minute so an idle Atomic holds no extra process. */
class StdioNexusClient implements NexusToolClient {
  private child: ReturnType<typeof spawnCli> | null = null;
  private ready: Promise<void> | null = null;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private idle: ReturnType<typeof setTimeout> | undefined;

  private readonly spec: StdioMcpSpec;
  private readonly idleMs: number;
  private readonly log?: (message: string) => void;

  constructor(spec: StdioMcpSpec, log?: (message: string) => void, idleMs = 60_000) {
    this.spec = spec;
    this.log = log;
    this.idleMs = idleMs;
  }

  private env(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: augmentedPath() };
    stripWorkspaceCredentialEnv(env);
    for (const key of PROVIDER_CREDENTIAL_ENV) delete env[key];
    Object.assign(env, this.spec.env);
    return env;
  }

  private fail(error: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    const child = this.child;
    this.child = null;
    this.ready = null;
    if (child) void killCliTree(child);
  }

  private send(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const child = this.child;
    if (!child) return Promise.reject(new NexusUnavailableError("Nexus bridge is not running"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new NexusUnavailableError(`Nexus did not answer ${method} in time`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new NexusUnavailableError("Nexus bridge closed"));
      }
    });
  }

  private start(timeoutMs: number): Promise<void> {
    this.ready ??= (async () => {
      let child: ReturnType<typeof spawnCli>;
      try {
        child = spawnCli(this.spec.command, this.spec.args, { cwd: process.cwd(), env: this.env(), stdio: ["pipe", "pipe", "pipe"] });
      } catch {
        throw new NexusUnavailableError("Could not start the Nexus bridge");
      }
      this.child = child;
      const splitter = createLineSplitter((line) => {
        if (!line.trim()) return;
        let frame: unknown;
        try {
          frame = JSON.parse(line);
        } catch {
          return;
        }
        if (!isRecord(frame) || typeof frame.id !== "number") return;
        const entry = this.pending.get(frame.id);
        if (!entry) return;
        this.pending.delete(frame.id);
        clearTimeout(entry.timer);
        if (frame.error !== undefined) {
          const message = isRecord(frame.error) && typeof frame.error.message === "string" ? frame.error.message : "Nexus error";
          entry.reject(refusalError(message));
        } else entry.resolve(frame.result);
      });
      child.stdout.on("data", (chunk: Buffer) => splitter.push(chunk));
      let logged = 0;
      let handshook = false;
      let signInRefused = false;
      const errSplit = createLineSplitter((line) => {
        if (line.includes(MCP_SIGN_IN_REQUIRED_MARKER)) signInRefused = true;
        const redacted = redactBridgeLine(line);
        // ponytail: 20 lines per child; raise if a handshake needs more of the log
        if (!redacted || logged >= 20) return;
        logged += 1;
        this.log?.(`bridge: ${redacted}`);
      });
      child.stderr.on("data", (chunk: Buffer) => errSplit.push(chunk));
      const gone = (message: string, code?: number | null) => {
        errSplit.flush();
        if (this.child !== child) return;
        // The bridge exits 77 when the server refused its sign-in and it may
        // not open a browser (server/mcp-remote-bridge.ts).
        if (signInRefused || exitMeansSignInRequired(code ?? null)) this.fail(new NexusAuthError("Nexus refused the sign-in"));
        else this.fail(handshook ? new NexusUnavailableError(message) : new NexusInitializeError(message));
      };
      child.once("error", () => gone("Nexus bridge failed"));
      child.once("close", (code: number | null) => gone("Nexus bridge stopped", code));
      await this.send("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "Atomic Nexus writeback", version: "1" },
      }, timeoutMs);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      handshook = true;
    })().catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      this.fail(error instanceof Error ? error : new Error(message));
      throw error instanceof NexusInitializeError || error instanceof NexusAuthError ? error : new NexusInitializeError(message);
    });
    return this.ready;
  }

  async call(tool: string, args: Record<string, unknown>, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Record<string, unknown>> {
    if (this.idle) clearTimeout(this.idle);
    try {
      await this.start(timeoutMs);
      return parseToolResult(await this.send("tools/call", { name: tool, arguments: args }, timeoutMs));
    } finally {
      this.idle = setTimeout(() => void this.close(), this.idleMs);
      this.idle.unref?.();
    }
  }

  async close(): Promise<void> {
    if (this.idle) clearTimeout(this.idle);
    this.fail(new NexusUnavailableError("Nexus bridge closed"));
  }
}

/** A client for the configured `nexus` MCP server, or null when there is none. */
export function nexusClientFor(spec: McpServerSpec | undefined, log?: (message: string) => void): NexusToolClient | null {
  if (!spec) return null;
  return isRemoteMcpServer(spec) ? new HttpNexusClient(spec) : new StdioNexusClient(spec, log);
}
