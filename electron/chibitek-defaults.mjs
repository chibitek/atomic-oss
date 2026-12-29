// Atomic (Chibitek) first-run defaults for the desktop app.
//
// On a brand-new data directory (no config.json yet) the desktop writes a
// starting config.json before the harness server boots, so the first launch
// already knows Chibitek's engine and MCP servers. An existing config is never
// touched: this runs once per data directory, and deleting an entry sticks.
//
// Nothing here is a secret. The engine is a local CLI that signs itself in;
// both MCP servers are remote Streamable HTTP endpoints behind Stiki SSO
// (OAuth), reached through `mcp-remote`. Signed in to Atomic with Chibitek,
// each start carries that session's token in its environment only
// (server/chibitek-mcp-signin.ts); otherwise the bridge runs the browser
// sign-in. No token is ever written to config.json.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** The Hermes-fork CLI. When `atomic` is not on PATH the engine lists as
 * unavailable ("`atomic acp` CLI not found") like any other missing CLI. */
export const ATOMIC_ENGINE_ID = "atomic-engine";

export const CHIBITEK_MCP_SERVERS = Object.freeze({
  mochii: "https://mochii-mcp.example.invalid/api/mcp",
  nexus: "https://api.nexus.example.invalid/mcp",
});

/** Chibitek-vetted local servers that ship switched off. The Administrator
 * turns one on in Settings > Marketplace > MCP servers, where Atomic scans the
 * pinned npm release before it ever runs, and picks which bots get it in each
 * bot's Access settings. Exact pins only: the vetting note names the version. */
export const CHIBITEK_MCP_PACKAGES = Object.freeze({
  // REA (morluto/rea, MIT): reverse engineering of shipped binaries and
  // packages. Vetted 2026-11-21, skills/reverse-engineer-anything/VENDORED.md.
  rea: "rea-agents@7.2.0",
});

function packagedMcpEntry(pkg) {
  return { command: "npx", args: ["-y", pkg, "mcp"], enabled: false };
}

/** Atomic's own OAuth client ids for Settings → Accounts (Google and
 * Microsoft sign-in). Ids are public. The Google "Desktop app" client also
 * has a secret that Google does not treat as confidential, but it still
 * stays out of source: the release build writes it into
 * electron/oauth-clients.local.json (gitignored) from 1Password, and an
 * environment variable of the same name wins. Empty means the Accounts
 * screen says the provider is not set up in this build yet. */
export const CHIBITEK_OAUTH_CLIENTS = Object.freeze({
  // Google Cloud project your-google-cloud-project, OAuth client "Atomic" (Desktop app).
  ATOMIC_GOOGLE_OAUTH_CLIENT_ID: "",
  ATOMIC_GOOGLE_OAUTH_CLIENT_SECRET: "",
  // Entra app "Atomic" (public client, any Entra tenant plus personal
  // Microsoft accounts, redirect URI http://localhost, no secret).
  ATOMIC_MICROSOFT_OAUTH_CLIENT_ID: "",
  ...localOAuthClients(),
});

/** Build-time values from electron/oauth-clients.local.json, if present. */
function localOAuthClients(file = path.join(path.dirname(fileURLToPath(import.meta.url)), "oauth-clients.local.json")) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Object.fromEntries(Object.entries(parsed).filter(([name, value]) => name.startsWith("ATOMIC_") && typeof value === "string" && value.trim()));
  } catch {
    return {};
  }
}

/** The shipped OAuth client settings the embedded server should receive:
 * each non-empty default the launching environment does not already set. */
export function chibitekOAuthClientEnv(env = process.env, defaults = CHIBITEK_OAUTH_CLIENTS) {
  return Object.fromEntries(
    Object.entries(defaults).filter(([name, value]) => value && !env[name]?.trim()),
  );
}

/** mcp-remote keeps its saved OAuth sign-ins per release, so an unpinned
 * `npx -y mcp-remote` silently drops the Stiki sign-in whenever a new release
 * ships. Pinned to the version Atomic Engine also runs, so both share one
 * saved sign-in in ~/.mcp-auth. */
export const MCP_REMOTE_PACKAGE = "mcp-remote@0.14.3";

/** The args a server was seeded with before the pin. Only an entry that still
 * has exactly these is migrated; an edited entry is the user's. */
const UNPINNED_MCP_REMOTE = "mcp-remote";

/** Locate the branded bridge in a checkout or an installed Atomic app. Atomic
 * previously launched it through npx, so using the same Node installation
 * removes the network/package-cache step without adding a new prerequisite. */
export function chibitekMcpBridgeRuntime({
  isPackaged = false,
  resourcesPath = "",
  appPath = PROJECT_ROOT,
  runtimeExecutable = "node",
} = {}) {
  const resourceRoot = isPackaged ? resourcesPath : path.join(appPath, "resources");
  if (!resourceRoot || !runtimeExecutable) throw new Error("Atomic MCP bridge runtime is unavailable");
  return {
    command: runtimeExecutable,
    script: path.join(resourceRoot, "mcp-remote", "proxy.js"),
  };
}

function bundledMcpEntry(name, url, runtime) {
  return {
    command: runtime.command,
    args: [runtime.script, url],
    env: {
      CHIBITEK_MCP_BRAND: name,
    },
    enabled: true,
  };
}

export function chibitekDefaultConfig(bridgeRuntime = chibitekMcpBridgeRuntime()) {
  return {
    // No `instances` here: a written instance map replaces the built-in fleet.
    // Atomic Engine joins the default fleet in server/config.ts instead.
    // Bots cannot complete an OAuth sign-in from a headless remote-URL mount,
    // so each server runs as a local stdio bridge that owns the sign-in.
    mcpServers: chibitekMcpOffers(bridgeRuntime),
  };
}

/** Every server Chibitek offers by default, by name: the signed-in bridges
 * on, the pinned local packages off. */
function chibitekMcpOffers(bridgeRuntime) {
  return {
    ...Object.fromEntries(Object.entries(CHIBITEK_MCP_SERVERS).map(([name, url]) => [name, bundledMcpEntry(name, url, bridgeRuntime)])),
    ...Object.fromEntries(Object.entries(CHIBITEK_MCP_PACKAGES).map(([name, pkg]) => [name, packagedMcpEntry(pkg)])),
  };
}

/** Write the defaults into `<dataDir>/config.json` if, and only if, the file
 * does not exist. Returns true when it wrote them. */
export function seedChibitekDefaults(dataDir, { fsImpl = fs, bridgeRuntime = chibitekMcpBridgeRuntime() } = {}) {
  const configPath = path.join(dataDir, "config.json");
  if (fsImpl.existsSync(configPath)) return false;
  fsImpl.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  try {
    // "wx": a config another process created a moment ago always wins.
    fsImpl.writeFileSync(configPath, `${JSON.stringify(chibitekDefaultConfig(bridgeRuntime), null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    throw error;
  }
  return true;
}

/** Move untouched Mochii/Nexus defaults from npx (or an older Atomic install
 * path) to this release's bundled, branded bridge. User-edited entries stay
 * byte-for-byte untouched. Returns the names it rewrote. */
export function migrateChibitekMcpBridge(
  dataDir,
  { fsImpl = fs, bridgeRuntime = chibitekMcpBridgeRuntime() } = {},
) {
  const configPath = path.join(dataDir, "config.json");
  let raw;
  try {
    raw = fsImpl.readFileSync(configPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  let config;
  try {
    config = JSON.parse(raw);
  } catch {
    return [];
  }
  const servers = config?.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return [];
  const migrated = [];
  for (const [name, url] of Object.entries(CHIBITEK_MCP_SERVERS)) {
    const entry = servers[name];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const args = entry.args;
    const seededNpx = entry.command === "npx"
      && Array.isArray(args)
      && args.length === 3
      && args[0] === "-y"
      && [UNPINNED_MCP_REMOTE, MCP_REMOTE_PACKAGE].includes(args[1])
      && args[2] === url;
    const env = entry.env;
    const seededBundle = typeof entry.command === "string"
      && Array.isArray(args)
      && args.length === 2
      && typeof args[0] === "string"
      && path.basename(args[0]) === "proxy.js"
      && path.basename(path.dirname(args[0])) === "mcp-remote"
      && args[1] === url
      && env
      && typeof env === "object"
      && !Array.isArray(env)
      && Object.keys(env).length === 1
      && env.CHIBITEK_MCP_BRAND === name;
    if (!seededNpx && !seededBundle) continue;
    const next = { ...entry, ...bundledMcpEntry(name, url, bridgeRuntime), enabled: entry.enabled ?? true };
    if (JSON.stringify(next) === JSON.stringify(entry)) continue;
    servers[name] = next;
    migrated.push(name);
  }
  if (!migrated.length) return migrated;
  // Write beside, then rename: a crash mid-write must not leave a torn config.
  const temp = `${configPath}.${process.pid}.tmp`;
  fsImpl.writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  fsImpl.renameSync(temp, configPath);
  return migrated;
}

/** Remembers which Chibitek MCP defaults this data directory was offered, so
 * a server the person deleted is never added back. */
export const CHIBITEK_MCP_DEFAULTS_MARKER = "chibitek-mcp-defaults.json";

function targetsUrl(entry, url) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  const same = (value) => typeof value === "string" && value.replace(/\/+$/, "") === url.replace(/\/+$/, "");
  return same(entry.url) || (Array.isArray(entry.args) && entry.args.some(same));
}

/** Mochii and Nexus are on by default on every desktop (macOS, Windows,
 * Linux), not only on a brand-new data directory: an existing config.json
 * that has never been offered one of them gets it once, through the same
 * bundled sign-in bridge (Stiki SSO, no token in config). The pinned local
 * packages (REA) are offered the same way, switched off. A server the person
 * already has under another name counts as present. Each name is recorded in
 * the marker file, so deleting it sticks. Returns the names it added. */
export function addMissingChibitekMcpDefaults(
  dataDir,
  { fsImpl = fs, bridgeRuntime = chibitekMcpBridgeRuntime() } = {},
) {
  const configPath = path.join(dataDir, "config.json");
  const markerPath = path.join(dataDir, CHIBITEK_MCP_DEFAULTS_MARKER);
  let raw;
  try {
    raw = fsImpl.readFileSync(configPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  let config;
  try {
    config = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) return [];
  let offered = [];
  try {
    const marker = JSON.parse(fsImpl.readFileSync(markerPath, "utf8"));
    if (Array.isArray(marker?.offered)) offered = marker.offered.filter((name) => typeof name === "string");
  } catch {
    // No marker yet: nothing has been offered.
  }
  const offers = chibitekMcpOffers(bridgeRuntime);
  const pending = Object.keys(offers).filter((name) => !offered.includes(name));
  if (!pending.length) return [];
  const existing = config.mcpServers;
  if (existing !== undefined && (!existing || typeof existing !== "object" || Array.isArray(existing))) return [];
  const servers = { ...existing };
  const added = [];
  for (const name of pending) {
    // a URL for the bridges, the pinned package for the local servers
    const target = CHIBITEK_MCP_SERVERS[name] ?? CHIBITEK_MCP_PACKAGES[name];
    const present = Object.hasOwn(servers, name) || Object.values(servers).some((entry) => targetsUrl(entry, target));
    if (!present) {
      servers[name] = offers[name];
      added.push(name);
    }
  }
  if (added.length) {
    const temp = `${configPath}.${process.pid}.tmp`;
    fsImpl.writeFileSync(temp, `${JSON.stringify({ ...config, mcpServers: servers }, null, 2)}\n`, { mode: 0o600 });
    fsImpl.renameSync(temp, configPath);
  }
  fsImpl.writeFileSync(markerPath, `${JSON.stringify({ offered: [...offered, ...pending] }, null, 2)}\n`, { mode: 0o600 });
  return added;
}
