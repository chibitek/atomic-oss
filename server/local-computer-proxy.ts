// Near-side gate for the host CUA process. The descriptor and turn token
// travel in environment variables, never command-line arguments or logs.
import { runMcpBridge } from "./mcp-bridge.ts";
import { augmentedPath } from "./env-path.ts";
import { credentialFreeEnv } from "./child-env.ts";
import { computerToolRefusal } from "./atomic-live/tool-policy.ts";
import { turnTokenReader } from "./turn-token.ts";

const {
  OMB_CUA_COMMAND: command,
  OMB_CUA_ARGS: encodedArgs,
  OMB_CONTROL_URL: url,
  OMB_CONTROL_TOKEN: token,
  OMB_CONTROL_TOKEN_FILE: _tokenFile,
  ...childEnv
} = process.env;

let args: string[];
try {
  const parsed: unknown = JSON.parse(encodedArgs ?? "");
  const endpoint = new URL(url ?? "");
  if (!command?.trim() || command.includes("\0") ||
      !Array.isArray(parsed) || !parsed.every((arg) => typeof arg === "string" && !arg.includes("\0")) ||
      !token || !["http:", "https:"].includes(endpoint.protocol) ||
      !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname) || endpoint.username || endpoint.password) {
    throw new Error("invalid connection");
  }
  args = parsed;
} catch {
  process.stderr.write("invalid local computer proxy connection\n");
  process.exit(2);
}

runMcpBridge({
  command: command!,
  args,
  // Cua Driver needs no credentials; keys and tokens never reach it.
  env: credentialFreeEnv(childEnv, { PATH: augmentedPath() }),
  label: "Local Cua Driver",
  // open_app, focus_app, open_url and friends: the fast Mac tools next to the driver's own.
  localTools: process.platform === "darwin",
  // Atomic Live safety rules: no destructive command is typed into This computer.
  gate: { url: url!, token: turnTokenReader(process.env, "OMB_CONTROL_TOKEN"), policy: computerToolRefusal },
});
