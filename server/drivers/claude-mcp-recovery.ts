import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { recoverMcpCatalog } from "../mcp-recovery.ts";
import { writeMcpAuthSignal } from "../mcp-auth-signal.ts";
import { mcpAuthSignalDir } from "../mcp-gate-config.ts";

/** The CLI's documented SDK control channel; no user prompt or tool is replayed. */
export function claudeMcpControl(child: ChildProcessWithoutNullStreams, request: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const requestId = randomUUID();
    let buffer = "";
    const finish = (error?: Error, value?: unknown) => {
      clearTimeout(timer); child.stdout.off("data", read); child.off("close", closed);
      if (error) reject(error); else resolve(value);
    };
    const closed = () => finish(new Error("Connector control channel closed"));
    const read = (chunk: Buffer | string) => {
      buffer += chunk.toString();
      if (buffer.length > 1_048_576) return finish(new Error("Connector control response too large"));
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        try {
          const frame = JSON.parse(line);
          if (frame?.type !== "control_response" || frame.response?.request_id !== requestId) continue;
          finish(frame.response.subtype === "success" ? undefined : new Error("Connector control request failed"), frame.response.response);
        } catch { /* unrelated stream frame */ }
      }
    };
    const timer = setTimeout(() => finish(new Error("Connector control request timed out")), 10_000);
    child.stdout.on("data", read); child.once("close", closed);
    try { child.stdin.write(JSON.stringify({ type: "control_request", request_id: requestId, request }) + "\n", (error) => { if (error) finish(new Error("Connector control write failed")); }); }
    catch { closed(); }
  });
}

export async function recoverClaudeMcpCatalog(options: {
  names: string[];
  threadId: string;
  request: (request: Record<string, unknown>) => Promise<unknown>;
  cancelled: () => boolean;
  notice: (text: string) => void;
  waits?: readonly number[];
  report?: (name: string, kind: "ok" | "start-failed") => void;
}): Promise<boolean> {
  if (!options.names.length) return true;
  let missing = options.names;
  let needsAuth = false;
  const result = await recoverMcpCatalog({
    cancelled: options.cancelled, waits: options.waits,
    ready: (names: string[]) => !names.length, retryable: () => !needsAuth,
    waiting: () => options.notice("A connector is missing from this session. Atomic is reconnecting it before starting the request."),
    retry: async () => { await Promise.all(missing.map(async serverName => { if (options.cancelled()) return; try { await options.request({ subtype: "mcp_reconnect", serverName }); } catch { /* recheck the live catalog */ } })); },
    check: async () => {
      needsAuth = false;
      try {
        let servers: Array<{name?: string; status?: string}> = [];
        // A new CLI reports pending while initializing even healthy servers.
        // Give startup a short grace period before declaring a failed attempt.
        for (let poll = 0; poll < 20; poll++) {
          if (options.cancelled()) return options.names;
          const result = await options.request({ subtype: "mcp_status" }) as { mcpServers?: typeof servers } | null;
          servers = Array.isArray(result?.mcpServers) ? result.mcpServers : [];
          if (!servers.some(server => server && options.names.includes(server.name ?? "") && server.status === "pending")) break;
          await delay(250);
        }
        needsAuth = servers.some(server => server && options.names.includes(server.name ?? "") && server.status === "needs-auth");
        missing = options.names.filter(name => !servers.some(server => server?.name === name && server.status === "connected"));
      } catch { missing = options.names; }
      return missing;
    },
  });
  if (!result || options.cancelled()) return false;
  const report = options.report ?? ((name, kind) => writeMcpAuthSignal(mcpAuthSignalDir(), { name, kind, threadId: options.threadId, at: Date.now() }));
  for (const name of options.names) report(name, result.includes(name) ? "start-failed" : "ok");
  if (result.length) options.notice(`Work blocked: connector tools missing after recovery: ${result.join(", ")}. Reconnect in Settings > Marketplace, then retry this request.`);
  return result.length === 0;
}
