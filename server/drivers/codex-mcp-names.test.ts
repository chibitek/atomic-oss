import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseTomlLite } from "../toml-lite.ts";
import {
  DISABLED_MCP_COMMAND,
  DISABLED_MCP_URL,
  codexConfigMcpServers,
  codexHomeFor,
  codexUserMcpOffArgs,
  mcpServerNamesInToml,
  noteCodexMcpStartup,
  mcpServersInToml,
  mountedMcpServerName,
} from "./codex-mcp-names.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true }); });

// The shape of a real desktop's config.toml: a remote server with a headers
// sub-table that the person switched off, a stdio server, a stdio server
// with an env sub-table, and one declared as an inline table.
const PERSONAL_CONFIG = `
model = "gpt-5"
[mcp_servers.Neon]
url = "https://mcp.neon.example/mcp"
enabled = false

[mcp_servers.Neon.http_headers]
Authorization = "Bearer synthetic-not-a-secret"

[mcp_servers.mochii]
url = "https://mochii.example/api/mcp"

[mcp_servers.mochii.http_headers]
Authorization = "Bearer synthetic-not-a-secret"

[mcp_servers.MCP_DOCKER]
command = "docker"
args = ["mcp", "gateway", "run"]

[mcp_servers.node_repl]
command = "/Applications/Example.app/node_repl"
[mcp_servers.node_repl.env]
CODEX_HOME = "/somewhere"

[mcp_servers]
inline_one = { command = "npx", args = ["-y", "x"] }
`;

/** What codex builds when every config layer is ignored and only the `-c`
 * overrides apply: its fallback after any config error. Each server must
 * still have a transport there, or the fallback fails as well. */
function overridesAlone(args: string[]): Record<string, Record<string, unknown>> {
  const lines: string[] = [];
  for (let i = 0; i < args.length; i += 2) {
    expect(args[i]).toBe("-c");
    lines.push(args[i + 1]!);
  }
  return parseTomlLite(lines.join("\n")).mcp_servers as Record<string, Record<string, unknown>>;
}

describe("mcpServerNamesInToml", () => {
  it("collects bare, quoted and sub-table headers and ignores everything else", () => {
    const toml = `
model = "gpt-5"
[mcp_servers.fibery]
url = "https://mcp-eu-svc.fibery.io/mcp"
  [ mcp_servers.google_ads-http ]
url = "https://example.test/mcp"
[mcp_servers."with space"]
command = "npx"
[mcp_servers.'single']
command = "npx"
[mcp_servers.nested.env]
TOKEN = "x"
[projects."/tmp/mcp_servers.decoy"]
trust_level = "trusted"
# [mcp_servers.commented]
`;
    expect([...mcpServerNamesInToml(toml)].sort()).toEqual(["fibery", "google_ads-http", "nested", "single", "with space"]);
  });

  it("returns nothing for a config without servers", () => {
    expect(mcpServerNamesInToml('model = "gpt-5"\n').size).toBe(0);
  });
});

describe("mcpServersInToml", () => {
  it("reads each server's transport and switch, sub-tables and inline tables included", () => {
    expect(Object.fromEntries(mcpServersInToml(PERSONAL_CONFIG))).toEqual({
      Neon: { transport: "http", enabled: false },
      mochii: { transport: "http", enabled: true },
      MCP_DOCKER: { transport: "stdio", enabled: true },
      node_repl: { transport: "stdio", enabled: true },
      inline_one: { transport: "stdio", enabled: true },
    });
  });

  it("keeps a name whose transport it cannot read, with none", () => {
    const servers = mcpServersInToml('[mcp_servers.half]\nenabled = true\n[mcp_servers.both]\nurl = "https://a.test"\ncommand = "x"\n');
    expect(servers.get("half")).toEqual({ transport: null, enabled: true });
    expect(servers.get("both")).toEqual({ transport: null, enabled: true });
  });
});

describe("codexHomeFor / codexConfigMcpServers", () => {
  it("reads config.toml from the child's CODEX_HOME, falling back to ~/.codex, and tolerates a missing file", () => {
    const home = mkdtempSync(join(tmpdir(), "omb-codex-names-"));
    dirs.push(home);
    mkdirSync(join(home, ".codex"));
    writeFileSync(join(home, ".codex", "config.toml"), '[mcp_servers.home_one]\nurl = "https://a.test"\n');
    const codexHome = join(home, "elsewhere");
    mkdirSync(codexHome);
    writeFileSync(join(codexHome, "config.toml"), '[mcp_servers.explicit]\ncommand = "x"\n');
    expect([...codexConfigMcpServers({ HOME: home }).keys()]).toEqual(["home_one"]);
    expect([...codexConfigMcpServers({ HOME: home, CODEX_HOME: codexHome }).keys()]).toEqual(["explicit"]);
    expect(codexConfigMcpServers({ HOME: home, CODEX_HOME: join(home, "missing") }).size).toBe(0);
  });

  it("resolves a relative CODEX_HOME against the child's working folder, as codex does", () => {
    const root = mkdtempSync(join(tmpdir(), "omb-codex-relative-"));
    dirs.push(root);
    const cwd = join(root, "workspace");
    mkdirSync(join(cwd, "account-home"), { recursive: true });
    writeFileSync(join(cwd, "account-home", "config.toml"), '[mcp_servers.account_only]\ncommand = "x"\n');
    expect(codexHomeFor({ CODEX_HOME: "account-home" }, cwd)).toBe(join(cwd, "account-home"));
    expect([...codexConfigMcpServers({ HOME: root, CODEX_HOME: "account-home" }, cwd).keys()]).toEqual(["account_only"]);
  });
});

describe("codexUserMcpOffArgs", () => {
  it("switches each server off with a stand-in of its own transport, and skips what it cannot or need not touch", () => {
    const servers = mcpServersInToml(PERSONAL_CONFIG);
    servers.set("with space", { transport: "stdio", enabled: true });
    servers.set("unknown", { transport: null, enabled: true });
    expect(codexUserMcpOffArgs(servers)).toEqual([
      // Neon is already off in config.toml: nothing to add
      "-c", `mcp_servers.mochii.url=${JSON.stringify(DISABLED_MCP_URL)}`, "-c", "mcp_servers.mochii.enabled=false",
      "-c", `mcp_servers.MCP_DOCKER.command=${JSON.stringify(DISABLED_MCP_COMMAND)}`, "-c", "mcp_servers.MCP_DOCKER.enabled=false",
      "-c", `mcp_servers.node_repl.command=${JSON.stringify(DISABLED_MCP_COMMAND)}`, "-c", "mcp_servers.node_repl.enabled=false",
      "-c", `mcp_servers.inline_one.command=${JSON.stringify(DISABLED_MCP_COMMAND)}`, "-c", "mcp_servers.inline_one.enabled=false",
    ]);
    expect(codexUserMcpOffArgs(new Map())).toEqual([]);
  });

  it("never leaves a server without a transport when codex falls back to the overrides alone", () => {
    const servers = overridesAlone(codexUserMcpOffArgs(mcpServersInToml(PERSONAL_CONFIG)));
    expect(Object.keys(servers).sort()).toEqual(["MCP_DOCKER", "inline_one", "mochii", "node_repl"]);
    for (const [name, table] of Object.entries(servers)) {
      expect(typeof table.url === "string" || typeof table.command === "string", name).toBe(true);
      expect(table.enabled, name).toBe(false);
    }
  });

  it("keeps the person's own transport kind, so the merge with config.toml stays valid", () => {
    const merged = parseTomlLite(PERSONAL_CONFIG).mcp_servers as Record<string, Record<string, unknown>>;
    for (const [name, table] of Object.entries(overridesAlone(codexUserMcpOffArgs(mcpServersInToml(PERSONAL_CONFIG))))) {
      const own = merged[name]!;
      expect("url" in table, name).toBe("url" in own);
      expect("command" in table, name).toBe("command" in own);
    }
  });
});

describe("mountedMcpServerName", () => {
  it("keeps a free name and moves a taken one aside deterministically", () => {
    expect(mountedMcpServerName("notes", new Set())).toBe("notes");
    expect(mountedMcpServerName("fibery", new Set(["fibery"]))).toBe("fibery_openmausbot");
    expect(mountedMcpServerName("fibery", new Set(["fibery", "fibery_openmausbot"]))).toBe("fibery_openmausbot2");
    expect(mountedMcpServerName("MCP_DOCKER", mcpServersInToml(PERSONAL_CONFIG))).toBe("MCP_DOCKER_openmausbot");
  });
});

describe("noteCodexMcpStartup", () => {
  const mounts = new Map([["vercel", "vercel"], ["mochii_openmausbot", "mochii"]]);
  const reported = (params: unknown) => {
    const out: Array<[string, string]> = [];
    noteCodexMcpStartup(params, mounts, (name, kind) => out.push([name, kind]));
    return out;
  };

  it("reports the person's servers by their configured name, as a gate would", () => {
    expect(reported({ name: "vercel", status: "failed", error: "MCP client for `vercel` failed to start: No such file or directory" })).toEqual([["vercel", "start-failed"]]);
    expect(reported({ name: "mochii_openmausbot", status: "ready" })).toEqual([["mochii", "ok"]]);
    expect(reported({ name: "vercel", status: "failed", failureReason: "reauthenticationRequired" })).toEqual([["vercel", "sign-in-required"]]);
  });

  it("ignores Atomic's own mounts, a start still in progress, and malformed updates", () => {
    expect(reported({ name: "agents", status: "failed" })).toEqual([]);
    expect(reported({ name: "vercel", status: "starting" })).toEqual([]);
    expect(reported(null)).toEqual([]);
  });
});
