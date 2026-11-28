// What the MCP gate (server/mcp-gate.ts) answers once its real server is
// gone: it would not start, never answered `initialize`, or died mid-session.
//
// The gate does not exit then. It stays up as an empty, healthy server: the
// engine's `initialize` succeeds, `tools/list` is empty, and a tool call that
// was in flight (or is made later from a cached list) gets a plain error
// result. Engines differ in what a dead stdio server does to a turn (an ACP
// agent may refuse or stall `session/new`, Claude Code and Codex carry on),
// so the gate makes every one of them see the same thing: a server with no
// tools, and a turn that goes on without it. The harness learns of the
// failure from the gate's signal and leaves the server out for a while
// (server/mcp-health.ts).
//
// Pure: frames in, frames out.
type Json = Record<string, unknown>;

/** How long the real server may take to answer `initialize` before the
 * gate answers for it. Below the engines' own MCP start timeouts (Codex and
 * Claude Code wait 30 s), so the gate answers first and the harness hears. */
export const GATE_START_TIMEOUT_MS = 25_000;

export function gateStartTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const ms = Number(env.OMB_GATE_START_TIMEOUT_MS);
  return Number.isFinite(ms) && ms > 0 ? ms : GATE_START_TIMEOUT_MS;
}

export type GateDownReason = "start-failed" | "crashed";

const LATEST_PROTOCOL = "2025-06-18";

function unavailableLine(name: string): string {
  return `The "${name}" tool server is not working right now, so its tools are unavailable. Carry on without them.`;
}

/** The answer to one client request while the real server is gone, or
 * undefined for a notification (nothing to answer). */
export function fallbackResponse(name: string, message: Json): Json | undefined {
  const id = message.id;
  if (id === undefined || id === null || typeof message.method !== "string") return undefined;
  const result = (value: unknown) => ({ jsonrpc: "2.0", id, result: value });
  switch (message.method) {
    case "initialize": {
      const params = message.params as Json | undefined;
      const protocolVersion = typeof params?.protocolVersion === "string" ? params.protocolVersion : LATEST_PROTOCOL;
      return result({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version: "unavailable" }, instructions: unavailableLine(name) });
    }
    case "ping": return result({});
    case "tools/list": return result({ tools: [] });
    case "resources/list": return result({ resources: [] });
    case "resources/templates/list": return result({ resourceTemplates: [] });
    case "prompts/list": return result({ prompts: [] });
    case "tools/call": return result({ content: [{ type: "text", text: unavailableLine(name) }], isError: true });
    default: return { jsonrpc: "2.0", id, error: { code: -32601, message: unavailableLine(name) } };
  }
}

/** The answer to a request the real server had taken but never answered
 * when it died. A tool call's outcome is unknown, and the model is told so. */
export function strandedResponse(name: string, message: Json): Json | undefined {
  if (message.method !== "tools/call") return fallbackResponse(name, message);
  return {
    jsonrpc: "2.0", id: message.id,
    result: {
      content: [{ type: "text", text: `The "${name}" tool server stopped while this tool was running, so whether it finished is unknown. Check before relying on it; this server's tools are unavailable for now.` }],
      isError: true,
    },
  };
}
