import { readFileSync } from "node:fs";

// Like the CLI, retain the launch catalog after the driver removes the
// credential-bearing file at the end of the first turn.
const index = process.argv.indexOf("--mcp-config");
const names = index < 0 ? [] : Object.keys(JSON.parse(readFileSync(process.argv[index + 1]!, "utf8")).mcpServers ?? {});

/** CLI fixture's control plane, separate from user messages and tool calls. */
export function fakeClaudeMcpControl(raw: unknown): boolean {
  const frame = raw as { type?: string; request_id?: string; request?: { subtype?: string } } | null;
  if (frame?.type !== "control_request") return false;
  const response = frame.request?.subtype === "mcp_status" ? { mcpServers: names.map(name => ({ name, status: "connected" })) } : {};
  process.stdout.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: frame.request_id, response } }) + "\n");
  return true;
}
