// MCP server secrets the desktop shell keeps OS-encrypted (credentials.bin
// via safeStorage: Keychain on macOS, DPAPI on Windows) instead of leaving
// them in plaintext config.json `mcpServers`. Pure functions, shared by the
// desktop shell (boot migration, the save channel) and the server (config
// load and save, launch checks), so both read the same rules.
//
// config.json keeps the shape of every entry and a placeholder where a value
// was. credentials.bin keeps one document under `mcpSecrets`:
//
//   { [server]: { env?: {NAME: value}, headers?: {Name: value}, args?: {"1": value} } }
//
// The server process gets that document once at spawn (OMB_MCP_SECRETS),
// fills the placeholders in memory, and hands values to an MCP server only as
// environment variables (or, for a remote server, as headers): never on a
// command line.

export const MCP_SECRETS_CREDENTIAL_KEY = "mcpSecrets";
/** The secrets document, as JSON, for the spawned server. Read once, then
 * deleted from the server's own environment. */
export const MCP_SECRETS_ENV = "OMB_MCP_SECRETS";
/** Where the spawned server may keep new MCP secrets: "os" (the desktop's
 * encrypted store), "unavailable" (that store could not be read this
 * launch), "insecure" (the desktop found no real store, for example Linux's
 * basic_text: new secrets are refused, existing plaintext stays), or
 * "plaintext" (no desktop shell at all: a development or headless server). */
export const MCP_SECRET_STORE_ENV = "OMB_MCP_SECRET_STORE";
/** What config.json holds in place of a stored env or header value. */
export const MCP_SECRET_PLACEHOLDER = "[stored securely by Atomic]";

const ARG_MARKER = /^<token #(\d{1,3}) moved to secure storage, needs a quick fix>$/;
/** What config.json holds in place of a command-line token Atomic could not
 * turn into an environment variable on its own. The server does not start
 * until the person names the variable the server reads it from. */
export function mcpArgPlaceholder(id) {
  return `<token #${id} moved to secure storage, needs a quick fix>`;
}
/** The id of an argument placeholder, or null. */
export function mcpArgPlaceholderId(value) {
  const match = typeof value === "string" ? ARG_MARKER.exec(value) : null;
  return match ? match[1] : null;
}

// ── detection ───────────────────────────────────────────────────────────

/** Name parts that make a variable or header a credential, matched as a
 * substring of the lower-cased name. */
const SECRET_NAME_PARTS = ["token", "secret", "password", "passwd", "apikey", "api_key", "api-key", "authorization", "credential", "private_key", "private-key", "access_key", "access-key", "cookie"];
/** `key`, `pat` and `auth` only as a whole word: API_KEY, GITHUB_PAT,
 * BASIC_AUTH, X-Auth-Token, but not KEYBOARD, PATH or OAUTH_CLIENT_ID. */
const SECRET_NAME_WORD = /(^|[_.-])(keys?|pat|auth)([_.-]|$)/;
/** Names that point at a secret rather than holding one: TOKEN_URL,
 * API_KEY_FILE, GOOGLE_APPLICATION_CREDENTIALS_PATH, CLIENT_ID. */
const POINTER_NAME = /(^|[_.-])(file|path|dir|url|uri|endpoint|host|id|name|env|var|type|mode|expiry|expires|ttl|limit|count)$/;

export function isSecretName(name) {
  if (typeof name !== "string" || !name) return false;
  const lower = name.toLowerCase();
  if (POINTER_NAME.test(lower)) return false;
  return SECRET_NAME_PARTS.some((part) => lower.includes(part)) || SECRET_NAME_WORD.test(lower);
}

/** Token shapes that are credentials whatever they are called. Each needs
 * enough length after the prefix that an ordinary word cannot match. */
const TOKEN_PREFIX = /^(?:sbp_|sb_secret_|sk-|sk_live_|sk_test_|rk_live_|omi_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat-|xox[abposr]-|xapp-|npm_|hf_|xai-|gsk_|pplx-|tvly-|lin_api_|ntn_|shpat_|ATATT|AKIA|AIza|ya29\.)[A-Za-z0-9._~+/=-]{12,}$/;
const JWT = /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/;
const AUTH_SCHEME = /^(?:Bearer|Basic|Token)\s+\S{8,}$/i;
const URL_PASSWORD = /^[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i;
const PATH_OR_URL = /^(?:[/~.]|[A-Za-z]:[\\/]|\\\\|[a-z][a-z0-9+.-]*:\/\/)/i;
const PLAIN_SETTING = /^(?:true|false|yes|no|on|off|\d{1,6})$/i;

/** A value that is a credential by its shape alone. */
export function looksLikeSecretValue(value) {
  if (typeof value !== "string") return false;
  const text = value.trim();
  if (text.length < 8 || text.includes("${")) return false;
  return AUTH_SCHEME.test(text) || TOKEN_PREFIX.test(text) || JWT.test(text) || URL_PASSWORD.test(text);
}

/** Whether one env var or header holds a secret: a credential-shaped value,
 * or a credential-shaped name whose value is not a path, an address or a
 * plain setting. A placeholder or a `${VAR}` reference is never a secret. */
export function isSecretEntry(name, value) {
  if (typeof value !== "string") return false;
  const text = value.trim();
  if (!text || text === MCP_SECRET_PLACEHOLDER || text.includes("${")) return false;
  if (looksLikeSecretValue(text)) return true;
  return isSecretName(name) && !PATH_OR_URL.test(text) && !PLAIN_SETTING.test(text);
}

/** `Name: value` or `Name:value`, as mcp-remote and curl take a header. */
function parseHeaderArg(value) {
  const match = /^([!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}):\s*(.*)$/s.exec(value);
  return match ? { name: match[1], value: match[2].trim() } : null;
}

/** Whether a command-line argument carries a credential on its own:
 * a token shape, `NAME=secret`, or `Header: secret`. */
function isSecretArgument(arg) {
  if (looksLikeSecretValue(arg)) return true;
  const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=(.+)$/s.exec(arg);
  if (assignment && isSecretEntry(assignment[1], assignment[2])) return true;
  const header = parseHeaderArg(arg);
  return Boolean(header && isSecretEntry(header.name, header.value));
}

// ── launch normalization ────────────────────────────────────────────────

const basename = (value) => String(value).replace(/\\/g, "/").split("/").pop() ?? "";
/** `npx -y mcp-remote@0.14.3 <url>`, `bunx mcp-remote`, or Atomic's bundled
 * `<node> …/mcp-remote/proxy.js <url>`. */
function runsMcpRemote(args) {
  return args.some((arg) => /^mcp-remote(@[A-Za-z0-9._-]+)?$/.test(arg) || /[\\/]mcp-remote[\\/]proxy\.js$/.test(arg));
}
function runsSupabaseServer(args) {
  return args.some((arg) => /^@supabase\/mcp-server-supabase(@[A-Za-z0-9._-]+)?$/.test(arg));
}
function runsContainer(command) {
  return /^(docker|podman)(\.exe)?$/i.test(basename(command));
}

/** An env var name for a value, reusing one that already holds it. */
function envSlot(env, preferred, value) {
  for (let n = 1; ; n++) {
    const name = n === 1 ? preferred : `${preferred}_${n}`;
    if (!Object.hasOwn(env, name) || env[name] === value) return name;
  }
}

/**
 * Take tokens off a local server's command line. Only conversions the
 * server is known to honour are made:
 *
 *   mcp-remote  `--header "Authorization: Bearer x"` → `--header Authorization:${AUTH_HEADER}`
 *               with AUTH_HEADER in env (mcp-remote expands `${VAR}` in a
 *               header from its own environment; 0.14.3 does, verified)
 *   Supabase    `--access-token x` → SUPABASE_ACCESS_TOKEN in env
 *   docker      `-e NAME=x` → `-e NAME` with NAME in env (docker passes the
 *               variable through from its own environment)
 *
 * Any other token-shaped argument is NOT put back on the command line at
 * launch. With `park`, it moves to `parked` and its place in args becomes a
 * numbered placeholder the person fixes in Settings (the boot migration,
 * which must not lose the value); without it, it is listed in `refused` (a
 * save, which can simply ask for an environment variable instead).
 *
 * `parked` comes back keyed by placeholder id: the ids already in args keep
 * their values from `previousParked`, new ones get the next free id.
 */
export function secureStdioLaunch(server, { park = false, previousParked = {} } = {}) {
  const command = typeof server?.command === "string" ? server.command : "";
  const args = Array.isArray(server?.args) ? server.args.filter((arg) => typeof arg === "string") : [];
  const env = server?.env && typeof server.env === "object" && !Array.isArray(server.env) ? { ...server.env } : {};
  const remote = runsMcpRemote(args);
  const supabase = runsSupabaseServer(args);
  const container = runsContainer(command);
  const out = [];
  const parked = {};
  const refused = [];
  let changed = false;
  const usedIds = new Set(args.map(mcpArgPlaceholderId).filter((id) => id !== null));
  let nextId = 1;
  const freshId = () => {
    while (usedIds.has(String(nextId))) nextId++;
    usedIds.add(String(nextId));
    return String(nextId);
  };
  const setAside = (value, index) => {
    changed = true;
    if (!park) {
      refused.push(index);
      return;
    }
    const id = freshId();
    parked[id] = value;
    out.push(mcpArgPlaceholder(id));
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const next = args[i + 1];
    const existingId = mcpArgPlaceholderId(arg);
    if (existingId !== null) {
      if (typeof previousParked[existingId] === "string") parked[existingId] = previousParked[existingId];
      out.push(arg);
      continue;
    }
    if (remote && arg === "--header" && typeof next === "string") {
      const header = parseHeaderArg(next);
      if (header && isSecretEntry(header.name, header.value)) {
        const preferred = header.name.toLowerCase() === "authorization"
          ? "AUTH_HEADER"
          : `MCP_HEADER_${header.name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`;
        const name = envSlot(env, preferred, header.value);
        env[name] = header.value;
        out.push("--header", `${header.name}:\${${name}}`);
        changed = true;
      } else {
        out.push(arg, next);
      }
      i++;
      continue;
    }
    if (container && (arg === "-e" || arg === "--env") && typeof next === "string") {
      const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(next);
      if (assignment && isSecretEntry(assignment[1], assignment[2])) {
        env[assignment[1]] = assignment[2];
        out.push(arg, assignment[1]);
        changed = true;
      } else {
        out.push(arg, next);
      }
      i++;
      continue;
    }
    const flag = /^(--?[A-Za-z][A-Za-z0-9_-]*)(?:=(.*))?$/s.exec(arg);
    if (flag) {
      const inline = flag[2];
      const value = inline ?? (typeof next === "string" && !next.startsWith("-") ? next : undefined);
      const secret = value !== undefined && value.trim() !== "" && !value.includes("${") &&
        (isSecretArgument(value) || isSecretEntry(flag[1].replace(/^-+/, ""), value));
      if (secret) {
        const at = i;
        if (inline === undefined) i++;
        if (supabase && flag[1] === "--access-token") {
          env[envSlot(env, "SUPABASE_ACCESS_TOKEN", value)] = value;
          changed = true;
          continue;
        }
        // the flag and its value are one unit: the placeholder replaces both
        setAside(value, at);
        continue;
      }
      out.push(arg);
      continue;
    }
    if (isSecretArgument(arg)) {
      setAside(arg, i);
      continue;
    }
    out.push(arg);
  }
  return { args: changed ? out : args, env, parked, refused, changed };
}

// ── config.json ⇄ credentials.bin ───────────────────────────────────────

const isRecord = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const stringMap = (value) =>
  isRecord(value) ? Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === "string")) : {};

/** The secrets document, keeping only well-formed string values. */
export function sanitizeMcpSecrets(value) {
  const out = {};
  if (!isRecord(value)) return out;
  for (const [name, entry] of Object.entries(value)) {
    if (name === "__proto__" || !isRecord(entry)) continue;
    const slot = {};
    for (const part of ["env", "headers", "args"]) {
      const values = stringMap(entry[part]);
      if (Object.keys(values).length) slot[part] = values;
    }
    if (Object.keys(slot).length) out[name] = slot;
  }
  return out;
}

/** config.json entries with placeholders filled from the store. A
 * placeholder with nothing stored stays as it is: that server reports a
 * missing secret instead of starting with a wrong one. */
export function hydrateMcpServerSecrets(servers, secrets) {
  if (!isRecord(servers)) return servers;
  const out = {};
  for (const [name, entry] of Object.entries(servers)) {
    const stored = secrets?.[name];
    if (!isRecord(entry) || !stored) {
      out[name] = entry;
      continue;
    }
    const next = { ...entry };
    for (const part of ["env", "headers"]) {
      if (!isRecord(entry[part]) || !stored[part]) continue;
      next[part] = Object.fromEntries(Object.entries(entry[part]).map(([key, value]) =>
        [key, value === MCP_SECRET_PLACEHOLDER && typeof stored[part][key] === "string" ? stored[part][key] : value]));
    }
    out[name] = next;
  }
  return out;
}

/** Split filled-in entries into what config.json may hold (placeholders)
 * and the secrets document. A placeholder nothing filled carries over its
 * stored value from `previous`; an argument placeholder keeps its parked
 * token for as long as the placeholder is in args. */
export function splitMcpServerSecrets(servers, previous = {}) {
  if (!isRecord(servers)) return { servers, secrets: {} };
  const config = {};
  const secrets = {};
  for (const [name, entry] of Object.entries(servers)) {
    if (!isRecord(entry)) {
      config[name] = entry;
      continue;
    }
    const before = previous?.[name] ?? {};
    const slot = {};
    const next = { ...entry };
    for (const part of ["env", "headers"]) {
      if (!isRecord(entry[part])) continue;
      const kept = {};
      next[part] = Object.fromEntries(Object.entries(entry[part]).map(([key, value]) => {
        if (value === MCP_SECRET_PLACEHOLDER) {
          if (typeof before[part]?.[key] === "string") kept[key] = before[part][key];
          return [key, value];
        }
        // once stored securely, a key stays secure whatever its new value
        // looks like (a token the person named in a quick fix, say)
        const wasStored = typeof before[part]?.[key] === "string" && typeof value === "string" &&
          value.trim() !== "" && !value.includes("${");
        if (wasStored || isSecretEntry(key, value)) {
          kept[key] = value;
          return [key, MCP_SECRET_PLACEHOLDER];
        }
        return [key, value];
      }));
      if (Object.keys(kept).length) slot[part] = kept;
    }
    if (Array.isArray(entry.args)) {
      const parked = {};
      for (const arg of entry.args) {
        const id = mcpArgPlaceholderId(arg);
        if (id !== null && typeof before.args?.[id] === "string") parked[id] = before.args[id];
      }
      if (Object.keys(parked).length) slot.args = parked;
    }
    config[name] = next;
    if (Object.keys(slot).length) secrets[name] = slot;
  }
  return { servers: config, secrets };
}

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** One boot-time sweep of config.json `mcpServers`: tokens on a command line
 * become environment variables (or parked placeholders), and every secret
 * env or header value moves into the store, leaving a placeholder.
 *
 * Running twice is a no-op: a second pass fills the placeholders, finds the
 * same secrets and writes the same placeholders back. The caller persists
 * credentials BEFORE rewriting config, so a boot that dies between the two
 * writes re-runs the same move next time, and a store that cannot take the
 * secrets leaves config.json as it was. */
export function migrateMcpServerSecrets(config, credentials) {
  const previous = sanitizeMcpSecrets(credentials?.[MCP_SECRETS_CREDENTIAL_KEY]);
  const unchanged = { config, credentials, configChanged: false, credentialsChanged: false, moved: 0, parked: 0 };
  const servers = config?.mcpServers;
  if (!isRecord(servers)) return unchanged;
  const filled = hydrateMcpServerSecrets(servers, previous);
  let parkedCount = 0;
  const normalized = {};
  for (const [name, entry] of Object.entries(filled)) {
    if (!isRecord(entry) || typeof entry.command !== "string" || "url" in entry) {
      normalized[name] = entry;
      continue;
    }
    const launch = secureStdioLaunch(entry, { park: true, previousParked: previous[name]?.args ?? {} });
    const fresh = Object.keys(launch.parked).filter((id) => previous[name]?.args?.[id] === undefined).length;
    parkedCount += fresh;
    normalized[name] = launch.changed ? { ...entry, args: launch.args, env: launch.env } : entry;
    if (Object.keys(launch.parked).length) previous[name] = { ...previous[name], args: { ...previous[name]?.args, ...launch.parked } };
  }
  const split = splitMcpServerSecrets(normalized, previous);
  const nextCredentials = { ...credentials };
  if (Object.keys(split.secrets).length) nextCredentials[MCP_SECRETS_CREDENTIAL_KEY] = split.secrets;
  else delete nextCredentials[MCP_SECRETS_CREDENTIAL_KEY];
  const configChanged = !sameJson(servers, split.servers);
  const credentialsChanged = !sameJson(credentials?.[MCP_SECRETS_CREDENTIAL_KEY] ?? {}, split.secrets);
  if (!configChanged && !credentialsChanged) return unchanged;
  const moved = Object.values(split.secrets).reduce((sum, slot) =>
    sum + Object.keys(slot.env ?? {}).length + Object.keys(slot.headers ?? {}).length, 0);
  return {
    config: { ...config, mcpServers: split.servers },
    credentials: nextCredentials,
    configChanged,
    credentialsChanged,
    moved,
    parked: parkedCount,
  };
}

/** The credential document with the MCP secrets replaced; an empty
 * document removes the key. Every other key is carried over untouched. */
export function withMcpSecrets(credentials, secrets) {
  const clean = sanitizeMcpSecrets(secrets);
  const next = { ...credentials };
  if (Object.keys(clean).length) next[MCP_SECRETS_CREDENTIAL_KEY] = clean;
  else delete next[MCP_SECRETS_CREDENTIAL_KEY];
  return next;
}

/** Env for the spawned server: the document as one JSON var, and which
 * store new secrets go to. */
export function mcpSecretsEnvironment(credentials, store) {
  const secrets = sanitizeMcpSecrets(credentials?.[MCP_SECRETS_CREDENTIAL_KEY]);
  return {
    [MCP_SECRET_STORE_ENV]: store,
    ...(Object.keys(secrets).length ? { [MCP_SECRETS_ENV]: JSON.stringify(secrets) } : {}),
  };
}

// ── the server → desktop save channel ──────────────────────────────────

export const MCP_SECRETS_SAVE = "openmausbot:mcp-secrets-save";
export const MCP_SECRETS_SAVE_RESULT = "openmausbot:mcp-secrets-save-result";
const REQUEST_ID = /^[A-Za-z0-9_-]{1,80}$/;

export function decodeMcpSecretsSaveRequest(rawMessage) {
  const message = rawMessage?.data ?? rawMessage;
  if (!isRecord(message) || message.type !== MCP_SECRETS_SAVE) return null;
  if (typeof message.requestId !== "string" || !REQUEST_ID.test(message.requestId)) return null;
  if (!isRecord(message.secrets)) return null;
  return { requestId: message.requestId, secrets: sanitizeMcpSecrets(message.secrets) };
}

export function mcpSecretsSaveResult(requestId, ok, error) {
  const result = { type: MCP_SECRETS_SAVE_RESULT, requestId, ok: ok === true };
  if (!result.ok && typeof error === "string" && error.trim()) result.error = error.trim().slice(0, 180);
  return result;
}
