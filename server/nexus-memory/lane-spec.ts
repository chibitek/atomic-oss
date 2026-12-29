// What each lane starts, and the longest call its bridge can carry.
//
// Both lanes start the configured `nexus` server exactly as it is configured,
// sign-in included: the same command, the same `--header` placeholder and the
// same token in the bridge's environment (server/chibitek-mcp-credentials.ts).
// Nothing about the sign-in is decided here.
//
// The one difference is the size of a single call. The mcp-remote bridge reads
// its stdin one JSON-RPC line at a time and holds at most 10 MiB of it
// (mcp-remote@0.14.3, STDIO_DEFAULT_MAX_BUFFER_SIZE). A longer line does not
// fail that one call: the bridge logs "ReadBuffer exceeded maximum size of
// 10485760 bytes", closes its stdin and exits, and every other call on it
// fails with it. A file travels as base64 inside one line, so a file over
// about 7.6 MB could never be sent, whatever time the call was given.
//
// So the bulk lane's bridge is started with ATOMIC_MCP_STDIN_MAX_BYTES, which
// Atomic's bundled bridge reads (scripts/build-chibitek-mcp-remote.mjs), and
// neither lane is ever handed a line longer than its bridge reads: such a
// call is refused on this computer instead (lane-clients.ts).
import type { McpServerSpec } from "../contracts.ts";
import { isRemoteMcpServer } from "../mcp-registry.ts";
import { MCP_NO_BROWSER_ENV, mcpRemoteTarget } from "../mcp-remote-bridge.ts";
import type { NexusLane } from "./lanes.ts";

/** What an mcp-remote bridge reads in one line unless told otherwise. */
export const MCP_REMOTE_STDIN_MAX_BYTES = 10 * 1024 * 1024;
/** The bundled bridge's environment variable for a longer line. */
export const MCP_STDIN_MAX_ENV = "ATOMIC_MCP_STDIN_MAX_BYTES";
/** What the bulk lane's bridge reads in one line: 40 MiB. The longest call
 * Nexus takes is 35,952,536 bytes (a 25 MiB file as base64 plus 1,000,000
 * bytes for the rest, outbox.ts NEXUS_FILE_MAX_BYTES), so every file that can
 * be queued fits. */
export const BULK_STDIN_MAX_BYTES = 40 * 1024 * 1024;
/** Kept free below a bridge's limit: the bridge counts what it holds plus the
 * chunk that just arrived (up to 64 KiB, which may hold the start of the next
 * line), and the line has a JSON-RPC envelope around the arguments. */
const LINE_MARGIN_BYTES = 256 * 1024;

export interface NexusLaneSpec {
  spec: McpServerSpec;
  /** The longest JSON-RPC line this lane's bridge reads; undefined when no
   * limit is known (a direct HTTP entry, or a stdio command that is not
   * mcp-remote). */
  maxLineBytes?: number;
}

/** The spec to start for one lane of the configured `nexus` server. */
export function nexusLaneSpec(spec: McpServerSpec, lane: NexusLane): NexusLaneSpec {
  if (isRemoteMcpServer(spec)) return { spec };
  const target = mcpRemoteTarget(spec);
  if (!target) return { spec };
  // An unbundled `npx mcp-remote` ignores the variable, so it keeps the
  // upstream limit and a larger file is refused before it is sent.
  if (lane !== "bulk" || !target.bundled) return { spec, maxLineBytes: MCP_REMOTE_STDIN_MAX_BYTES - LINE_MARGIN_BYTES };
  return {
    // Only the interactive lane's bridge may ever run a sign-in: this one
    // exits instead of opening a browser or taking the callback port.
    spec: { ...spec, env: { ...spec.env, [MCP_STDIN_MAX_ENV]: String(BULK_STDIN_MAX_BYTES), [MCP_NO_BROWSER_ENV]: "1" } },
    maxLineBytes: BULK_STDIN_MAX_BYTES - LINE_MARGIN_BYTES,
  };
}
