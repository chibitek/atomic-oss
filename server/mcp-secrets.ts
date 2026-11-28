// MCP server secrets on this side of the desktop shell (electron/mcp-secrets.mjs
// holds the shared rules). The packaged app hands the stored secrets to this
// process once at spawn; config.json holds only placeholders for them.
//
//   load   loadConfig fills the placeholders in memory (hydrate)
//   save   persistMcpServers seals new secrets in the desktop's encrypted
//          store first, then saveConfig writes placeholders (forDisk)
//   start  a server whose placeholder has nothing behind it, or whose command
//          line still holds a parked token, does not start (launchBlocker)
//
// Without the desktop shell (a development or headless server) there is no
// secure store: entries are kept in config.json as they always were, and
// Settings says so. When the desktop shell IS there but found no real store
// (Linux with no keyring: "insecure"), secrets already in config.json stay
// where they are, but a save that adds or changes one is refused: Atomic
// does not fall back to writing new secrets into a plain file.
import { randomUUID } from "node:crypto";

import {
  MCP_SECRET_PLACEHOLDER,
  MCP_SECRET_STORE_ENV,
  MCP_SECRETS_ENV,
  MCP_SECRETS_SAVE,
  MCP_SECRETS_SAVE_RESULT,
  hydrateMcpServerSecrets,
  mcpArgPlaceholderId,
  sanitizeMcpSecrets,
  splitMcpServerSecrets,
  type McpSecrets,
  type McpSecretStoreKind,
} from "../electron/mcp-secrets.mjs";

export { MCP_SECRET_PLACEHOLDER, mcpArgPlaceholderId };

type SaveMessage = { type: typeof MCP_SECRETS_SAVE; requestId: string; secrets: McpSecrets };
type Send = (message: SaveMessage) => boolean;

interface State {
  kind: McpSecretStoreKind;
  secrets: McpSecrets;
}

let state: State | null = null;
let sender: Send | null = null;
const pending = new Map<string, { resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
const SAVE_TIMEOUT_MS = 30_000;

/** Read what the desktop handed over, once, and take it out of this
 * process's environment: nothing spawned later should inherit every MCP
 * server's secrets. */
export function mcpSecretState(env: NodeJS.ProcessEnv = process.env): State {
  if (state) return state;
  const claimed = env[MCP_SECRET_STORE_ENV];
  const raw = env[MCP_SECRETS_ENV];
  delete env[MCP_SECRET_STORE_ENV];
  delete env[MCP_SECRETS_ENV];
  let secrets: McpSecrets = {};
  if (raw) {
    try {
      secrets = sanitizeMcpSecrets(JSON.parse(raw));
    } catch {
      secrets = {};
    }
  }
  const kind: McpSecretStoreKind = claimed === "os" || claimed === "unavailable" || claimed === "insecure" ? claimed : "plaintext";
  state = { kind, secrets };
  return state;
}

/** Tests only: forget the state so the next read starts over. */
export function resetMcpSecretState(): void {
  state = null;
  sender = null;
  for (const entry of pending.values()) clearTimeout(entry.timer);
  pending.clear();
}

/** The desktop's private channel for saves (index.ts wires it at boot). */
export function setMcpSecretSender(send: Send): void {
  sender = send;
}

/** The desktop's answer to a save. True when the message was one. */
export function receiveMcpSecretsSaveResult(raw: unknown): boolean {
  const message = (raw as { data?: unknown } | null)?.data ?? raw;
  if (!message || typeof message !== "object" || Array.isArray(message)) return false;
  const value = message as Record<string, unknown>;
  if (value.type !== MCP_SECRETS_SAVE_RESULT || typeof value.requestId !== "string") return false;
  const waiting = pending.get(value.requestId);
  if (!waiting) return true;
  pending.delete(value.requestId);
  clearTimeout(waiting.timer);
  if (value.ok === true) waiting.resolve();
  else waiting.reject(new Error(typeof value.error === "string" && value.error ? value.error.slice(0, 180) : "The secret could not be saved"));
  return true;
}

function sendToDesktop(secrets: McpSecrets): Promise<void> {
  const requestId = randomUUID();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(requestId);
      reject(new Error("The secure credential store did not respond. Try again."));
    }, SAVE_TIMEOUT_MS);
    timer.unref?.();
    pending.set(requestId, { resolve, reject, timer });
    if (sender?.({ type: MCP_SECRETS_SAVE, requestId, secrets })) return;
    clearTimeout(timer);
    pending.delete(requestId);
    reject(new Error("The secure credential store is unavailable in this build."));
  });
}

/** config.json `mcpServers` with stored secrets filled in. */
export function hydrateMcpServers(raw: Record<string, unknown>): Record<string, unknown> {
  return hydrateMcpServerSecrets(raw, mcpSecretState().secrets);
}

/** What config.json may hold for `mcpServers`: with the secure store in use,
 * every secret value becomes a placeholder. A secret the store does not
 * hold yet is written as it is, never dropped; persistMcpServers stores
 * first, so that only happens to a write that bypassed it. */
export function mcpServersForDisk(servers: Record<string, unknown>): Record<string, unknown> {
  const current = mcpSecretState();
  if (current.kind !== "os") return servers;
  const split = splitMcpServerSecrets(servers, current.secrets);
  const stored = current.secrets;
  // Only replace what the store already has: compare each would-be secret
  // with the stored value and keep the plaintext where they differ.
  const out: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(split.servers)) {
    const original = servers[name];
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || !original || typeof original !== "object") {
      out[name] = entry;
      continue;
    }
    const next = { ...(entry as Record<string, unknown>) };
    for (const part of ["env", "headers"] as const) {
      const values = next[part] as Record<string, string> | undefined;
      const before = (original as Record<string, unknown>)[part] as Record<string, string> | undefined;
      if (!values || !before) continue;
      next[part] = Object.fromEntries(Object.entries(values).map(([key, value]) =>
        value === MCP_SECRET_PLACEHOLDER && before[key] !== MCP_SECRET_PLACEHOLDER && stored[name]?.[part]?.[key] !== before[key]
          ? [key, before[key]]
          : [key, value]));
    }
    out[name] = next;
  }
  return out;
}

/** Seal the secrets of the next `mcpServers` before config.json is written.
 * Resolves once they are durable (or there is nothing to seal). */
export async function storeMcpServerSecrets(next: Record<string, unknown>, forceSecure: McpSecrets = {}, onDisk: Record<string, unknown> = {}): Promise<void> {
  const current = mcpSecretState();
  if (current.kind === "plaintext") return;
  if (current.kind === "insecure") {
    if (Object.keys(forceSecure).length || addsPlaintextSecret(next, onDisk)) {
      throw Object.assign(new Error(INSECURE_STORE_REFUSAL), { status: 409 });
    }
    return;
  }
  // `forceSecure`: values that must be stored whatever their name, merged
  // in as though already stored (the quick fix's named variable)
  const previous: McpSecrets = structuredClone(current.secrets);
  for (const [name, slot] of Object.entries(forceSecure)) {
    previous[name] = { ...previous[name], env: { ...previous[name]?.env, ...slot.env }, headers: { ...previous[name]?.headers, ...slot.headers } };
  }
  const split = splitMcpServerSecrets(next, previous);
  if (JSON.stringify(split.secrets) === JSON.stringify(current.secrets)) return;
  if (current.kind === "unavailable") {
    throw Object.assign(new Error("Atomic could not open this computer's secure credential store this launch, so MCP server secrets cannot be saved. Quit and reopen Atomic, then try again."), { status: 503 });
  }
  await sendToDesktop(split.secrets);
  current.secrets = split.secrets;
}

/** What a refused save on a computer with no real secure store says. */
export const INSECURE_STORE_REFUSAL =
  "This computer has no unlocked keyring (such as GNOME Keyring or KWallet), so Atomic did not save this MCP server's secret. Atomic does not keep new secrets in a plain file. Install or unlock a keyring, then quit and reopen Atomic and try again.";

/** True when `next` holds a secret env or header value that `onDisk` (what
 * config.json has now) does not already hold under the same server and key.
 * Unchanged plaintext from before is allowed through untouched; anything new
 * or edited is not. */
export function addsPlaintextSecret(next: Record<string, unknown>, onDisk: Record<string, unknown>): boolean {
  const after = splitMcpServerSecrets(next, {}).secrets;
  const before = splitMcpServerSecrets(onDisk, {}).secrets;
  for (const [name, slot] of Object.entries(after)) {
    for (const part of ["env", "headers"] as const) {
      for (const [key, value] of Object.entries(slot[part] ?? {})) {
        if (before[name]?.[part]?.[key] !== value) return true;
      }
    }
  }
  return false;
}

export type McpSecretIssue = "token-argument" | "missing-secret";

/** Why a configured server must not start, or null. */
export function mcpLaunchBlocker(raw: unknown): McpSecretIssue | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  if (Array.isArray(entry.args) && entry.args.some((arg) => mcpArgPlaceholderId(arg) !== null)) return "token-argument";
  for (const part of ["env", "headers"]) {
    const values = entry[part];
    if (values && typeof values === "object" && Object.values(values).includes(MCP_SECRET_PLACEHOLDER)) return "missing-secret";
  }
  return null;
}

/** The sentence a skipped server logs. */
export function mcpLaunchBlockerReason(issue: McpSecretIssue): string {
  return issue === "token-argument"
    ? "a token from its command line is in secure storage; name the environment variable it reads in Settings > Marketplace > MCP servers."
    : "a saved secret is not in this computer's secure store; enter it again in Settings > Marketplace > MCP servers.";
}

/** What Settings shows about a server's secrets: which keys are held in the
 * secure store, and what needs the person. Never a value. */
export function mcpServerSecretView(name: string, raw: unknown): { secureKeys?: string[]; needsFix?: McpSecretIssue; parkedArgs?: string[] } {
  const current = mcpSecretState();
  const slot = current.secrets[name];
  const secureKeys = current.kind === "os" && slot ? [...Object.keys(slot.env ?? {}), ...Object.keys(slot.headers ?? {})].sort() : [];
  const issue = mcpLaunchBlocker(raw);
  const parkedArgs = issue === "token-argument" && raw && typeof raw === "object" && Array.isArray((raw as { args?: unknown }).args)
    ? ((raw as { args: unknown[] }).args.map(mcpArgPlaceholderId).filter((id): id is string => id !== null))
    : [];
  return {
    ...(secureKeys.length ? { secureKeys } : {}),
    ...(issue ? { needsFix: issue } : {}),
    ...(parkedArgs.length ? { parkedArgs } : {}),
  };
}

/** The quick fix for a parked command-line token: drop its placeholder from
 * args and hand the token to the server as `envName` instead. Returns the
 * next entry (secret filled in, for persistMcpServers to seal), or an error. */
export function moveParkedArgToEnv(
  name: string,
  raw: unknown,
  argId: string,
  envName: string,
): { ok: true; entry: Record<string, unknown> } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "MCP server not found." };
  const entry = raw as Record<string, unknown>;
  const args = Array.isArray(entry.args) ? entry.args as unknown[] : [];
  const index = args.findIndex((arg) => mcpArgPlaceholderId(arg) === argId);
  const value = mcpSecretState().secrets[name]?.args?.[argId];
  if (index < 0 || value === undefined) return { ok: false, error: "That stored token is no longer there. Refresh and try again." };
  const env = entry.env && typeof entry.env === "object" && !Array.isArray(entry.env) ? entry.env as Record<string, string> : {};
  return {
    ok: true,
    entry: { ...entry, args: args.filter((_, at) => at !== index), env: { ...env, [envName]: value } },
  };
}

/** Whether new MCP secrets go to an OS-encrypted store on this computer. */
export function mcpSecretStorage(): McpSecretStoreKind {
  return mcpSecretState().kind;
}
