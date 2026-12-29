import { setTimeout as delay } from "node:timers/promises";
import { recoverMcpCatalog } from "../mcp-recovery.ts";
import { writeMcpAuthSignal } from "../mcp-auth-signal.ts";
import { mcpAuthSignalDir } from "../mcp-gate-config.ts";

type Status = { name: string; toolsError?: unknown; runtimeStatus?: unknown; tools?: unknown };

/** Shorter than the shared 30 s + 90 s default: a turn should not stall for
 * minutes because a connector is slow. */
export const CODEX_MCP_RECOVERY_WAITS = [3_000, 7_000] as const;
/** A new app-server lists healthy servers as starting for a moment. Give
 * startup this long before an attempt counts as failed (Claude does the same). */
const STARTUP_GRACE_POLLS = 20;
const STARTUP_GRACE_POLL_MS = 250;
const STARTING = new Set(["starting", "notStarted"]);

/** One line naming every connector still missing, or "" when none is. */
export function codexMcpMissingNotice(missing: readonly string[]): string {
  if (!missing.length) return "";
  const list = missing.map((name) => '"' + name + '"').join(", ");
  return missing.length === 1
    ? "The " + list + " connector is not available in this session, so this request continues without it. Reconnect it in Settings > Marketplace if you need it."
    : missing.length + " connectors are not available in this session (" + list + "), so this request continues without them. Reconnect them in Settings > Marketplace if you need them.";
}

/** Check the engine's actual inventory, not a separate successful connection.
 * Empty tool catalogs are valid for resource-only servers. Never replay work.
 * Recovery never blocks the turn: a connector still missing afterwards is
 * left out, reported once in a single line, and the request goes on. */
export async function recoverCodexMcpCatalog(options: {
  mounts: ReadonlyMap<string, string>;
  threadId: string;
  nativeThreadId: string;
  request: (method: string, params: unknown, timeoutMs?: number) => Promise<unknown>;
  cancelled: () => boolean;
  waiting: () => void;
  waits?: readonly number[];
  /** one summary line for the connectors still missing after recovery */
  notice?: (text: string) => void;
  /** test seam for the startup grace poll interval */
  gracePollMs?: number;
  report?: (name: string, kind: "ok" | "start-failed") => void;
}): Promise<void> {
  if (!options.mounts.size) return;
  const report = options.report ?? ((name, kind) => writeMcpAuthSignal(mcpAuthSignalDir(), { name, kind, threadId: options.threadId, at: Date.now() }));
  let authenticationRequired = false;
  // Reload is applied at the next active turn. After queuing it, validate
  // the fresh configured catalog, not the old loaded thread's stale runtime.
  let refreshQueued = false;
  /** connectors whose own status says they failed (failed, or a tools error) */
  let failedItself = new Set<string>();
  let connected = new Set<string>();
  let readable = false;

  const listOnce = async (): Promise<{ servers: Status[]; complete: boolean }> => {
    const servers: Status[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const raw = await options.request("mcpServerStatus/list", { ...(refreshQueued ? {} : { threadId: options.nativeThreadId }), cursor, limit: 100 }, 10_000);
      const result = raw as { data?: Status[]; nextCursor?: string | null } | null;
      if (!Array.isArray(result?.data)) return { servers, complete: false };
      for (const server of result.data) if (server && typeof server.name === "string") servers.push(server);
      if (!result.nextCursor) return { servers, complete: true };
      if (typeof result.nextCursor !== "string" || cursors.has(result.nextCursor)) return { servers, complete: false };
      cursor = result.nextCursor;
      cursors.add(cursor);
    }
    return { servers, complete: false };
  };

  const missing = await recoverMcpCatalog({
    cancelled: options.cancelled, waiting: options.waiting, waits: options.waits ?? CODEX_MCP_RECOVERY_WAITS,
    retryable: () => !authenticationRequired,
    ready: (names: string[]) => names.length === 0,
    retry: async () => { try { await options.request("config/mcpServer/reload", undefined, 10_000); refreshQueued = true; } catch { /* bounded inventory recheck still runs */ } },
    check: async () => {
      authenticationRequired = false;
      failedItself = new Set();
      connected = new Set();
      readable = false;
      try {
        let listed = await listOnce();
        for (let poll = 0; poll < STARTUP_GRACE_POLLS; poll++) {
          if (options.cancelled()) break;
          const starting = listed.servers.some((server) => options.mounts.has(server.name) && typeof server.runtimeStatus === "string" && STARTING.has(server.runtimeStatus));
          if (!starting) break;
          await delay(options.gracePollMs ?? STARTUP_GRACE_POLL_MS);
          listed = await listOnce();
        }
        const found = new Set<string>();
        for (const server of listed.servers) {
          if (!options.mounts.has(server.name)) continue;
          if (server.runtimeStatus === "authenticationRequired") authenticationRequired = true;
          // a sign-in requirement is not a start failure; the sign-in state handles it
          const statusFailed = server.runtimeStatus !== "authenticationRequired" && (server.runtimeStatus === "failed" || Boolean(server.toolsError));
          if (!server.toolsError && server.tools && typeof server.tools === "object" && !Array.isArray(server.tools)
            && (server.runtimeStatus == null || server.runtimeStatus === "connected")) found.add(server.name);
          else if (statusFailed) failedItself.add(server.name);
        }
        readable = listed.complete;
        connected = found;
        return [...options.mounts].filter(([mount]) => !found.has(mount)).map(([, name]) => name);
      } catch { /* absence or an unreadable catalog is not a successful mount */ }
      return [...options.mounts.values()];
    },
  });
  if (!missing || options.cancelled()) return;
  // Only a connector that failed on its own is marked failed, and only one the
  // catalog showed connected is marked ok. A connector that was still starting,
  // absent, or unseen because the catalog could not be read keeps its state:
  // a slow start is not a failure, and must not back healthy connectors off.
  for (const [mount, name] of options.mounts) {
    if (failedItself.has(mount)) report(name, "start-failed");
    else if (readable && connected.has(mount)) report(name, "ok");
  }
  // an unreadable catalog says nothing about which connectors are missing
  if (missing.length && readable) options.notice?.(codexMcpMissingNotice(missing));
}
