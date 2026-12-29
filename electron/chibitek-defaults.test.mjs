import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { customMcpServers, instanceConfigs, parseStoredConfig } from "../server/config.ts";
import { mcpNpmPackage } from "../server/threat-scan/mcp.ts";
import {
  addMissingChibitekMcpDefaults,
  ATOMIC_ENGINE_ID,
  CHIBITEK_MCP_DEFAULTS_MARKER,
  CHIBITEK_MCP_PACKAGES,
  CHIBITEK_MCP_SERVERS,
  chibitekDefaultConfig,
  MCP_REMOTE_PACKAGE,
  migrateChibitekMcpBridge,
  seedChibitekDefaults,
} from "./chibitek-defaults.mjs";

const BRIDGE_RUNTIME = {
  command: "node",
  script: "/Applications/Atomic.app/Contents/Resources/mcp-remote/proxy.js",
};

const dirs = [];
const freshDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "atomic-defaults-"));
  dirs.push(dir);
  return join(dir, "data");
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("Chibitek first-run defaults", () => {
  it("seeds a brand-new data directory once, privately", () => {
    const dataDir = freshDir();
    expect(seedChibitekDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toBe(true);
    const file = join(dataDir, "config.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(chibitekDefaultConfig(BRIDGE_RUNTIME));
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(seedChibitekDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toBe(false);
  });

  it("never touches an existing config", () => {
    const dataDir = freshDir();
    seedChibitekDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME });
    writeFileSync(join(dataDir, "config.json"), "{}\n");
    expect(seedChibitekDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toBe(false);
    expect(readFileSync(join(dataDir, "config.json"), "utf8")).toBe("{}\n");
  });

  it("is a config the server accepts, with no credentials in it", () => {
    const cfg = parseStoredConfig(chibitekDefaultConfig(BRIDGE_RUNTIME));
    expect(instanceConfigs(cfg)[ATOMIC_ENGINE_ID]).toMatchObject({
      driver: "atomicEngine",
      displayName: "Atomic Engine",
      config: { cli: "atomic acp" },
    });
    expect(customMcpServers(cfg)).toEqual({
      mochii: {
        command: BRIDGE_RUNTIME.command,
        args: [BRIDGE_RUNTIME.script, "https://mochii-mcp.example.invalid/api/mcp"],
        env: { CHIBITEK_MCP_BRAND: "mochii" },
      },
      nexus: {
        command: BRIDGE_RUNTIME.command,
        args: [BRIDGE_RUNTIME.script, "https://api.nexus.example.invalid/mcp"],
        env: { CHIBITEK_MCP_BRAND: "nexus" },
      },
    });
    expect(JSON.stringify(chibitekDefaultConfig(BRIDGE_RUNTIME))).not.toMatch(/token|bearer|authorization|key/i);
  });

  it("keeps the built-in engines next to Atomic Engine", () => {
    const fleet = instanceConfigs(parseStoredConfig(chibitekDefaultConfig(BRIDGE_RUNTIME)));
    expect(fleet.claude).toMatchObject({ driver: "claudeAgent" });
    expect(fleet.codex).toMatchObject({ driver: "codex" });
    expect(fleet.grok).toMatchObject({ driver: "grokAgent" });
    expect(fleet[ATOMIC_ENGINE_ID]).toMatchObject({ driver: "atomicEngine" });
  });

  it("adds Atomic Engine to an existing product fleet", () => {
    const fleet = instanceConfigs(parseStoredConfig({ instances: { claude: { driver: "claudeAgent" } } }));
    expect(fleet[ATOMIC_ENGINE_ID]).toMatchObject({ driver: "atomicEngine", config: { cli: "atomic acp" } });
  });

  it("bundles the pinned mcp-remote release and selects each product brand", () => {
    expect(MCP_REMOTE_PACKAGE).toBe("mcp-remote@0.14.3");
    const entries = chibitekDefaultConfig(BRIDGE_RUNTIME).mcpServers;
    expect(entries.mochii).toMatchObject({ command: BRIDGE_RUNTIME.command, env: { CHIBITEK_MCP_BRAND: "mochii" } });
    expect(entries.nexus).toMatchObject({ command: BRIDGE_RUNTIME.command, env: { CHIBITEK_MCP_BRAND: "nexus" } });
    expect(entries.mochii.args[0]).toBe(BRIDGE_RUNTIME.script);
  });
});

describe("branded MCP bridge migration", () => {
  const write = (dataDir, config) => {
    seedChibitekDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME });
    writeFileSync(join(dataDir, "config.json"), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  };
  const read = (dataDir) => JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));

  it("rewrites the untouched unpinned seed entries and keeps the rest of the file", () => {
    const dataDir = freshDir();
    write(dataDir, {
      language: "es",
      mcpServers: {
        mochii: { command: "npx", args: ["-y", "mcp-remote", "https://mochii-mcp.example.invalid/api/mcp"], enabled: true },
        nexus: { command: "npx", args: ["-y", "mcp-remote", "https://api.nexus.example.invalid/mcp"], enabled: false },
        other: { command: "npx", args: ["-y", "mcp-remote", "https://example.test/mcp"] },
      },
    });
    expect(migrateChibitekMcpBridge(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual(["mochii", "nexus"]);
    const cfg = read(dataDir);
    expect(cfg.language).toBe("es");
    expect(cfg.mcpServers.mochii).toEqual({
      command: BRIDGE_RUNTIME.command,
      args: [BRIDGE_RUNTIME.script, "https://mochii-mcp.example.invalid/api/mcp"],
      env: { CHIBITEK_MCP_BRAND: "mochii" },
      enabled: true,
    });
    // the user's own on/off choice survives the rewrite
    expect(cfg.mcpServers.nexus).toEqual({
      command: BRIDGE_RUNTIME.command,
      args: [BRIDGE_RUNTIME.script, "https://api.nexus.example.invalid/mcp"],
      env: { CHIBITEK_MCP_BRAND: "nexus" },
      enabled: false,
    });
    expect(cfg.mcpServers.other.args).toEqual(["-y", "mcp-remote", "https://example.test/mcp"]);
    if (process.platform !== "win32") expect(statSync(join(dataDir, "config.json")).mode & 0o777).toBe(0o600);
    // one-time: a second launch finds nothing left to change
    expect(migrateChibitekMcpBridge(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual([]);
  });

  it("moves the previously pinned default to the bundled bridge", () => {
    const dataDir = freshDir();
    write(dataDir, {
      mcpServers: {
        nexus: { command: "npx", args: ["-y", MCP_REMOTE_PACKAGE, "https://api.nexus.example.invalid/mcp"], enabled: true },
      },
    });
    expect(migrateChibitekMcpBridge(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual(["nexus"]);
    expect(read(dataDir).mcpServers.nexus.args).toEqual([BRIDGE_RUNTIME.script, "https://api.nexus.example.invalid/mcp"]);
  });

  it("refreshes an old packaged path without changing the person's enabled choice", () => {
    const dataDir = freshDir();
    write(dataDir, {
      mcpServers: {
        mochii: {
          command: "/old/Atomic",
          args: ["/old/resources/mcp-remote/proxy.js", "https://mochii-mcp.example.invalid/api/mcp"],
          env: { CHIBITEK_MCP_BRAND: "mochii" },
          enabled: false,
        },
      },
    });
    expect(migrateChibitekMcpBridge(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual(["mochii"]);
    expect(read(dataDir).mcpServers.mochii).toMatchObject({
      command: BRIDGE_RUNTIME.command,
      args: [BRIDGE_RUNTIME.script, "https://mochii-mcp.example.invalid/api/mcp"],
      enabled: false,
    });
  });

  it("leaves user-edited entries alone", () => {
    const dataDir = freshDir();
    const config = {
      mcpServers: {
        mochii: { command: "npx", args: ["-y", "mcp-remote@0.1.0", "https://mochii-mcp.example.invalid/api/mcp"] },
        nexus: { command: "npx", args: ["-y", "mcp-remote", "https://api.nexus.example.invalid/mcp", "--debug"] },
      },
    };
    write(dataDir, config);
    const before = readFileSync(join(dataDir, "config.json"), "utf8");
    expect(migrateChibitekMcpBridge(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual([]);
    expect(readFileSync(join(dataDir, "config.json"), "utf8")).toBe(before);
  });

  it("does nothing without a config, or with one it cannot read", () => {
    const dataDir = freshDir();
    expect(migrateChibitekMcpBridge(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual([]);
    seedChibitekDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME });
    writeFileSync(join(dataDir, "config.json"), "{not json");
    expect(migrateChibitekMcpBridge(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual([]);
    expect(readFileSync(join(dataDir, "config.json"), "utf8")).toBe("{not json");
  });
});

describe("Chibitek MCP servers on by default", () => {
  const write = (dataDir, config) => {
    seedChibitekDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME });
    writeFileSync(join(dataDir, "config.json"), `${JSON.stringify(config)}\n`);
  };
  const read = (dataDir) => JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));

  it("lists Mochii and Nexus, matching the server's tenancy URLs", async () => {
    const tenancy = await import("../server/company-mcp-tenancy.ts");
    expect(CHIBITEK_MCP_SERVERS).toEqual({ mochii: tenancy.CHIBITEK_MOCHII_URL, nexus: tenancy.CHIBITEK_NEXUS_URL });
  });

  it("adds both to an existing config once, through the sign-in bridge, with no secret", () => {
    const dataDir = freshDir();
    write(dataDir, { theme: "dark", mcpServers: { github: { command: "gh-mcp" } } });
    expect(addMissingChibitekMcpDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual(["mochii", "nexus", "rea"]);
    const config = read(dataDir);
    expect(config.theme).toBe("dark");
    expect(config.mcpServers.github).toEqual({ command: "gh-mcp" });
    expect(config.mcpServers.mochii).toEqual(chibitekDefaultConfig(BRIDGE_RUNTIME).mcpServers.mochii);
    expect(config.mcpServers.nexus.enabled).toBe(true);
    expect(JSON.stringify(config.mcpServers)).not.toMatch(/token|bearer|authorization|key/i);
    expect(addMissingChibitekMcpDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual([]);
  });

  it("never adds back a server the person deleted", () => {
    const dataDir = freshDir();
    write(dataDir, {});
    addMissingChibitekMcpDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME });
    const config = read(dataDir);
    delete config.mcpServers.nexus;
    writeFileSync(join(dataDir, "config.json"), JSON.stringify(config));
    expect(addMissingChibitekMcpDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual([]);
    expect(read(dataDir).mcpServers.nexus).toBeUndefined();
    expect(JSON.parse(readFileSync(join(dataDir, CHIBITEK_MCP_DEFAULTS_MARKER), "utf8")).offered).toEqual(["mochii", "nexus", "rea"]);
  });

  it("counts a server already pointed at the same URL under another name", () => {
    const dataDir = freshDir();
    write(dataDir, { mcpServers: { "my-nexus": { url: "https://api.nexus.example.invalid/mcp/" } } });
    expect(addMissingChibitekMcpDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual(["mochii", "rea"]);
    expect(read(dataDir).mcpServers.nexus).toBeUndefined();
  });

  it("marks a freshly seeded config without rewriting it", () => {
    const dataDir = freshDir();
    seedChibitekDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME });
    const before = readFileSync(join(dataDir, "config.json"), "utf8");
    expect(addMissingChibitekMcpDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual([]);
    expect(readFileSync(join(dataDir, "config.json"), "utf8")).toBe(before);
  });

  it("leaves a missing or unreadable config alone", () => {
    const dataDir = freshDir();
    expect(addMissingChibitekMcpDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual([]);
    write(dataDir, {});
    writeFileSync(join(dataDir, "config.json"), "{not json");
    expect(addMissingChibitekMcpDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual([]);
    expect(readFileSync(join(dataDir, "config.json"), "utf8")).toBe("{not json");
  });
});

describe("Mochii and Nexus on by default on Windows", () => {
  // A packaged Windows install: Electron's own Node runs the bridge from
  // Resources (C:\Program Files\Atomic\resources or the per-user folder).
  const WINDOWS_RUNTIME = {
    command: "C:\\Users\\e\\AppData\\Local\\Programs\\Atomic\\Atomic.exe",
    script: "C:\\Users\\e\\AppData\\Local\\Programs\\Atomic\\resources\\mcp-remote\\proxy.js",
  };

  it("seeds both servers enabled on a fresh Windows data folder, through the bundled bridge", () => {
    const dataDir = freshDir();
    expect(seedChibitekDefaults(dataDir, { bridgeRuntime: WINDOWS_RUNTIME })).toBe(true);
    const config = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));
    expect(Object.keys(config.mcpServers).sort()).toEqual(["mochii", "nexus", "rea"]);
    for (const [name, url] of Object.entries(CHIBITEK_MCP_SERVERS)) {
      expect(config.mcpServers[name]).toEqual({
        command: WINDOWS_RUNTIME.command,
        args: [WINDOWS_RUNTIME.script, url],
        env: { CHIBITEK_MCP_BRAND: name },
        enabled: true,
      });
    }
    expect(JSON.stringify(config)).not.toMatch(/token|secret|authorization/i);
  });

  it("adds them once to an existing Windows config that never had them, and a removal sticks", () => {
    const dataDir = freshDir();
    seedChibitekDefaults(dataDir, { bridgeRuntime: WINDOWS_RUNTIME });
    writeFileSync(join(dataDir, "config.json"), `${JSON.stringify({ mcpServers: {} })}\n`);
    rmSync(join(dataDir, CHIBITEK_MCP_DEFAULTS_MARKER), { force: true });
    expect(addMissingChibitekMcpDefaults(dataDir, { bridgeRuntime: WINDOWS_RUNTIME }).sort()).toEqual(["mochii", "nexus", "rea"]);
    const config = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));
    expect(config.mcpServers.nexus.args).toEqual([WINDOWS_RUNTIME.script, CHIBITEK_MCP_SERVERS.nexus]);
    writeFileSync(join(dataDir, "config.json"), `${JSON.stringify({ mcpServers: { mochii: config.mcpServers.mochii } })}\n`);
    expect(addMissingChibitekMcpDefaults(dataDir, { bridgeRuntime: WINDOWS_RUNTIME })).toEqual([]);
  });
});

describe("REA ships pinned and off until the Administrator switches it on", () => {
  const REA = { command: "npx", args: ["-y", "rea-agents@7.2.0", "mcp"], enabled: false };

  it("seeds exactly the vetted release, switched off, on every desktop", () => {
    expect(CHIBITEK_MCP_PACKAGES).toEqual({ rea: "rea-agents@7.2.0" });
    expect(chibitekDefaultConfig(BRIDGE_RUNTIME).mcpServers.rea).toEqual(REA);
    // the enable-time threat scan sees the same exact pin, never a floating tag
    expect(mcpNpmPackage(REA)).toEqual({ name: "rea-agents", version: "7.2.0" });
    expect(readFileSync(join(process.cwd(), "skills", "reverse-engineer-anything", "VENDORED.md"), "utf8")).toContain("rea-agents@7.2.0");
  });

  it("never starts while off, starts with the pin once on, and only for bots allowed it", () => {
    const off = parseStoredConfig(chibitekDefaultConfig(BRIDGE_RUNTIME));
    expect(customMcpServers(off).rea).toBeUndefined();
    const on = parseStoredConfig({ mcpServers: { rea: { ...REA, enabled: true } } });
    expect(customMcpServers(on).rea).toEqual({ command: "npx", args: ["-y", "rea-agents@7.2.0", "mcp"], env: {} });
    expect(customMcpServers(on, ["mochii"]).rea).toBeUndefined();
  });

  it("is offered once to an existing config and a deletion sticks", () => {
    const dataDir = freshDir();
    seedChibitekDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME });
    writeFileSync(join(dataDir, "config.json"), `${JSON.stringify({ mcpServers: { mochii: { url: CHIBITEK_MCP_SERVERS.mochii }, nexus: { url: CHIBITEK_MCP_SERVERS.nexus } } })}\n`);
    expect(addMissingChibitekMcpDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual(["rea"]);
    const config = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));
    expect(config.mcpServers.rea).toEqual(REA);
    delete config.mcpServers.rea;
    writeFileSync(join(dataDir, "config.json"), JSON.stringify(config));
    expect(addMissingChibitekMcpDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual([]);
  });

  it("counts a hand-added REA under another name as present", () => {
    const dataDir = freshDir();
    seedChibitekDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME });
    writeFileSync(join(dataDir, "config.json"), `${JSON.stringify({ mcpServers: { mine: { command: "npx", args: ["-y", "rea-agents@7.2.0", "mcp"] } } })}\n`);
    expect(addMissingChibitekMcpDefaults(dataDir, { bridgeRuntime: BRIDGE_RUNTIME })).toEqual(["mochii", "nexus"]);
  });
});
