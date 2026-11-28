import { describe, expect, it } from "vitest";

import { bridgeMcpRemote, exitMeansSignInRequired, mcpRemoteTarget, MCP_NO_BROWSER_ENV } from "./mcp-remote-bridge.ts";

const BRIDGE = "/Applications/Atomic.app/Contents/Resources/mcp-remote/proxy.js";
const EXEC = "/Applications/Atomic.app/Contents/MacOS/Atomic";
const background = { bridge: BRIDGE, execPath: EXEC, allowBrowser: false };

describe("mcpRemoteTarget", () => {
  it("recognizes npx mcp-remote with or without -y and a pinned version", () => {
    expect(mcpRemoteTarget({ command: "npx", args: ["-y", "mcp-remote", "https://mcp.railway.com"] })).toEqual({ url: "https://mcp.railway.com", extraArgs: [], bundled: false });
    expect(mcpRemoteTarget({ command: "/opt/homebrew/bin/npx", args: ["mcp-remote@0.14.3", "https://mcp.vercel.com", "--header", "X: y"] }))
      .toEqual({ url: "https://mcp.vercel.com", extraArgs: ["--header", "X: y"], bundled: false });
  });

  it("recognizes the bundled bridge", () => {
    expect(mcpRemoteTarget({ command: "/old/node", args: ["/old/resources/mcp-remote/proxy.js", "https://mochii-mcp.example.invalid/api/mcp"] }))
      .toEqual({ url: "https://mochii-mcp.example.invalid/api/mcp", extraArgs: [], bundled: true });
  });

  it("leaves other commands alone", () => {
    expect(mcpRemoteTarget({ command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] })).toBeNull();
    expect(mcpRemoteTarget({ command: "npx", args: ["-y", "mcp-remote-ish", "https://x.test"] })).toBeNull();
    expect(mcpRemoteTarget({ command: "npx", args: ["-y", "mcp-remote", "not-a-url"] })).toBeNull();
    expect(mcpRemoteTarget({ command: "node", args: ["/x/other/proxy.js", "https://x.test"] })).toBeNull();
  });
});

describe("bridgeMcpRemote", () => {
  it("runs an npx entry through the bundled bridge with no browser", () => {
    const spec = { command: "npx", args: ["-y", "mcp-remote", "https://mcp.railway.com", "--debug"], env: { KEEP: "1" }, enabled: true };
    expect(bridgeMcpRemote(spec, background)).toEqual({
      command: EXEC,
      args: [BRIDGE, "https://mcp.railway.com", "--debug", "--host", "localhost", "--auth-timeout", "300"],
      env: { KEEP: "1", ELECTRON_RUN_AS_NODE: "1", [MCP_NO_BROWSER_ENV]: "1" },
      enabled: true,
    });
  });

  it("lets a person's click open the browser, dropping a stale flag", () => {
    const spec = { command: "npx", args: ["mcp-remote", "https://mcp.vercel.com"], env: { [MCP_NO_BROWSER_ENV]: "1" } };
    const bridged = bridgeMcpRemote(spec, { ...background, allowBrowser: true });
    expect(bridged.env).toEqual({ ELECTRON_RUN_AS_NODE: "1" });
    expect(bridged.args).toEqual([BRIDGE, "https://mcp.vercel.com", "--host", "localhost", "--auth-timeout", "300"]);
  });

  it("keeps a bundled entry's command, script and brand with stable sign-in defaults", () => {
    const spec = { command: "/old/node", args: ["/old/resources/mcp-remote/proxy.js", "https://nexus.test/mcp"], env: { CHIBITEK_MCP_BRAND: "nexus" } };
    expect(bridgeMcpRemote(spec, background)).toEqual({
      command: "/old/node",
      args: ["/old/resources/mcp-remote/proxy.js", "https://nexus.test/mcp", "--host", "localhost", "--auth-timeout", "300"],
      env: { CHIBITEK_MCP_BRAND: "nexus", [MCP_NO_BROWSER_ENV]: "1" },
    });
  });

  it("pins unbundled fallback arguments and leaves unrelated servers alone", () => {
    const npx = { command: "npx", args: ["-y", "mcp-remote", "https://x.test"], env: {} };
    expect(bridgeMcpRemote(npx, { ...background, bridge: null })).toEqual({
      ...npx, args: [...npx.args, "--host", "localhost", "--auth-timeout", "300"],
    });
    const remote = { type: "http" as const, url: "https://x.test/mcp", headers: {} };
    expect(bridgeMcpRemote(remote, background)).toBe(remote);
    const other = { command: "uvx", args: ["mcp-server-time"], env: {} };
    expect(bridgeMcpRemote(other, background)).toBe(other);
  });

  it("keeps an explicit callback host and normalizes repeated starts once", () => {
    const spec = { command: "npx", args: ["-y", "mcp-remote", "https://example.test/mcp", "--host", "127.0.0.1"], env: {} };
    const bridged = bridgeMcpRemote(spec, background);
    expect(bridged.args).toEqual([BRIDGE, "https://example.test/mcp", "--host", "127.0.0.1", "--auth-timeout", "300"]);
    expect(bridgeMcpRemote(bridged, { ...background, allowBrowser: true }).args).toEqual(bridged.args);
  });

  it("does not modify the spec it was given", () => {
    const spec = { command: "npx", args: ["-y", "mcp-remote", "https://x.test"], env: { A: "1" } };
    const copy = structuredClone(spec);
    bridgeMcpRemote(spec, background);
    expect(spec).toEqual(copy);
  });
});

describe("exitMeansSignInRequired", () => {
  it("reads the bridge's exit code or its marker", () => {
    expect(exitMeansSignInRequired(77)).toBe(true);
    expect(exitMeansSignInRequired(1, "…\nATOMIC_MCP_SIGN_IN_REQUIRED: this server needs a browser sign-in.\n")).toBe(true);
    expect(exitMeansSignInRequired(1, "Error: connect ECONNREFUSED")).toBe(false);
    expect(exitMeansSignInRequired(null)).toBe(false);
  });
});
