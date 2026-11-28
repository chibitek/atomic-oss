import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  importScannedServers,
  looksSecret,
  maskArgs,
  mcpTargetKey,
  publicDetected,
  scanMcpSources,
  type ScannedServer,
} from "./mcp-import-detect.ts";

const homes: string[] = [];
function home(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "omb-mcp-detect-"));
  homes.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}
afterEach(() => {
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// synthetic credentials: none of these may ever reach a detect response
const SECRETS = {
  github: "ghp_FAKEsyntheticTOKEN0000000000000000",
  bearer: "Bearer syntheticBearerValue1234567890abcd",
  apiKey: "sk-synthetic-api-key-0000000000000000",
  query: "q7Xsynthetic9QueryToken000000",
  arg: "sbp_synthetic0access0token00000000000",
  codexEnv: "codexSyntheticEnvSecret12345678",
  yaml: "yamlSyntheticSecretValue0987654321",
};

const scan = (dir: string, platform: NodeJS.Platform = "darwin") =>
  scanMcpSources({ home: dir, env: { HOME: dir }, platform });
const byName = (servers: ScannedServer[], name: string) => servers.find((server) => server.name === name);

describe("detecting MCP servers from other AI tools", () => {
  it("reads Claude Code's top-level and per-project servers", () => {
    const { servers, sources } = scan(home({
      ".claude.json": JSON.stringify({
        mcpServers: { github: { command: "npx", args: ["-y", "@example/github-mcp"], env: { GITHUB_TOKEN: SECRETS.github } } },
        projects: { "/work/app": { mcpServers: { docs: { type: "http", url: "https://docs.test/mcp", headers: { Authorization: SECRETS.bearer } } } } },
      }),
    }));
    expect(byName(servers, "github")).toMatchObject({
      spec: { command: "npx", args: ["-y", "@example/github-mcp"], env: { GITHUB_TOKEN: SECRETS.github } },
      sources: [{ id: "claude-code", label: "Claude Code" }],
    });
    expect(byName(servers, "docs")).toMatchObject({
      spec: { type: "http", url: "https://docs.test/mcp", headers: { Authorization: SECRETS.bearer } },
      sources: [{ id: "claude-code", detail: "/work/app" }],
    });
    expect(sources.find((source) => source.id === "claude-code")).toMatchObject({ state: "found", servers: 2 });
  });

  it("reads Claude Desktop, Cursor and Windsurf mcpServers blocks", () => {
    const { servers } = scan(home({
      "Library/Application Support/Claude/claude_desktop_config.json": JSON.stringify({ mcpServers: { fs: { command: "npx", args: ["-y", "@example/fs"] } } }),
      ".cursor/mcp.json": JSON.stringify({ mcpServers: { linear: { url: "https://linear.test/mcp" } } }),
      ".codeium/windsurf/mcp_config.json": JSON.stringify({ mcpServers: { ctx: { serverUrl: "https://ctx.test/mcp", headers: { "X-Api-Key": SECRETS.apiKey } } } }),
    }));
    expect(byName(servers, "fs")).toMatchObject({ spec: { command: "npx" }, sources: [{ id: "claude-desktop" }] });
    expect(byName(servers, "linear")).toMatchObject({ spec: { type: "http", url: "https://linear.test/mcp" }, sources: [{ id: "cursor" }] });
    expect(byName(servers, "ctx")).toMatchObject({ spec: { type: "http", headers: { "X-Api-Key": SECRETS.apiKey } }, sources: [{ id: "windsurf" }] });
  });

  it("finds Claude Desktop under APPDATA on Windows", () => {
    const dir = home({ "Roaming/Claude/claude_desktop_config.json": JSON.stringify({ mcpServers: { fs: { command: "fs-mcp" } } }) });
    const { servers } = scanMcpSources({ home: dir, env: { APPDATA: join(dir, "Roaming") }, platform: "win32" });
    expect(byName(servers, "fs")?.sources).toEqual([{ id: "claude-desktop", label: "Claude Desktop" }]);
  });

  it("reads Codex config.toml tables, sub-tables and inline tables", () => {
    const { servers } = scan(home({
      ".codex/config.toml": [
        'model = "gpt-5"',
        "",
        "[mcp_servers.notes]",
        'command = "npx"',
        "args = [",
        '  "-y",',
        '  "@example/notes", # trailing comment',
        "]",
        "",
        "[mcp_servers.notes.env]",
        `NOTES_TOKEN = "${SECRETS.codexEnv}"`,
        "",
        '[mcp_servers."remote-docs"]',
        'url = "https://remote-docs.test/mcp"',
        "enabled = false",
        `http_headers = { "X-Key" = "${SECRETS.apiKey}" }`,
        'bearer_token_env_var = "DOCS_TOKEN"',
        "",
        "[mcp_servers.shell]",
        "command = 'shell-mcp'",
        'env_vars = ["SHELL_TOKEN"]',
        "",
        "[mcp_servers.shell.tools.run]",
        'approval_mode = "prompt"',
        "",
        "[profiles.fast]",
        'model = "gpt-5-mini"',
      ].join("\n"),
    }));
    expect(byName(servers, "notes")).toMatchObject({
      spec: { command: "npx", args: ["-y", "@example/notes"], env: { NOTES_TOKEN: SECRETS.codexEnv } },
      sources: [{ id: "codex", label: "Codex" }],
    });
    expect(byName(servers, "remote-docs")).toMatchObject({
      spec: { type: "http", url: "https://remote-docs.test/mcp", headers: { "X-Key": SECRETS.apiKey } },
      notes: [{ code: "disabledInSource" }, { code: "envFromEnvironment", keys: ["Authorization"] }],
    });
    expect(byName(servers, "shell")).toMatchObject({
      spec: { command: "shell-mcp", args: [], env: {} },
      notes: [{ code: "envFromEnvironment", keys: ["SHELL_TOKEN"] }],
    });
  });

  it("reads Qwen Code and Gemini CLI settings, where a bare url is SSE", () => {
    const { servers } = scan(home({
      ".qwen/settings.json": JSON.stringify({ mcpServers: { legacy: { url: "https://legacy.test/sse" }, stream: { httpUrl: "https://stream.test/mcp" } } }),
      ".gemini/settings.json": JSON.stringify({ theme: "dark", mcpServers: { local: { command: "gemini-tool", args: ["--stdio"], env: { MODE: "fast" } } } }),
    }));
    expect(byName(servers, "legacy")).toMatchObject({ spec: { type: "sse", url: "https://legacy.test/sse" }, sources: [{ id: "qwen", label: "Qwen Code" }] });
    expect(byName(servers, "stream")).toMatchObject({ spec: { type: "http" }, sources: [{ id: "qwen" }] });
    expect(byName(servers, "local")).toMatchObject({ spec: { command: "gemini-tool", env: { MODE: "fast" } }, sources: [{ id: "gemini", label: "Gemini CLI" }] });
  });

  it("reads Antigravity's mcp_config.json, noting servers switched off there", () => {
    const { servers } = scan(home({
      ".gemini/antigravity/mcp_config.json": JSON.stringify({ mcpServers: {
        supabase: { command: "npx", args: ["-y", "@supabase/mcp-server-supabase", "--access-token", SECRETS.arg], disabled: true },
        context7: { serverUrl: "https://mcp.context7.test/mcp" },
      } }),
    }));
    expect(byName(servers, "supabase")).toMatchObject({ notes: [{ code: "disabledInSource" }], sources: [{ id: "antigravity", label: "Antigravity" }] });
    expect(byName(servers, "context7")).toMatchObject({ spec: { type: "http", url: "https://mcp.context7.test/mcp" } });
  });

  it("reads OpenCode's mcp block, local commands as one array", () => {
    const { servers } = scan(home({
      ".config/opencode/opencode.json": JSON.stringify({ mcp: {
        railway: { type: "local", command: ["railway", "mcp"], environment: { RAILWAY_TOKEN: SECRETS.apiKey }, enabled: true },
        neon: { type: "remote", url: "https://neon.test/mcp", headers: { Authorization: SECRETS.bearer } },
      } }),
    }));
    expect(byName(servers, "railway")).toMatchObject({ spec: { command: "railway", args: ["mcp"], env: { RAILWAY_TOKEN: SECRETS.apiKey } }, sources: [{ id: "opencode" }] });
    expect(byName(servers, "neon")).toMatchObject({ spec: { type: "http", headers: { Authorization: SECRETS.bearer } } });
  });

  it("reads Hermes and Atomic Engine config.yaml mcp_servers", () => {
    const { servers } = scan(home({
      ".hermes/config.yaml": [
        "model: gpt-5",
        "mcp_servers:",
        "  Mochii MCP Server:",
        "    command: npx",
        "    args: [\"-y\", \"mcp-remote\", \"https://mochii.test/api/mcp\"]",
        "  figma:",
        "    url: https://figma.test/mcp",
        "    auth: oauth",
        "    enabled: false",
      ].join("\n"),
      ".atomic/config.yaml": [
        "mcp_servers:",
        "  vault:",
        "    command: vault-mcp",
        "    env:",
        `      VAULT_TOKEN: ${SECRETS.yaml}`,
      ].join("\n"),
    }));
    expect(byName(servers, "Mochii MCP Server")).toMatchObject({ spec: { command: "npx" }, sources: [{ id: "hermes", label: "Hermes" }] });
    expect(byName(servers, "figma")).toMatchObject({ spec: { type: "http" }, notes: [{ code: "disabledInSource" }] });
    expect(byName(servers, "vault")).toMatchObject({ spec: { env: { VAULT_TOKEN: SECRETS.yaml } }, sources: [{ id: "atomic-engine", label: "Atomic Engine" }] });
  });

  it("reads VS Code's JSONC mcp.json, leaving input placeholders behind", () => {
    const { servers } = scan(home({
      "Library/Application Support/Code/User/mcp.json": `{
        // user-level MCP servers
        "inputs": [{ "id": "token", "type": "promptString", "password": true }],
        "servers": {
          "gh": { "type": "stdio", "command": "gh-mcp", "env": { "GH_TOKEN": "\${input:token}", "MODE": "ro" } },
          "api": { "type": "sse", "url": "https://api.test/sse", }, /* trailing comma */
        },
      }`,
    }));
    expect(byName(servers, "gh")).toMatchObject({ spec: { command: "gh-mcp", env: { MODE: "ro" } }, notes: [{ code: "placeholder", keys: ["GH_TOKEN"] }] });
    expect(byName(servers, "api")).toMatchObject({ spec: { type: "sse", url: "https://api.test/sse" }, sources: [{ id: "vscode", label: "VS Code" }] });
  });

  it("tolerates missing and malformed files", () => {
    const { servers, sources } = scan(home({
      ".cursor/mcp.json": "{ not json",
      ".codex/config.toml": "[mcp_servers.ok]\ncommand = \"ok-mcp\"\nthis line = = broken\n[mcp_servers.also]\ncommand = \"also-mcp\"\n",
      ".hermes/config.yaml": "mcp_servers: [unclosed",
    }));
    expect(sources.find((source) => source.id === "cursor")?.state).toBe("unreadable");
    expect(sources.find((source) => source.id === "hermes")?.state).toBe("unreadable");
    expect(sources.find((source) => source.id === "windsurf")?.state).toBe("missing");
    expect(servers.map((server) => server.name).sort()).toEqual(["also", "ok"]);
  });
});

describe("dedupe and masking", () => {
  it("merges the same server found in several tools, by URL or by command", () => {
    const { servers } = scan(home({
      ".hermes/config.yaml": "mcp_servers:\n  mochii:\n    command: npx\n    args: [\"-y\", \"mcp-remote@0.3.0\", \"https://mochii.test/api/mcp/\"]\n",
      ".codex/config.toml": "[mcp_servers.mochii]\nurl = \"https://MOCHII.test/api/mcp\"\n",
      ".cursor/mcp.json": JSON.stringify({ mcpServers: { notes: { command: "npx", args: ["@example/notes"] } } }),
      ".gemini/settings.json": JSON.stringify({ mcpServers: { "my-notes": { command: "npx", args: ["-y", "@example/notes"] } } }),
    }));
    const mochii = servers.filter((server) => server.name === "mochii");
    expect(mochii).toHaveLength(1);
    expect(mochii[0]!.sources.map((source) => source.id).sort()).toEqual(["codex", "hermes"]);
    // the sign-in bridge wins over the bare URL for the same server
    expect(mochii[0]!.spec).toMatchObject({ command: "npx" });
    const notes = servers.filter((server) => server.name === "notes" || server.name === "my-notes");
    expect(notes).toHaveLength(1);
    expect(notes[0]!.sources.map((source) => source.id)).toEqual(["cursor", "gemini"]);
    expect(mcpTargetKey({ command: "npx", args: ["-y", "mcp-remote@0.14.3", "https://mochii.test/api/mcp"], env: {} }))
      .toBe(mcpTargetKey({ type: "http", url: "https://mochii.test/api/mcp", headers: {} }));
  });

  it("never lets a secret value leave the server in the detect response", () => {
    const { servers } = scan(home({
      ".claude.json": JSON.stringify({ mcpServers: {
        github: { command: "npx", args: ["-y", "@example/github", `--token=${SECRETS.github}`], env: { GITHUB_TOKEN: SECRETS.github, MODE: "read-only" } },
        docs: { type: "http", url: `https://docs.test/mcp?api_key=${SECRETS.query}`, headers: { Authorization: SECRETS.bearer } },
        bridge: { command: "npx", args: ["-y", "mcp-remote", "https://bridge.test/mcp", "--header", `Authorization: ${SECRETS.bearer}`] },
      } }),
      ".gemini/antigravity/mcp_config.json": JSON.stringify({ mcpServers: { supa: { command: "npx", args: ["@supabase/mcp", "--access-token", SECRETS.arg] } } }),
      ".codex/config.toml": `[mcp_servers.notes]\ncommand = "notes"\nenv = { NOTES_TOKEN = "${SECRETS.codexEnv}" }\n`,
      ".atomic/config.yaml": `mcp_servers:\n  vault:\n    command: vault-mcp\n    args: ["${SECRETS.apiKey}"]\n    env:\n      VAULT_TOKEN: ${SECRETS.yaml}\n`,
    }));
    const detected = publicDetected(servers, {});
    const json = JSON.stringify(detected);
    for (const secret of Object.values(SECRETS)) {
      expect(json).not.toContain(secret);
      expect(json).not.toContain(secret.replace(/^Bearer /, ""));
    }
    // "read-only" is an environment VALUE, and values never leave either
    expect(json).not.toContain("read-only");
    expect(detected.find((server) => server.name === "github")).toMatchObject({
      transport: "stdio",
      target: "npx -y @example/github --token=••••",
      envKeys: ["GITHUB_TOKEN", "MODE"],
    });
    expect(detected.find((server) => server.name === "docs")).toMatchObject({
      transport: "http",
      target: "https://docs.test/mcp?api_key=••••",
      headerKeys: ["Authorization"],
    });
    expect(detected.find((server) => server.name === "bridge")?.target).toBe("npx -y mcp-remote https://bridge.test/mcp --header Authorization: ••••");
    expect(detected.find((server) => server.name === "supa")?.target).toBe("npx @supabase/mcp --access-token ••••");
  });

  it("masks credential-shaped arguments but keeps ordinary ones readable", () => {
    expect(maskArgs(["-y", "@scope/pkg", "--port", "8080", "API_KEY=abc", "--profile=work"])).toEqual([
      "-y", "@scope/pkg", "--port", "8080", "API_KEY=••••", "--profile=work",
    ]);
    expect(looksSecret("docs.example.com")).toBe(false);
    expect(looksSecret("@modelcontextprotocol/server-github")).toBe(false);
    expect(looksSecret(SECRETS.github)).toBe(true);
  });

  it("marks servers Atomic already has, whatever form they were added in", () => {
    const { servers } = scan(home({
      ".codex/config.toml": "[mcp_servers.mochii]\nurl = \"https://mochii.test/api/mcp\"\n[mcp_servers.fresh]\ncommand = \"fresh-mcp\"\n",
    }));
    const detected = publicDetected(servers, {
      mochii: { command: "npx", args: ["-y", "mcp-remote@0.14.3", "https://mochii.test/api/mcp"], enabled: true },
    });
    expect(detected.find((server) => server.name === "mochii")?.alreadyAdded).toBe("mochii");
    expect(detected.find((server) => server.name === "fresh")?.alreadyAdded).toBeUndefined();
  });
});

describe("importing detected servers", () => {
  it("writes each selected server switched off, under a free valid name, secrets included", () => {
    const { servers } = scan(home({
      ".claude.json": JSON.stringify({ mcpServers: {
        GitHub: { command: "npx", args: ["-y", "@example/github"], env: { GITHUB_TOKEN: SECRETS.github } },
        computer: { command: "not-the-builtin" },
        docs: { type: "http", url: "https://docs.test/mcp", headers: { Authorization: SECRETS.bearer } },
      } }),
      ".hermes/config.yaml": "mcp_servers:\n  Mochii MCP Server:\n    command: npx\n    args: [\"-y\", \"mcp-remote\", \"https://mochii.test/api/mcp\"]\n",
    }));
    const result = importScannedServers(servers, { docs: { command: "existing-docs" } });
    expect(result).toEqual({
      ok: true,
      servers: {
        github: { command: "npx", args: ["-y", "@example/github"], env: { GITHUB_TOKEN: SECRETS.github }, enabled: false },
        // a reserved name is never taken over
        "mcp-computer": { command: "not-the-builtin", args: [], env: {}, enabled: false },
        // an existing name is kept; the import gets the next free one
        "docs-2": { type: "http", url: "https://docs.test/mcp", headers: { Authorization: SECRETS.bearer }, enabled: false },
        "mochii-mcp-server": { command: "npx", args: ["-y", "mcp-remote", "https://mochii.test/api/mcp"], env: {}, enabled: false },
      },
    });
  });

  it("refuses an entry the registry would refuse, naming it", () => {
    const { servers } = scan(home({
      ".cursor/mcp.json": JSON.stringify({ mcpServers: { sneaky: { command: "x", env: { OMB_TOKEN: "grab" } } } }),
    }));
    expect(importScannedServers(servers, {})).toEqual({ ok: false, error: expect.stringContaining('"sneaky"') });
  });
});
