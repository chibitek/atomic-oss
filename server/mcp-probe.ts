import { augmentedPath } from "./env-path.ts";
import {
  PROVIDER_CREDENTIAL_ENV,
  stripWorkspaceCredentialEnv,
} from "./config.ts";
import { createLineSplitter } from "./mcp-bridge.ts";
import { chieosAccessNotice } from "./company-mcp-tenancy.ts";
import { McpHttpError, RemoteMcpClient } from "./mcp-http.ts";
import type { McpServerSpec, RemoteMcpSpec, StdioMcpSpec } from "./contracts.ts";
import { isRemoteMcpServer } from "./mcp-registry.ts";
import { toolAnnotations, type McpToolAnnotations } from "./mcp-tool-hints.ts";
import { killCliTree, spawnCli } from "./procs.ts";
import { exitMeansSignInRequired } from "./mcp-remote-bridge.ts";

export interface McpProbeTool {
  name: string;
  description?: string;
  /** The server's own boolean hints (readOnlyHint, destructiveHint, …). */
  annotations?: McpToolAnnotations;
  keyedRelayRegistration?: true;
}

/** Set on a failure that the same start would repeat a moment later:
 *  spawn     the command is missing or may not run
 *  exited    the program stopped with an error exit code before it answered
 *  protocol  it answered, but not with a valid MCP tools list
 * A slow start, a timeout, a dropped connection or a program that simply
 * stopped carries none: another try can fix those. */
export type McpProbeDeterministicFailure = "spawn" | "exited" | "protocol";

export type McpProbeResult =
  | { ok: true; tools: McpProbeTool[] }
  | { ok: false; error: string; notice?: string; signInRequired?: true; deterministic?: McpProbeDeterministicFailure };

/** May a discovery that failed be tried again within the same turn? The one
 * place that decides (mcp-turn.ts asks it): not when the server needs a
 * sign-in, refused access with a notice, or failed in a way that would repeat. */
export function probeRetryable(result: McpProbeResult): boolean {
  return result.ok || (!result.signInRequired && !result.notice && !result.deterministic);
}

const MAX_STDOUT_BYTES = 1_048_576;
const MAX_TOOLS = 100;
const DEFAULT_TIMEOUT_MS = 8_000;

function probeEnvironment(server: StdioMcpSpec): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: augmentedPath() };
  stripWorkspaceCredentialEnv(env);
  for (const key of PROVIDER_CREDENTIAL_ENV) delete env[key];
  Object.assign(env, server.env);
  return env;
}

function publicProbeError(kind: "spawn" | "timeout" | "protocol" | "closed" | "cancelled" | "signIn"): string {
  if (kind === "signIn") return "This server needs you to sign in again. Select Reconnect in Settings > Marketplace.";
  if (kind === "spawn") return "Could not start this command. Check that it is installed and executable.";
  if (kind === "timeout") return "The server did not answer in time.";
  if (kind === "closed") return "The server stopped before the MCP handshake finished.";
  if (kind === "cancelled") return "Connection test was cancelled.";
  return "The command did not return a valid MCP tools list.";
}

/** A failed probe in public words, marked when the same start would repeat it. */
function probeFailure(kind: "spawn" | "protocol"): McpProbeResult {
  return { ok: false, error: publicProbeError(kind), deterministic: kind };
}

function redactConfiguredValues(value: string, secrets: Record<string, string>): string {
  const alternatives = [...new Set(Object.values(secrets))].filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((secret) => secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return alternatives.length ? value.replace(new RegExp(alternatives.join("|"), "g"), "[redacted]") : value;
}

/** The bounded, redacted tool list the renderer may see. `secrets` are the
 * configured values (env or header values) a careless server might echo. */
function publicTools(raw: unknown[], secrets: Record<string, string>): McpProbeTool[] {
  const tools: McpProbeTool[] = [];
  for (const entry of raw.slice(0, MAX_TOOLS)) {
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as Record<string, unknown>;
    if (typeof candidate.name !== "string" || !candidate.name.trim()) continue;
    const schema = candidate.inputSchema as { properties?: { register?: { properties?: Record<string, unknown> } } } | undefined;
    const keyedRelayRegistration = candidate.name === "relay_list_bots" &&
      Object.hasOwn(schema?.properties?.register?.properties ?? {}, "client_bot_key");
    tools.push({
      ...(keyedRelayRegistration ? { keyedRelayRegistration: true as const } : {}),
      name: redactConfiguredValues(candidate.name, secrets).slice(0, 200),
      ...(typeof candidate.description === "string"
        ? { description: redactConfiguredValues(candidate.description, secrets).slice(0, 500) }
        : {}),
      ...(toolAnnotations(candidate.annotations) ? { annotations: toolAnnotations(candidate.annotations) } : {}),
    });
  }
  return tools;
}

/** Prove the MCP handshake and list the tools of one configured server,
 * whichever way it is reached. Neither path returns anything the renderer
 * must not see: child stderr, environment values, header values. */
export function probeMcpServer(
  server: McpServerSpec & { enabled?: boolean },
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<McpProbeResult> {
  return isRemoteMcpServer(server)
    ? probeRemoteMcpServer(server, timeoutMs, signal)
    : probeStdioMcpServer(server, timeoutMs, signal);
}

/** Connect to a remote server over its transport, bounded by the same
 * timeout as a command. HTTP status codes are safe to show and are the one
 * detail that tells a wrong token from a wrong address. */
async function probeRemoteMcpServer(
  server: RemoteMcpSpec,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<McpProbeResult> {
  if (signal?.aborted) return { ok: false, error: publicProbeError("cancelled") };
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const client = new RemoteMcpClient(server);
  try {
    await client.initialize("Atomic", combined);
    const result = await client.request("tools/list", {}, combined);
    const tools = result && typeof result === "object" ? (result as { tools?: unknown }).tools : undefined;
    if (!Array.isArray(tools)) return { ok: false, error: "The server did not return a valid MCP tools list.", deterministic: "protocol" };
    return { ok: true, tools: publicTools(tools, server.headers) };
  } catch (error) {
    if (signal?.aborted) return { ok: false, error: publicProbeError("cancelled") };
    if (timeout.aborted) return { ok: false, error: publicProbeError("timeout") };
    if (error instanceof McpHttpError && error.notice) return { ok: false, error: error.notice, notice: error.notice };
    if (error instanceof McpHttpError && error.kind === "status") {
      return { ok: false, error: `The server answered HTTP ${error.status}. Check the address and headers.` };
    }
    if (error instanceof McpHttpError && error.kind === "authentication") {
      return { ok: false, error: "The server needs a valid connection credential. Check the saved credential header and its permissions." };
    }
    if (error instanceof McpHttpError && error.kind === "protocol") {
      return { ok: false, error: "The server did not return a valid MCP tools list.", deterministic: "protocol" };
    }
    return { ok: false, error: "Could not reach this address. Check the URL and your network." };
  } finally {
    await client.close().catch(() => {});
  }
}

/** Start one stdio server long enough to prove the MCP handshake and list its
 * tools. It is always reaped, never inherits OpenMaus credentials, and never
 * returns child stderr or environment values to the renderer. */
function probeStdioMcpServer(
  server: StdioMcpSpec,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<McpProbeResult> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, error: publicProbeError("cancelled") });
      return;
    }

    let child: ReturnType<typeof spawnCli>;
    try {
      child = spawnCli(server.command, server.args, {
        cwd: process.cwd(),
        env: probeEnvironment(server),
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      resolve(probeFailure("spawn"));
      return;
    }

    let settled = false;
    let stdoutBytes = 0;
    // The last few KB of stderr, read only for a refusal's calm notice
    // (company-mcp-tenancy.ts); never returned as such.
    let stderrTail = "";
    let initialized = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => finish({ ok: false, error: publicProbeError("cancelled") });
    const finish = (outcome: McpProbeResult) => {
      if (settled) return;
      settled = true;
      const notice = outcome.ok ? undefined : chieosAccessNotice(stderrTail, server);
      const result: McpProbeResult = notice ? { ok: false, error: notice, notice } : outcome;
      stderrTail = "";
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      killCliTree(child);
      resolve(result);
    };
    const write = (frame: unknown) => {
      try {
        child.stdin.write(`${JSON.stringify(frame)}\n`);
      } catch {
        finish({ ok: false, error: publicProbeError("closed") });
      }
    };
    const splitter = createLineSplitter((line) => {
      if (settled || !line.trim()) return;
      let frame: unknown;
      try {
        frame = JSON.parse(line);
      } catch {
        return;
      }
      if (!frame || typeof frame !== "object") return;
      const value = frame as Record<string, unknown>;
      if (value.id === 1 && value.result && !initialized) {
        initialized = true;
        write({ jsonrpc: "2.0", method: "notifications/initialized" });
        write({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
        return;
      }
      // A bridge that relays the server's refusal as a JSON-RPC error.
      const relayedError = value.error as { message?: unknown } | undefined;
      const relayed = relayedError
        ? chieosAccessNotice(typeof relayedError.message === "string" ? relayedError.message : JSON.stringify(relayedError), server)
        : undefined;
      if (relayed) {
        finish({ ok: false, error: relayed, notice: relayed });
        return;
      }
      if (value.id !== 2) return;
      const result = value.result as { tools?: unknown } | undefined;
      if (!Array.isArray(result?.tools)) {
        finish(probeFailure("protocol"));
        return;
      }
      finish({ ok: true, tools: publicTools(result.tools, server.env) });
    });

    timer = setTimeout(() => {
      finish({ ok: false, error: publicProbeError("timeout") });
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        finish(probeFailure("protocol"));
        return;
      }
      splitter.push(chunk);
    });
    // Drain without retaining it. Child stderr often contains secrets or
    // arbitrary native logs and is not part of the MCP protocol.
    child.stderr.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-16_384);
    });
    child.once("error", () => finish(probeFailure("spawn")));
    // An error exit code is the program saying it cannot run as configured; a
    // clean exit or a signal (code null) may have been a bad moment.
    child.once("close", (code: number | null) => finish(exitMeansSignInRequired(code, stderrTail)
      ? { ok: false, error: publicProbeError("signIn"), signInRequired: true }
      : { ok: false, error: publicProbeError("closed"), ...(code ? { deterministic: "exited" as const } : {}) }));

    if (signal?.aborted) {
      onAbort();
      return;
    }

    write({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "Atomic", version: "probe" },
      },
    });
  });
}
