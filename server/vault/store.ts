// Native Vault persistence. Atomic's own provider and OAuth credentials are
// not stored here. The caller supplies a key from the trusted runtime; this
// module never creates a plaintext key file or returns stored secrets to a
// model. `apiKeyFor` hands a saved API key to the trusted request executor
// only, after the grant, expiry and destination checks.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { vaultGranted, vaultInputSchema, vaultMetadata, vaultUseAllowed, type VaultInput, type VaultItem, type VaultMetadata } from "../../shared/vault.ts";
import { apiAuthFor } from "../../shared/vault-api-providers.ts";
import { writeFileAtomic } from "../atomic.ts";

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_ITEMS = 3000;
const AAD = Buffer.from("atomic-native-vault:v1");
const identity = z.string().uuid();
const metadataSchema = z.object({
  id: identity, ownerId: identity, createdAt: z.number().int().nonnegative(), updatedAt: z.number().int().nonnegative(),
});
const envelopeSchema = z.object({
  version: z.literal(1), iv: z.string().regex(/^[0-9a-f]{24}$/),
  tag: z.string().regex(/^[0-9a-f]{32}$/), data: z.string().regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
}).strict();

export class VaultError extends Error {}
function owner(value: string): void {
  if (!identity.safeParse(value).success) throw new VaultError("Invalid Vault owner.");
}

export class VaultStore {
  readonly #directory: string;
  readonly #file: string;
  readonly #key: Buffer;

  constructor(directory: string, key: Buffer) {
    if (key.length !== 32) throw new VaultError("Vault encryption is unavailable.");
    this.#directory = directory;
    this.#file = join(directory, "vault.enc");
    this.#key = Buffer.from(key);
  }

  private read(): VaultItem[] {
    try {
      let stat;
      try { stat = lstatSync(this.#file); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) throw new Error();
      const envelope = envelopeSchema.parse(JSON.parse(readFileSync(this.#file, "utf8")));
      const decipher = createDecipheriv("aes-256-gcm", this.#key, Buffer.from(envelope.iv, "hex"));
      decipher.setAAD(AAD);
      decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
      const plain = Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]);
      try {
        // Separate metadata before the strict input schema validates each item.
        const raw: unknown = JSON.parse(plain.toString("utf8"));
        if (!Array.isArray(raw) || raw.length > MAX_ITEMS) throw new Error();
        const items = raw.map((value: unknown) => {
          if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
          const { id, ownerId, createdAt, updatedAt, ...input } = value as Record<string, unknown>;
          const metadata = metadataSchema.parse({ id, ownerId, createdAt, updatedAt });
          return { ...vaultInputSchema.parse(input), ...metadata };
        });
        if (new Set(items.map((item) => item.id)).size !== items.length) throw new Error();
        return items;
      } finally { plain.fill(0); }
    } catch { throw new VaultError("Vault is locked or unreadable."); }
  }

  private write(items: VaultItem[]): void {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(AAD);
    const plain = Buffer.from(JSON.stringify(items));
    try {
      const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
      const envelope = JSON.stringify({ version: 1, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), data: encrypted.toString("base64") });
      if (Buffer.byteLength(envelope) > MAX_BYTES) throw new VaultError("Vault has reached its size limit.");
      writeFileAtomic(this.#file, envelope, { mode: 0o600 });
    } finally { plain.fill(0); }
  }

  /** Cross-process writes refuse contention instead of losing an update.
   * A crash leaves the lock in place for explicit recovery, never guessing
   * that an older process has stopped writing. */
  private mutate<T>(fn: (items: VaultItem[]) => T): T {
    const lock = join(this.#directory, "write.lock");
    try { mkdirSync(this.#directory, { recursive: true, mode: 0o700 }); }
    catch { throw new VaultError("Vault could not be saved."); }
    try { mkdirSync(lock, { mode: 0o700 }); }
    catch { throw new VaultError("Vault is busy or needs recovery."); }
    try {
      const items = this.read();
      const result = fn(items);
      this.write(items);
      return result;
    } catch (error) {
      if (error instanceof VaultError) throw error;
      throw new VaultError("Vault could not be saved.");
    } finally { rmdirSync(lock); }
  }

  list(ownerId: string): VaultMetadata[] {
    owner(ownerId);
    return this.read().filter((item) => item.ownerId === ownerId).map(vaultMetadata);
  }

  /** The API keys this bot may use now: granted to it and not expired. */
  apiKeysFor(ownerId: string, botId: string, now: number): VaultMetadata[] {
    owner(ownerId);
    return this.read().filter((item) => item.kind === "apiKey" && item.ownerId === ownerId && vaultGranted(item, botId)
      && (item.expiresAt === null || now < item.expiresAt)).map(vaultMetadata);
  }

  /** The logins this bot may have filled for it now. Never the password. */
  loginsFor(ownerId: string, botId: string, now: number): VaultMetadata[] {
    owner(ownerId);
    return this.read().filter((item) => item.kind === "login" && item.ownerId === ownerId && vaultGranted(item, botId)
      && (item.expiresAt === null || now < item.expiresAt)).map(vaultMetadata);
  }

  /** The username and password for one fill, or null when this bot may not
   * use this login on this website now. For the trusted fill only: the
   * password must never reach a response, a log or a model. */
  loginFor(actor: { ownerId: string; botId: string; destination: string }, id: string, now: number): { username: string; password: string } | null {
    owner(actor.ownerId);
    const item = this.read().find((candidate) => candidate.id === id);
    if (!item || item.kind !== "login" || !vaultUseAllowed(item, actor, now)) return null;
    return { username: item.username, password: item.password };
  }

  /** The header to send for one use, or null when this bot may not use this
   * item at this destination now. For the request executor only: the value
   * must never reach a response, a log or a model. */
  apiKeyFor(actor: { ownerId: string; botId: string; destination: string }, id: string, now: number): { header: string; value: string; secret: string } | null {
    owner(actor.ownerId);
    const item = this.read().find((candidate) => candidate.id === id);
    if (!item || item.kind !== "apiKey" || !vaultUseAllowed(item, actor, now)) return null;
    const { header, prefix } = apiAuthFor(actor.destination, item);
    return { header, value: prefix + item.secret, secret: item.secret };
  }

  create(ownerId: string, input: unknown): VaultMetadata {
    owner(ownerId);
    const parsed = vaultInputSchema.safeParse(input);
    if (!parsed.success) throw new VaultError("Invalid Vault item.");
    return this.mutate((items) => {
      if (items.length >= MAX_ITEMS) throw new VaultError("Vault has reached its item limit.");
      const now = Date.now();
      const item = { ...parsed.data, id: randomUUID(), ownerId, createdAt: now, updatedAt: now };
      items.push(item);
      return vaultMetadata(item);
    });
  }

  /** Adds logins in one write. A login already saved for the same website
   * and username is left as it is and counted in `duplicates`. */
  /** One click for items saved before "every bot" existed: every login and
   * API key of this owner becomes usable by all of the owner's bots, still
   * only on its own website or addresses. Cards and contact details are
   * left alone (bots cannot use them). Returns how many changed. */
  allowAllBots(ownerId: string): number {
    owner(ownerId);
    return this.mutate((items) => {
      const now = Date.now();
      let changed = 0;
      for (const item of items) {
        if (item.ownerId !== ownerId || item.allBots === true || (item.kind !== "login" && item.kind !== "apiKey")) continue;
        item.allBots = true;
        item.updatedAt = now;
        changed++;
      }
      return changed;
    });
  }

  importLogins(ownerId: string, logins: VaultInput[]): { added: number; duplicates: number } {
    owner(ownerId);
    const parsed = logins.map((input) => vaultInputSchema.safeParse(input));
    if (parsed.some((result) => !result.success)) throw new VaultError("Invalid Vault item.");
    return this.mutate((items) => {
      // A login is the same login by website and username; an API token by where it is sent, how, and its name.
      const key = (item: VaultInput) => item.kind === "login" ? `${item.website}\n${item.username}`
        : item.kind === "apiKey" ? `key\n${item.origins.join(",")}\n${item.header.toLowerCase()}\n${item.label}` : `${item.kind}\n${item.label}`;
      const seen = new Set(items.filter((item) => item.ownerId === ownerId).map(key));
      const now = Date.now();
      let added = 0;
      for (const { data } of parsed as { data: VaultInput }[]) {
        if (seen.has(key(data))) continue;
        seen.add(key(data));
        items.push({ ...data, id: randomUUID(), ownerId, createdAt: now, updatedAt: now });
        added++;
      }
      if (items.length > MAX_ITEMS) throw new VaultError(`Vault holds up to ${MAX_ITEMS} items. This import would go over that.`);
      return { added, duplicates: logins.length - added };
    });
  }

  update(ownerId: string, id: string, input: unknown): VaultMetadata {
    owner(ownerId);
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new VaultError("Invalid Vault item.");
    return this.mutate((items) => {
      const index = items.findIndex((item) => item.id === id && item.ownerId === ownerId);
      const current = items[index];
      if (!current) throw new VaultError("Vault item is unavailable.");
      const { id: _id, ownerId: _owner, createdAt: _created, updatedAt: _updated, ...previous } = current;
      // Blank API key edits preserve the saved value, just like omission.
      const patch = { ...input } as Record<string, unknown>;
      if (current.kind === "apiKey" && typeof patch.secret === "string" && !patch.secret.trim()) delete patch.secret;
      const parsed = vaultInputSchema.safeParse({ ...previous, ...patch });
      if (!parsed.success) throw new VaultError("Invalid Vault item.");
      if (current.kind !== parsed.data.kind) throw new VaultError("A Vault item's category cannot change.");
      const item = { ...parsed.data, id, ownerId, createdAt: current.createdAt, updatedAt: Date.now() };
      items[index] = item;
      return vaultMetadata(item);
    });
  }

  remove(ownerId: string, id: string): void {
    owner(ownerId);
    this.mutate((items) => {
      const index = items.findIndex((item) => item.id === id && item.ownerId === ownerId);
      if (index < 0) throw new VaultError("Vault item is unavailable.");
      items.splice(index, 1);
    });
  }
}
