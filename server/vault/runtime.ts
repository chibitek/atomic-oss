import type { IncomingMessage } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { RequestAuth } from "../request-auth.ts";
import { z } from "zod";
import { VaultStore } from "./store.ts";
import { join } from "node:path";
import type { UtilityParentPort } from "../../shared/desktop-private-port.ts";
import { ROUTES } from "../routes/table.ts";
import { createVaultRoutes } from "./routes.ts";
import { createVaultBotRoutes } from "./request.ts";

const keyMessage = z.object({ type: z.literal("atomic:native-vault-key"), ownerId: z.string().uuid(), key: z.string().regex(/^[0-9a-f]{64}$/) }).strict();

/** Constructed by the server, bootstrapped only on Electron's private port.
 * No HTTP endpoint can unlock the vault or replace its owner. */
export class NativeVaultRuntime {
  readonly #directory: string;
  #store: VaultStore | null = null;
  #ownerId: string | null = null;
  constructor(directory: string) { this.#directory = directory; }
  receive(raw: unknown): boolean {
    if (!raw || typeof raw !== "object" || !("type" in raw) || raw.type !== "atomic:native-vault-key") return false;
    const parsed = keyMessage.safeParse(raw);
    if (!parsed.success || this.#store) return true;
    const key = Buffer.from(parsed.data.key, "hex");
    try {
      this.#store = new VaultStore(this.#directory, key);
      this.#ownerId = parsed.data.ownerId;
    } finally { key.fill(0); }
    return true;
  }
  store(): VaultStore | null { return this.#store; }
  /** The owner whose items bots may be granted: set with the key, never from a request. */
  ownerId(): string | null { return this.#ownerId; }
  /** Until paired owner identity is established, remote clients fail closed.
   * GET needs the desktop capability too; loopback alone is not authority. */
  owner(req: IncomingMessage, auth: RequestAuth, desktopToken: string | undefined): string | null {
    if (!desktopToken || auth.kind !== "loopback" || auth.trust === "service" || !auth.scopes.includes("admin")) return null;
    const supplied = req.headers["x-chibi-desktop-owner"];
    if (typeof supplied !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(supplied) || supplied.length !== desktopToken.length || !timingSafeEqual(Buffer.from(supplied), Buffer.from(desktopToken))) return null;
    return this.#ownerId ?? "pending";
  }
}

/** What the harness knows about the turn a bot request came from. */
export interface VaultCaller { botId: string; kind: string; externalRuntime?: unknown }

/** Keep bootstrapping and route registration together, outside index.ts.
 * Owner routes refuse every bot. The bot routes answer only the agents tools
 * of a bot's own turn on this computer, never an external runtime. */
export function installNativeVault(dataDir: string, port: UtilityParentPort | undefined, desktopToken: () => string | undefined,
  caller: (req: IncomingMessage) => VaultCaller | null): void {
  const runtime = new NativeVaultRuntime(join(dataDir, "providers", "native-vault"));
  installed = runtime;
  fillState = join(dataDir, "providers", "native-vault", "filled-sessions.json");
  port?.on("message", (event) => { runtime.receive(event?.data); });
  ROUTES.push(createVaultRoutes({ store: () => runtime.store(), owner: (req, auth) =>
    caller(req) ? null : runtime.owner(req, auth, desktopToken()) }));
  ROUTES.push(createVaultBotRoutes({ store: () => runtime.store(), ownerId: () => runtime.ownerId(),
    bot: (req) => vaultBot(caller(req)), downloadDir: (botId) => join(dataDir, "vault-downloads", botId) }));
}

let fillState: string | null = null;
/** Where the browser sessions holding a filled password are remembered
 * across a restart. Session names only, never a password. */
export function vaultFillStateFile(): string | null { return fillState; }

let installed: NativeVaultRuntime | null = null;
/** The unlocked vault, for the browser's trusted login fill. Null while the
 * vault is locked or this server has none. */
export function unlockedVault(): { store: VaultStore; ownerId: string } | null {
  const store = installed?.store();
  const ownerId = installed?.ownerId();
  return store && ownerId ? { store, ownerId } : null;
}

export function vaultBot(caller: VaultCaller | null): string | null {
  return caller && caller.kind === "agents" && !caller.externalRuntime ? caller.botId : null;
}
