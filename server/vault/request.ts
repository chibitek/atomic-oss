// Bot use of a saved API key. The bot names an item and an HTTPS request;
// this module checks the grant, sends the request itself with the key in
// the item's header, and returns the response. The key never reaches the
// bot: it is absent from every result, scrubbed from text the destination
// echoes back, and not sent anywhere but the origins the owner listed
// (redirects are reported, not followed).
import type { IncomingMessage } from "node:http";
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { vaultOrigin } from "../../shared/vault.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import { VaultError, type VaultStore } from "./store.ts";

const MAX_REQUEST_BODY = 1_000_000;
const MAX_TEXT = 100_000;
const MAX_RESPONSE_BYTES = 50 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 120_000;
const DOWNLOAD_KEEP_MS = 7 * 24 * 60 * 60_000;
// Set by the transport, or able to reroute or smuggle the request.
const REFUSED_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding", "upgrade", "proxy-authorization", "te", "trailer"]);
const EXTENSIONS: Record<string, string> = {
  "audio/mpeg": ".mp3", "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/ogg": ".ogg", "audio/flac": ".flac", "audio/mp4": ".m4a",
  "video/mp4": ".mp4", "video/webm": ".webm", "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif",
  "application/pdf": ".pdf", "application/zip": ".zip", "application/json": ".json", "text/plain": ".txt", "text/csv": ".csv",
};

const requestSchema = z.object({
  item_id: z.string().uuid(),
  url: z.string().min(1).max(4096),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("GET"),
  headers: z.record(z.string().regex(/^[A-Za-z0-9-]{1,64}$/), z.string().regex(/^[\x20-\x7E]{0,4096}$/))
    .refine((headers) => Object.keys(headers).length <= 40).default({}),
  body: z.string().max(MAX_REQUEST_BODY).optional(),
  save_as: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/).optional(),
}).strict();

export type VaultRequestResult =
  | { ok: false; status: number; error: string }
  | { ok: true; status: number; contentType: string; bytes: number; text?: string; truncated?: boolean; savedTo?: string; location?: string };

export interface VaultRequestDeps {
  store: VaultStore;
  ownerId: string;
  botId: string;
  /** Where a response that is not text, or that the bot asked to keep, is written. */
  downloadDir: string;
  fetch?: typeof fetch;
  now?: () => number;
}

const REFUSED = "This bot may not use that Vault item at that address. Call vault_request with no arguments to see each item's allowed addresses.";

function isText(contentType: string): boolean {
  return /^text\/|[/+](?:json|xml)\b|^application\/(?:x-www-form-urlencoded|javascript|x-ndjson)\b/i.test(contentType);
}

async function readCapped(response: Response): Promise<Buffer | null> {
  if (!response.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

function save(directory: string, name: string, data: Buffer, now: number): string {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  for (const entry of readdirSync(directory)) {
    const file = join(directory, entry);
    try { if (now - statSync(file).mtimeMs > DOWNLOAD_KEEP_MS) unlinkSync(file); } catch { /* another turn removed it */ }
  }
  const file = join(directory, `${now}-${randomBytes(3).toString("hex")}-${name}`);
  writeFileSync(file, data, { mode: 0o600, flag: "wx" });
  return file;
}

/** One request on a bot's behalf. Every refusal reads the same whether the
 * item is missing, another owner's, not granted, expired, of another kind or
 * bound to a different address. */
export async function vaultRequest(raw: unknown, deps: VaultRequestDeps): Promise<VaultRequestResult> {
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, status: 400, error: "vault_request needs item_id and an HTTPS url. method, headers, body and save_as are optional." };
  const input = parsed.data;
  const now = (deps.now ?? Date.now)();
  const destination = vaultOrigin(input.url);
  if (!destination) return { ok: false, status: 400, error: "The url must be an https:// address with no username or password in it." };
  let key;
  try { key = deps.store.apiKeyFor({ ownerId: deps.ownerId, botId: deps.botId, destination }, input.item_id, now); }
  catch (error) {
    return { ok: false, status: 503, error: error instanceof VaultError ? error.message : "Vault could not complete the request." };
  }
  if (!key) return { ok: false, status: 403, error: REFUSED };
  const headers = new Headers();
  for (const [name, value] of Object.entries(input.headers)) {
    const lower = name.toLowerCase();
    if (REFUSED_HEADERS.has(lower)) return { ok: false, status: 400, error: `The ${name} header cannot be set.` };
    if (lower === key.header.toLowerCase()) return { ok: false, status: 400, error: `Leave out the ${name} header. Atomic adds it from the Vault item.` };
    headers.set(name, value);
  }
  headers.set(key.header, key.value);
  let response: Response;
  let data: Buffer | null;
  try {
    response = await (deps.fetch ?? fetch)(input.url, {
      method: input.method, headers, redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ...(input.body !== undefined && input.method !== "GET" ? { body: input.body } : {}),
    });
    data = await readCapped(response);
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    return { ok: false, status: 502, error: timedOut ? "The service did not answer in time." : "The service could not be reached." };
  }
  if (!data) return { ok: false, status: 502, error: "The response was larger than 50 MB and was not kept." };
  const contentType = (response.headers.get("content-type") ?? "").slice(0, 200);
  const result: VaultRequestResult = { ok: true, status: response.status, contentType, bytes: data.length };
  // A redirect could carry the key to an address the owner never listed.
  const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
  if (location) result.location = location.split(key.secret).join("[redacted]").slice(0, 2048);
  const text = isText(contentType) || data.length === 0;
  const scrubbed = text ? data.toString("utf8").split(key.value).join("[redacted]").split(key.secret).join("[redacted]") : "";
  if (text && !input.save_as) {
    result.text = scrubbed.slice(0, MAX_TEXT);
    if (scrubbed.length > MAX_TEXT) result.truncated = true;
    return result;
  }
  const mime = contentType.split(";")[0]!.trim().toLowerCase();
  const name = input.save_as ?? `response${EXTENSIONS[mime] ?? ".bin"}`;
  try { result.savedTo = save(deps.downloadDir, name, text ? Buffer.from(scrubbed) : data, now); }
  catch { return { ok: false, status: 503, error: "The response could not be saved on this computer." }; }
  return result;
}

/** The two routes the vault tools call, on the loopback internal API. `bot`
 * answers from the capability the harness minted for the turn; nothing in
 * the request body says who is asking. */
export function createVaultBotRoutes(deps: {
  store: () => VaultStore | null;
  ownerId: () => string | null;
  bot: (req: IncomingMessage) => string | null;
  downloadDir: (botId: string) => string;
  fetch?: typeof fetch;
  now?: () => number;
}): RouteHandler {
  return async ({ req, res, path, method, json, readBody }) => {
    if (!path.startsWith("/api/internal/vault/")) return PASS;
    res.setHeader("cache-control", "no-store");
    const botId = deps.bot(req);
    if (!botId) return json(res, 401, { error: "Vault tools are available to a bot during its own turn only." });
    const store = deps.store();
    const ownerId = deps.ownerId();
    if (!store || !ownerId) return json(res, 503, { error: "Vault is locked on this computer. It unlocks when the Atomic desktop app is open." });
    try {
      if (path === "/api/internal/vault/keys" && method === "GET") {
        const now = (deps.now ?? Date.now)();
        const items = store.apiKeysFor(ownerId, botId, now)
          .map(({ id, label, hints, origins, header, expiresAt }) => ({ id, label, hints, origins, header, expiresAt }));
        // Logins are filled by the browser's vault_fill_login tool, on their website only.
        const logins = store.loginsFor(ownerId, botId, now)
          .map(({ id, label, hints, origins, username, expiresAt }) => ({ id, label, hints, website: origins[0], username, expiresAt }));
        return json(res, 200, { items, logins });
      }
      if (path === "/api/internal/vault/request" && method === "POST") {
        const body = await readBody(req, MAX_REQUEST_BODY + 200_000).catch(() => null);
        if (deps.bot(req) !== botId || deps.store() !== store) return json(res, 403, { error: "Vault access changed. Try again." });
        const result = await vaultRequest(body, { store, ownerId, botId, downloadDir: deps.downloadDir(botId), fetch: deps.fetch, now: deps.now });
        const item = body && typeof body === "object" && "item_id" in body ? String(body.item_id).slice(0, 36) : "";
        console.log(`[vault] bot=${botId} item=${item} status=${result.status}${result.ok ? "" : " refused"}`);
        return result.ok ? json(res, 200, result) : json(res, result.status, { error: result.error });
      }
    } catch (error) {
      if (error instanceof VaultError) return json(res, 503, { error: error.message });
      return json(res, 503, { error: "Vault could not complete the request." });
    }
    return json(res, 404, { error: "not found" });
  };
}
