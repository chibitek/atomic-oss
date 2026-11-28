// How a gated MCP server tells the harness that its sign-in worked or is
// missing, or that the server itself is broken: it would not start or never
// answered (`start-failed`), or it died mid-session (`crashed`). The broken
// kinds feed server/mcp-health.ts; the sign-in kinds server/mcp-auth-state.ts.
//
// The gate (server/mcp-gate.ts) is a child of the engine's CLI, not of this
// server, so its exit code never reaches the harness. It leaves one small
// file per outcome in a directory under the app's data dir instead; the
// harness drains them the next time it decides which servers a turn mounts.
// No token, URL or stderr ever goes in a signal: a name, a kind and a time.
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const MCP_SIGNAL_KINDS = ["ok", "sign-in-required", "start-failed", "crashed"] as const;
export type McpAuthSignalKind = (typeof MCP_SIGNAL_KINDS)[number];

export interface McpAuthSignal {
  name: string;
  kind: McpAuthSignalKind;
  at: number;
  /** The turn whose server broke, when the reporter knew it: the harness
   * tells that bot's Chief, the way a model fallback does. */
  threadId?: string;
}

const SUFFIX = ".signal.json";
const MAX_SIGNALS_PER_DRAIN = 256;

/** Best effort: a gate that cannot write a signal still relays its server. */
export function writeMcpAuthSignal(dir: string, signal: McpAuthSignal): void {
  if (!dir) return;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const safe = signal.name.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 40) || "mcp";
    const file = join(dir, `${signal.at}-${process.pid}-${safe}-${signal.kind}${SUFFIX}`);
    const temp = `${file}.tmp`;
    writeFileSync(temp, JSON.stringify(signal), { mode: 0o600 });
    renameSync(temp, file);
  } catch {
    /* the harness simply learns nothing from this start */
  }
}

/** Read and delete every finished signal, oldest first. */
export function drainMcpAuthSignals(dir: string): McpAuthSignal[] {
  let entries: string[];
  try {
    entries = readdirSync(dir).filter((entry) => entry.endsWith(SUFFIX)).slice(0, MAX_SIGNALS_PER_DRAIN);
  } catch {
    return [];
  }
  const signals: McpAuthSignal[] = [];
  for (const entry of entries) {
    const file = join(dir, entry);
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<McpAuthSignal>;
      if (typeof parsed.name === "string" && MCP_SIGNAL_KINDS.includes(parsed.kind as McpAuthSignalKind)
        && typeof parsed.at === "number" && Number.isFinite(parsed.at)) {
        signals.push({ name: parsed.name, kind: parsed.kind as McpAuthSignalKind, at: parsed.at,
          ...(typeof parsed.threadId === "string" && parsed.threadId ? { threadId: parsed.threadId } : {}) });
      }
    } catch {
      /* torn or foreign file: dropped below */
    }
    rmSync(file, { force: true });
  }
  return signals.sort((a, b) => a.at - b.at);
}
