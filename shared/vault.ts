import { z } from "zod";

/** Only absolute HTTPS origins can receive a saved item. Paths never broaden
 * authority to sibling domains, frames, ports or subdomains. */
export function vaultOrigin(raw: string): string | null {
  if (raw.length > 2048 || [...raw].some((c) => c.charCodeAt(0) <= 32 || c.charCodeAt(0) === 127) || raw.includes("\\")) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.hostname.endsWith(".")) return null;
    return url.origin;
  } catch { return null; }
}

const text = (max: number) => z.string().max(max);
const origin = z.string().refine((value) => vaultOrigin(value) !== null).transform((value) => vaultOrigin(value)!);
const address = z.object({
  name: text(200), line1: text(300), line2: text(300), city: text(200),
  region: text(200), postalCode: text(40), country: text(100),
}).strict();
const base = {
  label: z.string().trim().min(1).max(200), hints: text(1000),
  botIds: z.array(z.string().uuid()).max(100).refine((ids) => new Set(ids).size === ids.length),
  /** Every bot of the owner may use the item, including bots made later
   * (Erick, 2026-11-13: no per-item setup). The default for a new or
   * imported item; `botIds` then adds nothing. Absent on items saved before
   * it existed, which keep their own list. */
  allBots: z.boolean().optional(),
  expiresAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
};

/** Reject unknown fields rather than accidentally persisting secrets in
 * metadata. CVC is deliberately absent: it belongs to a single secure use. */
export const vaultInputSchema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("login"), website: origin,
    username: z.string().min(1).max(320), password: z.string().min(1).max(4096),
  }).strict(),
  z.object({ ...base, kind: z.literal("card"), origins: z.array(origin).min(1).max(50),
    number: z.string().regex(/^\d{12,19}$/), expiryMonth: z.number().int().min(1).max(12),
    expiryYear: z.number().int().min(2000).max(9999), billing: address,
  }).strict(),
  z.object({ ...base, kind: z.literal("contact"), origins: z.array(origin).min(1).max(50),
    address, email: z.union([z.literal(""), z.string().email().max(320)]), phone: text(80),
  }).strict(),
  // An API key a granted bot may send, in one named header, to the listed
  // origins. The value is visible ASCII only, so it can never split a header.
  // A key may be saved with no origin yet (many are kept under a name alone,
  // with no website): it is stored, and no bot can send it anywhere until
  // its owner adds an address.
  z.object({ ...base, kind: z.literal("apiKey"), origins: z.array(origin).max(50),
    authMode: z.enum(["auto", "custom"]).optional(),
    header: z.string().regex(/^[A-Za-z0-9-]{1,64}$/).default("Authorization"), prefix: z.string().regex(/^[\x20-\x7E]{0,32}$/).default("Bearer "),
    secret: z.string().regex(/^[\x21-\x7E]{1,8192}$/),
  }).strict(),
]);

export type VaultInput = z.infer<typeof vaultInputSchema>;
export type VaultItem = VaultInput & { id: string; ownerId: string; createdAt: number; updatedAt: number };
export type VaultMetadata = {
  id: string; kind: VaultInput["kind"]; label: string; hints: string;
  botIds: string[]; allBots: boolean; expiresAt: number | null; origins: string[];
  username?: string; lastFour?: string; expiryMonth?: number; expiryYear?: number;
  address?: z.infer<typeof address>; billing?: z.infer<typeof address>; email?: string; phone?: string;
  header?: string; prefix?: string; authMode?: "auto" | "custom";
  createdAt: number; updatedAt: number;
};

/** Explicit allowlist. Never spread a stored item into a response. */
export function vaultMetadata(item: VaultItem): VaultMetadata {
  return {
    id: item.id, kind: item.kind, label: item.label, hints: item.hints,
    botIds: [...item.botIds], allBots: item.allBots === true, expiresAt: item.expiresAt,
    origins: item.kind === "login" ? [item.website] : [...item.origins],
    ...(item.kind === "login" ? { username: item.username } : {}),
    ...(item.kind === "card" ? { lastFour: item.number.slice(-4), expiryMonth: item.expiryMonth, expiryYear: item.expiryYear, billing: { ...item.billing } } : {}),
    ...(item.kind === "contact" ? { address: { ...item.address }, email: item.email, phone: item.phone } : {}),
    ...(item.kind === "apiKey" ? { header: item.header, prefix: item.prefix, ...(item.authMode ? { authMode: item.authMode } : {}) } : {}),
    createdAt: item.createdAt, updatedAt: item.updatedAt,
  };
}

/** Whether this bot is one the owner let use the item: every bot, or one
 * on its list. The owner, expiry and destination are checked apart. */
export const vaultGranted = (item: Pick<VaultItem, "allBots" | "botIds">, botId: string): boolean =>
  item.allBots === true || item.botIds.includes(botId);

export function vaultUseAllowed(item: VaultItem, actor: { ownerId: string; botId: string; destination: string }, now: number): boolean {
  const destination = vaultOrigin(actor.destination);
  return Number.isSafeInteger(now) && now >= 0 && item.ownerId === actor.ownerId && vaultGranted(item, actor.botId)
    && (item.expiresAt === null || now < item.expiresAt) && destination !== null
    && (item.kind === "login" ? item.website === destination : item.origins.includes(destination));
}
