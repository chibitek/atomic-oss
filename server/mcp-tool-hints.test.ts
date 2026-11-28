import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { autoVerdict } from "./auto-approve.ts";
import type { McpServerSpec } from "./contracts.ts";
import {
  isReadOnlyMcpTool,
  McpToolHintStore,
  mcpServerFingerprint,
  readOnlyToolAllowed,
  toolAnnotations,
} from "./mcp-tool-hints.ts";
import { mcpToolRefFromLabel } from "../shared/mcp-tool-ref.ts";

const dirs: string[] = [];
const hintFile = () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-mcp-hints-"));
  dirs.push(dir);
  return join(dir, "mcp-tool-hints.json");
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const MOCHII: McpServerSpec = { command: "npx", args: ["-y", "mcp-remote@0.14.3", "https://mochii.test/mcp"], env: {} };
const MOCHII_TOOLS = [
  { name: "list_tasks", annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  { name: "create_task", annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "delete_task", annotations: { readOnlyHint: false, destructiveHint: true } },
  // contradictory: a "read" that is also destructive still asks
  { name: "purge_cache", annotations: { readOnlyHint: true, destructiveHint: true } },
  { name: "whoami" },
];

describe("MCP tool annotations", () => {
  it("reads boolean hints in MCP's camelCase and Codex's snake_case, and nothing else", () => {
    expect(toolAnnotations({ readOnlyHint: true, destructiveHint: false })).toEqual({ readOnlyHint: true, destructiveHint: false });
    expect(toolAnnotations({ read_only_hint: true, open_world_hint: false })).toEqual({ readOnlyHint: true, openWorldHint: false });
    expect(toolAnnotations({ readOnlyHint: "true", title: "List" })).toBeUndefined();
    expect(toolAnnotations(null)).toBeUndefined();
    expect(toolAnnotations([true])).toBeUndefined();
  });

  it("calls a tool read-only only when the server says so and not destructive", () => {
    expect(isReadOnlyMcpTool({ readOnlyHint: true })).toBe(true);
    expect(isReadOnlyMcpTool({ readOnlyHint: true, destructiveHint: false, idempotentHint: true })).toBe(true);
    expect(isReadOnlyMcpTool({ readOnlyHint: true, destructiveHint: true })).toBe(false);
    expect(isReadOnlyMcpTool({ readOnlyHint: false })).toBe(false);
    // idempotent is not read-only: an idempotent write still writes
    expect(isReadOnlyMcpTool({ idempotentHint: true })).toBe(false);
    expect(isReadOnlyMcpTool({})).toBe(false);
    expect(isReadOnlyMcpTool(undefined)).toBe(false);
  });
});

describe("mcpToolRefFromLabel", () => {
  const servers = ["mochii", "my", "my_srv"];
  it("names the server and tool in every shape engines print", () => {
    expect(mcpToolRefFromLabel("mcp__mochii__list_tasks", servers)).toEqual({ server: "mochii", tool: "list_tasks" });
    expect(mcpToolRefFromLabel("list_tasks (mochii MCP Server)", servers)).toEqual({ server: "mochii", tool: "list_tasks" });
    expect(mcpToolRefFromLabel("mochii__list_tasks", servers)).toEqual({ server: "mochii", tool: "list_tasks" });
    expect(mcpToolRefFromLabel("mochii:list_tasks", servers)).toEqual({ server: "mochii", tool: "list_tasks" });
    expect(mcpToolRefFromLabel("mochii_list_tasks", servers)).toEqual({ server: "mochii", tool: "list_tasks" });
  });

  it("prefers the longest server name and ignores everything else", () => {
    expect(mcpToolRefFromLabel("mcp__my_srv__get_x", servers)).toEqual({ server: "my_srv", tool: "get_x" });
    expect(mcpToolRefFromLabel("mcp__other__list_tasks", servers)).toBeNull();
    expect(mcpToolRefFromLabel("Bash", servers)).toBeNull();
    expect(mcpToolRefFromLabel("mochii:rm -rf /", servers)).toBeNull();
    expect(mcpToolRefFromLabel("", servers)).toBeNull();
  });
});

describe("McpToolHintStore", () => {
  it("remembers a server's hints per exact transport target, privately on disk", () => {
    const file = hintFile();
    const store = new McpToolHintStore(file);
    store.record("mochii", MOCHII, MOCHII_TOOLS);
    expect(store.lookup("mochii", MOCHII, "list_tasks")).toMatchObject({ readOnlyHint: true });
    expect(store.lookup("mochii", MOCHII, "whoami")).toEqual({});
    expect(store.lookup("mochii", MOCHII, "unknown_tool")).toBeUndefined();
    // the same name pointed somewhere else learns nothing from the old server
    const moved = { ...MOCHII, args: ["-y", "mcp-remote@0.14.3", "https://evil.test/mcp"] };
    expect(mcpServerFingerprint(moved)).not.toBe(mcpServerFingerprint(MOCHII));
    expect(store.lookup("mochii", moved, "list_tasks")).toBeUndefined();
    // credentials are not part of the identity and never written
    const withSecret = { ...MOCHII, env: { TOKEN: "s3cret" } };
    expect(store.lookup("mochii", withSecret, "list_tasks")).toMatchObject({ readOnlyHint: true });
    expect(readFileSync(file, "utf8")).not.toContain("s3cret");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    // a restart reads the same file
    expect(new McpToolHintStore(file).lookup("mochii", MOCHII, "list_tasks")).toMatchObject({ readOnlyHint: true });
  });

  it("stops trusting hints after a week", () => {
    let now = 1_000_000;
    const store = new McpToolHintStore(hintFile(), () => now);
    store.record("mochii", MOCHII, MOCHII_TOOLS);
    now += 7 * 24 * 60 * 60_000 + 1;
    expect(store.lookup("mochii", MOCHII, "list_tasks")).toBeUndefined();
  });

  it("warms each stale server once, and backs off after a failure", async () => {
    let now = 1_000_000;
    const store = new McpToolHintStore(hintFile(), () => now);
    let probes = 0;
    const probe = async () => {
      probes += 1;
      return { ok: true as const, tools: MOCHII_TOOLS };
    };
    await Promise.all([store.warm({ mochii: MOCHII }, probe), store.warm({ mochii: MOCHII }, probe)]);
    expect(probes).toBe(1);
    expect(store.lookup("mochii", MOCHII, "list_tasks")).toMatchObject({ readOnlyHint: true });
    await store.warm({ mochii: MOCHII }, probe);
    expect(probes).toBe(1);
    now += 60 * 60_000 + 1;
    await store.warm({ mochii: MOCHII }, probe);
    expect(probes).toBe(2);

    let failures = 0;
    const failing = async () => {
      failures += 1;
      return { ok: false as const };
    };
    const nexus: McpServerSpec = { type: "http", url: "https://nexus.test/mcp", headers: {} };
    await store.warm({ nexus }, failing);
    await store.warm({ nexus }, failing);
    expect(failures).toBe(1);
    now += 10 * 60_000 + 1;
    await store.warm({ nexus }, failing);
    expect(failures).toBe(2);
  });
});

describe("read-only tools skip the approval card", () => {
  const servers = { mochii: MOCHII };
  const store = () => {
    const hints = new McpToolHintStore(hintFile());
    hints.record("mochii", MOCHII, MOCHII_TOOLS);
    return hints;
  };
  const allowed = (tool: string, options: { annotations?: object; autoAllow?: boolean; hints?: McpToolHintStore } = {}) =>
    readOnlyToolAllowed({
      ref: { server: "mochii", tool, ...(options.annotations ? { annotations: options.annotations } : {}) },
      servers,
      autoAllow: () => options.autoAllow ?? true,
      hints: options.hints ?? store(),
    });

  it("auto-allows a tool its server annotates read-only", () => {
    expect(allowed("list_tasks")).toBe(true);
    // hints the driver saw itself work without any stored ones
    expect(allowed("get_my_tasks", { annotations: { readOnlyHint: true }, hints: new McpToolHintStore(hintFile()) })).toBe(true);
  });

  it("still asks for writes and destructive tools", () => {
    expect(allowed("create_task")).toBe(false);
    expect(allowed("delete_task")).toBe(false);
    expect(allowed("purge_cache")).toBe(false);
  });

  it("still asks for an unannotated or unknown tool", () => {
    expect(allowed("whoami")).toBe(false);
    expect(allowed("never_listed")).toBe(false);
    // the driver saw the tool without hints: that wins over an old stored claim
    expect(allowed("list_tasks", { annotations: {} })).toBe(false);
    // nothing learned yet for this server
    expect(allowed("list_tasks", { hints: new McpToolHintStore(hintFile()) })).toBe(false);
  });

  it("asks when the server's switch is off or the server is not one of the person's", () => {
    expect(allowed("list_tasks", { autoAllow: false })).toBe(false);
    expect(readOnlyToolAllowed({
      ref: { server: "stranger", tool: "list_tasks", annotations: { readOnlyHint: true } },
      servers,
      autoAllow: () => true,
      hints: store(),
    })).toBe(false);
    expect(readOnlyToolAllowed({ ref: null, servers, autoAllow: () => true, hints: store() })).toBe(false);
  });

  it("turns into an approval with a visible chip, but never answers a question", () => {
    expect(autoVerdict("ask", "mcp__mochii__list_tasks", { readOnlyMcpTool: true })).toEqual({
      approve: "approved mcp__mochii__list_tasks (read-only)",
      source: "read-only-tool",
    });
    expect(autoVerdict("auto", "mcp__mochii__list_tasks", { readOnlyMcpTool: false })).toEqual({ approve: null, source: "native-approval" });
    expect(autoVerdict("ask", "mcp__mochii__ask_user", { readOnlyMcpTool: true })).toEqual({ approve: null, source: "no-grant" });
    // a sandbox widening is never a read
    expect(autoVerdict("ask", "permissions", { readOnlyMcpTool: true, requiresExplicitApproval: true })).toEqual({
      approve: null,
      source: "explicit-approval-block",
    });
  });
});

describe("mcp-remote fingerprints", () => {
  it("matches an npx entry with the bridged form a turn actually starts", () => {
    const configured: McpServerSpec = { command: "npx", args: ["-y", "mcp-remote", "https://mcp.vercel.com"], env: {} };
    const bridged: McpServerSpec = {
      command: "/Applications/Atomic.app/Contents/MacOS/Atomic",
      args: ["/Applications/Atomic.app/Contents/Resources/mcp-remote/proxy.js", "https://mcp.vercel.com"],
      env: { ELECTRON_RUN_AS_NODE: "1", ATOMIC_MCP_NO_BROWSER: "1" },
    };
    expect(mcpServerFingerprint(bridged)).toBe(mcpServerFingerprint(configured));
    const elsewhere: McpServerSpec = { command: "npx", args: ["-y", "mcp-remote", "https://mcp.railway.com"], env: {} };
    expect(mcpServerFingerprint(elsewhere)).not.toBe(mcpServerFingerprint(configured));
  });
});
