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
import { nexusCallTimeoutMs } from "./call-time.ts";

/** Which part failed, in the words the person and the log use:
 *  server       Nexus answered with a 5xx (or 429): the server is unwell
 *  auth         the sign-in or token was refused (401/403)
 *  timeout      nothing answered in time
 *  unreachable  the network or the server could not be reached at all
 *  bridge       the sign-in bridge on this computer stopped or would not start */
export type NexusFailureKind = "server" | "auth" | "timeout" | "unreachable" | "bridge";

/** Nexus could not be reached (offline, signed out, timed out): retry later. */
export class NexusUnavailableError extends Error {
  readonly kind: NexusFailureKind | undefined;
  constructor(message: string, kind?: NexusFailureKind) {
    super(message);
    this.name = "NexusUnavailableError";
    this.kind = kind ?? classifyNexusMessage(message);
  }
}

/** The MCP initialize handshake failed. One of these is retried; the next trips the breaker. */
export class NexusInitializeError extends NexusUnavailableError {
  constructor(message: string, kind?: NexusFailureKind) {
    super(message, kind);
    this.name = "NexusInitializeError";
  }
}

/** Nexus refused the sign-in (401/403, an expired or rejected token, or a bridge
 * that would need a browser sign-in). Not an outage: the caller refreshes the
 * Chibitek sign-in and retries at once (backoff.ts). */
export class NexusAuthError extends NexusUnavailableError {
  constructor(message: string) {
    super(message, "auth");
    this.name = "NexusAuthError";
  }
}

/** The caller stopped waiting while the shared bridge was still connecting.
 * The handshake keeps running for everyone else, and this starts no wait: a
 * slow start is not a Nexus outage (the handshake has its own timeout, which
 * does count). */
export class NexusConnectingError extends NexusUnavailableError {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "NexusConnectingError";
  }
}

/** Atomic closed its own bridge under this call (idle, shutting down, or a
 * refreshed sign-in replaced it). Not a Nexus outage: it starts no wait. */
export class NexusClientClosedError extends NexusUnavailableError {
  constructor(message: string) {
    super(message);
    this.name = "NexusClientClosedError";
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
  /** `why` is for the log of a bridge that is stopped. */
  close(why?: string): Promise<void>;
  /** Resolves once a handshake that is under way has finished or failed, so a
   * retired client is never closed in the middle of one. */
  settle?(): Promise<void>;
}

/** Which part failed, from what an error message says. */
export function classifyNexusMessage(message: string): NexusFailureKind | undefined {
  if (/unauthori[sz]ed|\b40[13]\b|sign ?in|\btoken\b|ATOMIC_MCP_SIGN_IN_REQUIRED/i.test(message)) return "auth";
  if (/timed? ?out|timeout|did not answer|in time/i.test(message)) return "timeout";
  if (/\b5\d\d\b|\b429\b|server error|temporar|not provisioned/i.test(message)) return "server";
  if (/ECONN|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|fetch failed|network|socket|offline|unreachable|event stream/i.test(message)) return "unreachable";
  if (/bridge/i.test(message)) return "bridge";
  return undefined;
}

/** Which part failed for an HTTP answer or transport error. */
export function classifyHttpFailure(error: McpHttpError): NexusFailureKind {
  if (error.status === 401 || error.status === 403 || error.kind === "authentication") return "auth";
  if (error.status === 408) return "timeout";
  if (error.status !== undefined && (error.status >= 500 || error.status === 429)) return "server";
  if (error.kind === "network") return /abort|time/i.test(error.message) ? "timeout" : "unreachable";
  return classifyNexusMessage(error.message) ?? "unreachable";
}

const FAILURE_WORDS: Record<NexusFailureKind, string> = {
  server: "Nexus answered with a server error",
  auth: "Nexus refused the Chibitek sign-in",
  timeout: "Nexus did not answer in time",
  unreachable: "Atomic could not reach Nexus",
  bridge: "The Nexus sign-in bridge on this computer stopped",
};

/** One plain sentence saying which part failed, for the person and the log.
 * The detail is whatever the error already said (never a URL or a token: the
 * bridge's own lines are redacted before they get here). */
export function describeNexusFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const kind = error instanceof NexusUnavailableError ? error.kind : classifyNexusMessage(message);
  if (!kind) return message;
  const lead = FAILURE_WORDS[kind];
  const detail = message.trim();
  if (detail.includes(`(${kind})`)) return detail; // already described
  return !detail || detail.toLowerCase().startsWith(lead.toLowerCase()) ? `${lead} (${kind})` : `${lead} (${kind}): ${detail}`;
}

/** How long the MCP handshake may take. Its own clock, never the caller's: a
 * cold mcp-remote bridge reads its saved sign-in and may refresh a token
 * before it answers, which a caller's 2.5 second read-back budget cannot
 * cover (Dec 10, 2026: every turn killed the bridge mid-initialize). */
export const NEXUS_HANDSHAKE_TIMEOUT_MS = 30_000;
/** A quiet bridge is kept this long, so the next turn finds it warm. */
export const NEXUS_BRIDGE_IDLE_MS = 15 * 60_000;
/** A bridge that has not been heard from for this long is pinged before it is
 * trusted with a call. */
export const NEXUS_HEALTH_CHECK_AFTER_MS = 90_000;
const HEALTH_CHECK_TIMEOUT_MS = 5_000;
const PROTOCOL_VERSION = "2025-06-18";
/** Messages that mean "try again later", not "this input is wrong". */
const PRIVATE_SCOPE_ANSWER = /\b(?:private_scope_\w+|private_proof_invalid|personal_scope_requires_private_bot|personal_memory_cannot_be_shared)\b/;
/** Nexus's answers to a call that is too large: a body over its /mcp limit
 * (HTTP 413, chibitek/nexus src/http/mcp-body.ts) and a file over its file
 * cap (src/files/service.ts). Final: the same call is as large next time.
 * Checked first, because the limits they quote are numbers, and digits such
 * as 429 in one of them would otherwise read as "try again later". */
const TOO_LARGE = /\bRequest too large\b|\bfile is larger than \d+ bytes\b/i;
/** Messages that mean "the sign-in was refused", checked before TRANSIENT. */
const AUTH_REFUSED = /unauthori[sz]ed|sign ?in|\btoken\b|\b401\b|ATOMIC_MCP_SIGN_IN_REQUIRED/i;
const TRANSIENT = /timed? ?out|timeout|ECONN|ENOTFOUND|EAI_AGAIN|fetch failed|network|socket|503|502|504|429|temporar|unavailable|not provisioned/i;

/** The error a refusal message stands for: sign-in, try-later, or final. */
function refusalError(message: string): Error {
  if (TOO_LARGE.test(message)) return new NexusRejectedError(message);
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

/** Wait for `promise`, but give up after `ms`. The promise is left running
 * (and its rejection handled) so a slow start still finishes for the next
 * caller instead of being thrown away. */
function waitAtMost<T>(promise: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  promise.catch(() => undefined);
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(onTimeout()), ms);
    timer.unref?.();
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

class HttpNexusClient implements NexusToolClient {
  private client: RemoteMcpClient | null = null;
  private ready: Promise<RemoteMcpClient> | null = null;

  private readonly spec: RemoteMcpSpec;
  private readonly handshakeMs: number;

  constructor(spec: RemoteMcpSpec, handshakeMs = NEXUS_HANDSHAKE_TIMEOUT_MS) {
    this.spec = spec;
    this.handshakeMs = handshakeMs;
  }

  /** One handshake, shared by every caller, on its own clock. A caller's
   * short timeout used to abort it for everyone. */
  private connect(): Promise<RemoteMcpClient> {
    this.ready ??= (async () => {
      const client = new RemoteMcpClient(this.spec);
      try {
        await client.initialize("Atomic Nexus writeback", AbortSignal.timeout(this.handshakeMs));
      } catch (error) {
        await client.close().catch(() => undefined);
        if (error instanceof McpHttpError) {
          const kind = classifyHttpFailure(error);
          if (kind === "auth") throw new NexusAuthError(`Nexus answered HTTP ${error.status ?? 401}`);
          throw new NexusInitializeError(error.status ? `Nexus answered HTTP ${error.status}` : error.message, kind);
        }
        if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) throw new NexusInitializeError("Nexus did not answer initialize in time", "timeout");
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

  async call(tool: string, args: Record<string, unknown>, timeoutMs = nexusCallTimeoutMs(args)): Promise<Record<string, unknown>> {
    const started = Date.now();
    try {
      const client = await waitAtMost(this.connect(), timeoutMs, () => new NexusConnectingError("Nexus is still connecting; not waiting longer for this call"));
      const left = Math.max(1, timeoutMs - (Date.now() - started));
      return parseToolResult(await client.request("tools/call", { name: tool, arguments: args }, AbortSignal.timeout(left)));
    } catch (error) {
      if (error instanceof NexusRejectedError || error instanceof NexusUnavailableError) throw error;
      // A dropped session must re-handshake next time.
      await this.reset();
      if (error instanceof McpHttpError) {
        const kind = classifyHttpFailure(error);
        if (kind === "auth") throw new NexusAuthError(`Nexus answered HTTP ${error.status ?? 401}`);
        if (error.status && error.status < 500 && ![408, 429].includes(error.status)) {
          throw new NexusRejectedError(`Nexus answered HTTP ${error.status}`);
        }
        throw new NexusUnavailableError(error.status ? `Nexus answered HTTP ${error.status}` : error.message, kind);
      }
      if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) throw new NexusUnavailableError(`Nexus did not answer ${tool} in time`, "timeout");
      throw new NexusUnavailableError(error instanceof Error ? error.message : String(error));
    }
  }

  async settle(): Promise<void> {
    await this.ready?.catch(() => undefined);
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

export interface StdioNexusOptions {
  /** A quiet bridge is stopped after this long (default 15 minutes). */
  idleMs?: number;
  /** The handshake's own timeout (default 30 seconds). */
  handshakeMs?: number;
  /** A bridge not heard from for this long is pinged before a call. */
  healthCheckAfterMs?: number;
  healthCheckTimeoutMs?: number;
  /** Told when the bridge process is up (with how long the handshake took)
   * and when a bridge that was up is stopped (with why). */
  onBridge?: (event: "started" | "stopped", detail: string) => void;
}

/** One long-lived child per server, started on first use and reused by every
 * call and every turn while Atomic runs. It stops only after a long quiet
 * spell (so an idle Atomic holds no extra process), is pinged before reuse
 * when it has been silent a while, and is started again if it died.
 *
 * Three rules keep it from being killed mid-handshake:
 *  - the handshake runs on its own clock; a caller's shorter timeout only
 *    stops that caller waiting (NexusConnectingError), never the child;
 *  - the idle timer is armed only when no call is in flight;
 *  - a retired client waits for a handshake under way (settle()). */
class StdioNexusClient implements NexusToolClient {
  private child: ReturnType<typeof spawnCli> | null = null;
  private ready: Promise<void> | null = null;
  private handshook = false;
  private lastHeardAt = 0;
  private inFlight = 0;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private idle: ReturnType<typeof setTimeout> | undefined;

  private readonly spec: StdioMcpSpec;
  private readonly log?: (message: string) => void;
  private readonly idleMs: number;
  private readonly handshakeMs: number;
  private readonly healthAfterMs: number;
  private readonly healthTimeoutMs: number;
  private readonly onBridge: StdioNexusOptions["onBridge"];

  constructor(spec: StdioMcpSpec, log?: (message: string) => void, options: StdioNexusOptions = {}) {
    this.spec = spec;
    this.log = log;
    this.idleMs = options.idleMs ?? NEXUS_BRIDGE_IDLE_MS;
    this.handshakeMs = options.handshakeMs ?? NEXUS_HANDSHAKE_TIMEOUT_MS;
    this.healthAfterMs = options.healthCheckAfterMs ?? NEXUS_HEALTH_CHECK_AFTER_MS;
    this.healthTimeoutMs = options.healthCheckTimeoutMs ?? HEALTH_CHECK_TIMEOUT_MS;
    this.onBridge = options.onBridge;
  }

  private env(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: augmentedPath() };
    stripWorkspaceCredentialEnv(env);
    for (const key of PROVIDER_CREDENTIAL_ENV) delete env[key];
    Object.assign(env, this.spec.env);
    return env;
  }

  private fail(error: Error, why = error.message): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    const child = this.child;
    const wasUp = this.handshook;
    this.child = null;
    this.ready = null;
    this.handshook = false;
    if (child) void killCliTree(child);
    if (child && wasUp) this.onBridge?.("stopped", why);
  }

  private send(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const child = this.child;
    if (!child) return Promise.reject(new NexusUnavailableError("Nexus bridge is not running", "bridge"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new NexusUnavailableError(`Nexus did not answer ${method} in time`, "timeout"));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new NexusUnavailableError("Nexus bridge closed", "bridge"));
      }
    });
  }

  /** The shared handshake: started once, on its own clock, for everyone. */
  private start(): Promise<void> {
    this.ready ??= (async () => {
      const began = Date.now();
      let child: ReturnType<typeof spawnCli>;
      try {
        child = spawnCli(this.spec.command, this.spec.args, { cwd: process.cwd(), env: this.env(), stdio: ["pipe", "pipe", "pipe"] });
      } catch {
        throw new NexusUnavailableError("Could not start the Nexus bridge", "bridge");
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
        this.lastHeardAt = Date.now();
        if (frame.error !== undefined) {
          const message = isRecord(frame.error) && typeof frame.error.message === "string" ? frame.error.message : "Nexus error";
          entry.reject(refusalError(message));
        } else entry.resolve(frame.result);
      });
      child.stdout.on("data", (chunk: Buffer) => splitter.push(chunk));
      let logged = 0;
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
        else this.fail(this.handshook ? new NexusUnavailableError(message, "bridge") : new NexusInitializeError(message, "bridge"));
      };
      child.once("error", () => gone("Nexus bridge failed"));
      child.once("close", (code: number | null) => gone("Nexus bridge stopped", code));
      await this.send("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "Atomic Nexus writeback", version: "1" },
      }, this.handshakeMs);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      this.handshook = true;
      this.lastHeardAt = Date.now();
      this.onBridge?.("started", `${this.lastHeardAt - began} ms`);
    })().catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      const kind = error instanceof NexusUnavailableError ? error.kind : undefined;
      this.fail(error instanceof Error ? error : new Error(message));
      throw error instanceof NexusInitializeError || error instanceof NexusAuthError ? error : new NexusInitializeError(message, kind);
    });
    return this.ready;
  }

  /** A bridge that has been silent a while may be wedged (a laptop that
   * slept, a connection that dropped). Ping it; if nothing answers, stop it
   * and start a fresh one before the call, instead of failing the call. Any
   * answer, even "unknown method", means it is alive. Never during a
   * handshake, and never under a call that is in flight: a bridge that is
   * sending a large file is silent for as long as the upload takes, and a
   * ping behind that upload is answered late. No ping is sent while a call
   * waits, and a ping that fails after another call went out leaves the
   * bridge alone; that call has its own time limit (call-time.ts). */
  private async ensureHealthy(): Promise<void> {
    if (!this.handshook || this.healthAfterMs <= 0 || this.pending.size > 0 || Date.now() - this.lastHeardAt < this.healthAfterMs) return;
    try {
      await this.send("ping", {}, this.healthTimeoutMs);
    } catch (error) {
      if (!(error instanceof NexusUnavailableError) || error.kind === "auth") return;
      if (this.pending.size > 0) {
        this.log?.(`Nexus bridge did not answer a health check (${describeNexusFailure(error)}) while a call is in flight; leaving it running`);
        return;
      }
      this.log?.(`Nexus bridge did not answer a health check (${describeNexusFailure(error)}); starting a fresh one`);
      this.fail(new NexusClientClosedError("Nexus bridge restarted after a failed health check"));
    }
  }

  private arm(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = undefined;
    if (this.inFlight > 0 || this.idleMs <= 0) return;
    this.idle = setTimeout(() => {
      if (this.inFlight === 0) void this.close("idle");
    }, this.idleMs);
    this.idle.unref?.();
  }

  async call(tool: string, args: Record<string, unknown>, timeoutMs = nexusCallTimeoutMs(args)): Promise<Record<string, unknown>> {
    const started = Date.now();
    this.inFlight += 1;
    this.arm();
    try {
      await waitAtMost(this.start(), timeoutMs, () => new NexusConnectingError("Nexus is still connecting; not waiting longer for this call"));
      await this.ensureHealthy();
      if (!this.child) await waitAtMost(this.start(), Math.max(1, timeoutMs - (Date.now() - started)), () => new NexusConnectingError("Nexus is still connecting; not waiting longer for this call"));
      return parseToolResult(await this.send("tools/call", { name: tool, arguments: args }, Math.max(1, timeoutMs - (Date.now() - started))));
    } finally {
      this.inFlight -= 1;
      this.arm();
    }
  }

  async settle(): Promise<void> {
    await this.ready?.catch(() => undefined);
  }

  async close(why = "closed"): Promise<void> {
    if (this.idle) clearTimeout(this.idle);
    this.idle = undefined;
    this.fail(new NexusClientClosedError("Nexus bridge closed"), why);
  }
}

/** Wraps a client so it can be retired: closed once the calls already on it
 * finish. A refreshed sign-in replaces the client every few minutes; closing
 * the old one at once failed every call still on it, which looked like an
 * outage to the shared wait (backoff.ts). */
export function retirable(client: NexusToolClient): NexusToolClient & { retire(): Promise<void> } {
  let inFlight = 0;
  let retiring = false;
  const closeIfDone = async (): Promise<void> => {
    if (!retiring || inFlight > 0) return;
    // Never close a bridge in the middle of its handshake: let it finish (it
    // has its own timeout), then close it if nothing new came in.
    await client.settle?.();
    if (retiring && inFlight === 0) await client.close().catch(() => undefined);
  };
  return {
    call: async (tool, args, timeoutMs) => {
      inFlight += 1;
      try {
        return await client.call(tool, args, timeoutMs);
      } finally {
        inFlight -= 1;
        void closeIfDone();
      }
    },
    close: (why) => client.close(why),
    settle: () => client.settle?.() ?? Promise.resolve(),
    retire: () => {
      retiring = true;
      return closeIfDone();
    },
  };
}

/** Stop using a replaced client: let its calls finish, then close it. */
export function retireNexusClient(client: NexusToolClient): Promise<void> {
  return "retire" in client && typeof client.retire === "function" ? (client.retire as () => Promise<void>)() : client.close();
}

/** A client for the configured `nexus` MCP server, or null when there is none. */
export function nexusClientFor(spec: McpServerSpec | undefined, log?: (message: string) => void, options: StdioNexusOptions = {}): NexusToolClient | null {
  if (!spec) return null;
  return retirable(isRemoteMcpServer(spec) ? new HttpNexusClient(spec, options.handshakeMs) : new StdioNexusClient(spec, log, options));
}
