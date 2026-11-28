// Where connected Google and Microsoft accounts' refresh tokens are kept.
//
// Desktop: Electron owns credentials.bin (OS-encrypted). It hands the saved
// accounts to this server once, in OMB_OAUTH_ACCOUNTS at spawn, and every
// change goes back over the private utility-process port as the complete
// account map. Browser development and hosted servers have no Electron, so
// they keep one AES-256-GCM file under providers/ in the data folder (never
// part of a workspace backup), keyed by a 0600 key file beside it. When the
// OS store could not be read this launch, nothing can be saved at all.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { writeFileAtomic } from "./atomic.ts";
import { ACCOUNT_ID, OAUTH_PROVIDER_IDS } from "../shared/oauth-providers.ts";

export const MAX_OAUTH_ACCOUNTS = 40;
export const OAUTH_ACCOUNTS_ENV = "OMB_OAUTH_ACCOUNTS";

const storedAccountSchema = z.object({
  provider: z.enum(OAUTH_PROVIDER_IDS),
  email: z.string().min(3).max(320),
  name: z.string().max(200).optional(),
  subject: z.string().min(1).max(200),
  tenant: z.string().max(100).optional(),
  refreshToken: z.string().min(1).max(8192),
  scopes: z.array(z.string().max(300)).max(64),
  addedAt: z.number().int().nonnegative(),
  status: z.literal("reauth").optional(),
}).strict();
export type StoredOAuthAccount = z.infer<typeof storedAccountSchema>;
export type StoredOAuthAccounts = Record<string, StoredOAuthAccount>;

/** Only well-formed records survive; anything else is dropped rather than
 * trusted, so one bad entry cannot hide the rest. */
export function parseStoredAccounts(raw: unknown): StoredOAuthAccounts {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: StoredOAuthAccounts = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!ACCOUNT_ID.test(id) || Object.keys(out).length >= MAX_OAUTH_ACCOUNTS) continue;
    const parsed = storedAccountSchema.safeParse(value);
    if (parsed.success && id.startsWith(`${parsed.data.provider}:`)) out[id] = parsed.data;
  }
  return out;
}

/** Read the accounts Electron passed at spawn and remove the variable, so
 * no engine or tool process this server starts can inherit it. */
export function takeAccountsFromEnvironment(env: NodeJS.ProcessEnv = process.env): StoredOAuthAccounts {
  const raw = env[OAUTH_ACCOUNTS_ENV];
  delete env[OAUTH_ACCOUNTS_ENV];
  if (!raw) return {};
  try {
    return parseStoredAccounts(JSON.parse(raw));
  } catch {
    return {};
  }
}

export interface OAuthAccountVault {
  readonly kind: "desktop" | "file" | "unavailable";
  load(): StoredOAuthAccounts;
  /** Persist the complete account map. Resolves only once it is durable. */
  save(accounts: StoredOAuthAccounts): Promise<void>;
}

export class UnavailableAccountVault implements OAuthAccountVault {
  readonly kind = "unavailable" as const;
  private readonly accounts: StoredOAuthAccounts;
  constructor(accounts: StoredOAuthAccounts = {}) {
    this.accounts = accounts;
  }
  load(): StoredOAuthAccounts {
    return structuredClone(this.accounts);
  }
  async save(): Promise<void> {
    throw new Error("Atomic could not open this computer's secure credential store this launch, so accounts cannot be saved. Quit and reopen Atomic, then try again.");
  }
}

type SendPrivateMessage = (message: { type: "openmausbot:oauth-accounts-save"; requestId: string; accounts: StoredOAuthAccounts }) => boolean;

/** Round-trips each save through Electron's serialized credential writer. */
export class DesktopAccountVault implements OAuthAccountVault {
  readonly kind = "desktop" as const;
  private readonly initial: StoredOAuthAccounts;
  private readonly send: SendPrivateMessage;
  private readonly timeoutMs: number;
  private readonly pending = new Map<string, { resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();

  constructor(initial: StoredOAuthAccounts, send: SendPrivateMessage, timeoutMs = 30_000) {
    this.initial = initial;
    this.send = send;
    this.timeoutMs = timeoutMs;
  }

  load(): StoredOAuthAccounts {
    return structuredClone(this.initial);
  }

  save(accounts: StoredOAuthAccounts): Promise<void> {
    const requestId = randomUUID();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error("The secure credential store did not respond. Try again."));
      }, this.timeoutMs);
      timer.unref?.();
      this.pending.set(requestId, { resolve, reject, timer });
      if (this.send({ type: "openmausbot:oauth-accounts-save", requestId, accounts })) return;
      clearTimeout(timer);
      this.pending.delete(requestId);
      reject(new Error("The secure credential store is unavailable in this build."));
    });
  }

  /** Electron's reply. True when the message was this vault's. */
  receive(raw: unknown): boolean {
    const message = (raw as { data?: unknown } | null)?.data ?? raw;
    if (!message || typeof message !== "object" || Array.isArray(message)) return false;
    const value = message as Record<string, unknown>;
    if (value.type !== "openmausbot:oauth-accounts-save-result" || typeof value.requestId !== "string") return false;
    const pending = this.pending.get(value.requestId);
    if (!pending) return true;
    this.pending.delete(value.requestId);
    clearTimeout(pending.timer);
    if (value.ok === true) pending.resolve();
    else pending.reject(new Error(typeof value.error === "string" && value.error ? value.error.slice(0, 180) : "The account could not be saved"));
    return true;
  }
}

const FILE_VERSION = 1;
const AUTH_TAG_BYTES = 16;
/** Node accepts GCM tags as short as 4 bytes unless told otherwise, and a
 * short tag is far easier to forge, so only the full tag this file is written
 * with is read back. */
const fullAuthTag = z.string().refine((tag) => Buffer.from(tag, "base64").length === AUTH_TAG_BYTES);

/** One encrypted file for servers without Electron. The directory sits under
 * providers/, which workspace backups never export. */
export class FileAccountVault implements OAuthAccountVault {
  readonly kind = "file" as const;
  private readonly directory: string;

  constructor(dataDir: string) {
    this.directory = join(dataDir, "providers", "oauth-accounts");
  }

  private key(): Buffer {
    const file = join(this.directory, "key");
    try {
      const existing = readFileSync(file, "utf8").trim();
      if (/^[0-9a-f]{64}$/u.test(existing)) return Buffer.from(existing, "hex");
    } catch {
      // first save
    }
    const key = randomBytes(32);
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    writeFileAtomic(file, `${key.toString("hex")}\n`, { mode: 0o600 });
    return key;
  }

  load(): StoredOAuthAccounts {
    let raw: string;
    try {
      raw = readFileSync(join(this.directory, "accounts.enc"), "utf8");
    } catch {
      return {};
    }
    try {
      const envelope = z.object({ v: z.literal(FILE_VERSION), iv: z.string(), tag: fullAuthTag, data: z.string() }).parse(JSON.parse(raw));
      const decipher = createDecipheriv("aes-256-gcm", this.key(), Buffer.from(envelope.iv, "base64"), { authTagLength: AUTH_TAG_BYTES });
      decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
      const plain = Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]).toString("utf8");
      return parseStoredAccounts(JSON.parse(plain));
    } catch {
      console.error("[accounts] the saved account file could not be decrypted; connected accounts are not loaded");
      return {};
    }
  }

  async save(accounts: StoredOAuthAccounts): Promise<void> {
    const key = this.key();
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(accounts), "utf8"), cipher.final()]);
    const envelope = { v: FILE_VERSION, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    writeFileAtomic(join(this.directory, "accounts.enc"), JSON.stringify(envelope), { mode: 0o600 });
  }
}
