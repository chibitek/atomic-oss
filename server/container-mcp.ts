// Transparent stdio bridge into Cua Driver's official MCP server inside the
// Local VM. This process defines no tools and parses no MCP messages; the
// piping, drain-safe exit, and watchdog live in mcp-bridge.ts, shared with
// the VPS entry point.
import { cuaExecArgs } from "./container-computer.ts";
import { dockerEnvForColima } from "./colima-docker.ts";
import { augmentedPath } from "./env-path.ts";
import { runMcpBridge } from "./mcp-bridge.ts";
import { turnTokenReader } from "./turn-token.ts";

const [runtime, container, socket] = process.argv.slice(2);
if (!runtime || !["docker", "podman", "container"].includes(runtime)) {
  process.stderr.write("invalid Local VM runtime\n");
  process.exit(2);
}
if (!container || !/^[a-zA-Z0-9_.-]+$/.test(container) || !socket?.startsWith("/run/user/1000/")) {
  process.stderr.write("invalid Local VM connection\n");
  process.exit(2);
}

// The who-is-driving pair rides in env, not argv — argv is world-readable
// through `ps`, and the token guards a loopback endpoint.
const controlUrl = process.env.OMB_CONTROL_URL ?? "";
const controlToken = turnTokenReader(process.env, "OMB_CONTROL_TOKEN");
// A Local VM that must be created or recreated first is started by the
// turn's claim on its first screen call, so the bridge cannot reach Cua
// Driver at launch; it answers the handshake from the remembered tool list
// and connects on the first tool call instead.
const toolCache = process.env.OMB_TOOL_CACHE ?? "";
const deferConnect = process.env.OMB_DEFER_CONNECT === "1";

runMcpBridge({
  command: runtime,
  args: cuaExecArgs(["mcp", "--socket", socket], { container, interactive: true }),
  label: "Cua Driver",
  // On a Mac, docker always talks to Colima's socket, never to whatever
  // context Docker Desktop left active.
  ...(runtime === "docker" ? { env: dockerEnvForColima({ ...process.env, PATH: augmentedPath() }) } : {}),
  // No liveness watchdog: the runtime CLI talks to a local daemon and fails
  // fast on its own — there is no silent WAN peer to wedge on.
  ...(controlUrl && controlToken() ? { gate: { url: controlUrl, token: controlToken } } : {}),
  ...(toolCache ? { toolCache, deferConnect } : {}),
});
