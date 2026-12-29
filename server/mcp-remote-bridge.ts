// Every `mcp-remote` sign-in bridge a turn starts, run so that it can never
// open a browser on its own.
//
// mcp-remote opens the person's browser whenever it starts without a saved
// sign-in. Atomic starts one per configured server on every bot turn, sweep
// and tool-hint check, so a server whose sign-in was never finished opened a
// new tab each time (railway-2 on Oct 21, 2026). Background starts therefore
// run Atomic's bundled bridge with ATOMIC_MCP_NO_BROWSER=1: before starting
// OAuth or writing a verifier it exits with MCP_SIGN_IN_REQUIRED_EXIT, and the
// server is marked for a person to reconnect (server/mcp-auth-state.ts).
// Only Settings > Marketplace > MCP servers (Test, Reconnect) starts one that may open
// a browser.
//
// The person's config.json is never rewritten: the bridged form is worked out
// per start. The bundled bridge is mcp-remote@0.14.3, the same release the
// pinned `npx -y mcp-remote@0.14.3` entries run, so both read the same saved
// sign-ins in ~/.mcp-auth.
import { basename, dirname } from "node:path";

import type { McpServerSpec, StdioMcpSpec } from "./contracts.ts";

/** The bundled bridge's exit code when it needed a browser sign-in and was
 * told not to open one (EX_NOPERM). */
export const MCP_SIGN_IN_REQUIRED_EXIT = 77;
export const MCP_SIGN_IN_TIMEOUT_MS = 300_000;
/** Set on a bridge's environment: never open a browser, exit instead. */
export const MCP_NO_BROWSER_ENV = "ATOMIC_MCP_NO_BROWSER";
/** The line the bundled bridge writes to stderr before that exit. */
export const MCP_SIGN_IN_REQUIRED_MARKER = "ATOMIC_MCP_SIGN_IN_REQUIRED";

/** What an mcp-remote invocation points at, whichever way it is written. */
export interface McpRemoteTarget {
  url: string;
  /** Arguments after the URL (`--header`, `--transport`, …), kept verbatim. */
  extraArgs: string[];
  /** Already Atomic's bundled bridge (…/mcp-remote/proxy.js). */
  bundled: boolean;
}

const NPX = /^(npx|npx\.cmd|npx\.exe)$/i;
const PACKAGE = /^mcp-remote(@[A-Za-z0-9._-]+)?$/;
const URL_ARG = /^https?:\/\//i;

function isBundledBridgePath(value: string): boolean {
  return basename(value) === "proxy.js" && basename(dirname(value)) === "mcp-remote";
}

/** The mcp-remote server a stdio entry runs, or null when it is anything
 * else. Recognises `npx [-y|--yes] mcp-remote[@version] <url> …` and Atomic's
 * own `<node> …/mcp-remote/proxy.js <url> …`. */
export function mcpRemoteTarget(spec: Pick<StdioMcpSpec, "command" | "args">): McpRemoteTarget | null {
  const args = Array.isArray(spec.args) ? spec.args : [];
  if (typeof spec.command !== "string" || !spec.command) return null;
  if (NPX.test(basename(spec.command.replace(/\\/g, "/")))) {
    let index = 0;
    while (index < args.length && (args[index] === "-y" || args[index] === "--yes")) index += 1;
    if (!PACKAGE.test(args[index] ?? "")) return null;
    const url = args[index + 1];
    if (typeof url !== "string" || !URL_ARG.test(url)) return null;
    return { url, extraArgs: args.slice(index + 2), bundled: false };
  }
  if (typeof args[0] === "string" && isBundledBridgePath(args[0])) {
    const url = args[1];
    if (typeof url !== "string" || !URL_ARG.test(url)) return null;
    return { url, extraArgs: args.slice(2), bundled: true };
  }
  return null;
}

export interface BridgeOptions {
  /** This release's bundled bridge, or null when it is not built (a dev
   * checkout before `pnpm build:mcp-remote`). */
  bridge: string | null;
  /** The runtime that runs the bridge: the app's own Electron-as-Node. */
  execPath: string;
  /** Only a person's own click in Settings may open a browser. */
  allowBrowser: boolean;
}

/** The spec to start for one configured server. Anything that is not an
 * mcp-remote bridge comes back unchanged (the same object). */
export function bridgeMcpRemote<T extends McpServerSpec>(spec: T, options: BridgeOptions): T {
  if ("url" in spec) return spec;
  const target = mcpRemoteTarget(spec);
  if (!target) return spec;
  // A stable redirect host prevents saved OAuth clients becoming invalid when
  // an upstream/platform default changes. Preserve an explicitly configured host.
  const extraArgs = target.extraArgs.includes("--host")
    ? [...target.extraArgs]
    : [...target.extraArgs, "--host", "localhost"];
  if (!extraArgs.includes("--auth-timeout")) extraArgs.push("--auth-timeout", String(MCP_SIGN_IN_TIMEOUT_MS / 1_000));
  const noBrowser: Record<string, string> = options.allowBrowser ? {} : { [MCP_NO_BROWSER_ENV]: "1" };
  const env = { ...spec.env };
  // A stale flag from an older start must not outlive a person's click.
  if (options.allowBrowser) delete env[MCP_NO_BROWSER_ENV];
  // A bundled entry keeps its own script: the desktop app already repoints
  // it at the current Resources copy on launch (electron/chibitek-defaults.mjs).
  if (target.bundled) return { ...spec, args: [spec.args[0], target.url, ...extraArgs], env: { ...env, ...noBrowser } };
  // Keep the redirect stable even in a dev checkout without a built bridge.
  // The unbundled command retains its existing browser behavior.
  if (!options.bridge) return { ...spec, args: [...spec.args.slice(0, spec.args.length - target.extraArgs.length), ...extraArgs] };
  return {
    ...spec,
    command: options.execPath,
    args: [options.bridge, target.url, ...extraArgs],
    env: { ...env, ELECTRON_RUN_AS_NODE: "1", ...noBrowser },
  };
}

/** Did a bridge's exit (code and the tail of its stderr) mean "needs a
 * browser sign-in"? */
export function exitMeansSignInRequired(code: number | null, stderrTail = ""): boolean {
  return code === MCP_SIGN_IN_REQUIRED_EXIT || stderrTail.includes(MCP_SIGN_IN_REQUIRED_MARKER);
}
