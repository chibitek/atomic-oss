// The atomic-rooms backend as Atomic talks to it: the rooms-api Edge
// Function for writes with rules, PostgREST (under RLS) for reads, human
// messages and the person's own settings. Identity is exchanged once per
// session: the Stiki token goes to /session and comes back as a short-lived
// rooms token whose auth.uid() is the Stiki user id.
import type { RefusalCode } from "../../shared/team-rooms.ts";

/** The atomic-rooms project. The publishable key is public by design; every
 * row is behind RLS and every rule-bearing write behind rooms-api. */
export const ROOMS_URL = "https://rooms.example.invalid";
export const ROOMS_PUBLISHABLE_KEY = "sb_publishable_HsGfeNEvgUktP-zyA_KAVQ_XxQvSzjm";

export interface RoomsBackendOptions {
  url?: string;
  key?: string;
  /** The current Stiki access token; null when signed out. */
  stikiToken: () => Promise<string | null>;
  fetch?: typeof fetch;
  now?: () => number;
}

export interface RoomsSession {
  token: string;
  expiresAt: number;
  userId: string;
  name: string;
  realm: string | null;
  realmName: string | null;
}

export type RoomsErrorCode = RefusalCode | "not_found" | "bad_request" | "backend" | "expired" | "offline";

export class RoomsApiError extends Error {
  readonly status: number;
  readonly code: RoomsErrorCode;

  constructor(status: number, code: RoomsErrorCode, message: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = "RoomsApiError";
  }
}

/** `bytes`: answer with the raw body. A Buffer body is sent as it is. */
interface RoomsRequest { method: string; body?: unknown; headers?: Record<string, string>; bytes?: true }

/** 25 MB on a slow connection. */
const FILE_TIMEOUT_MS = 5 * 60_000;

export class RoomsBackend {
  readonly url: string;
  readonly key: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private current: RoomsSession | null = null;
  private pending: Promise<RoomsSession> | null = null;

  private readonly options: RoomsBackendOptions;

  constructor(options: RoomsBackendOptions) {
    this.options = options;
    this.url = (options.url ?? ROOMS_URL).replace(/\/$/, "");
    this.key = options.key ?? ROOMS_PUBLISHABLE_KEY;
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  /** Forget the rooms session (sign-out, account switch). */
  reset(): void {
    this.current = null;
    this.pending = null;
  }

  cachedSession(): RoomsSession | null {
    return this.current;
  }

  /** A rooms session, exchanged from the Stiki token when the last one is
   * missing or within a minute of expiring. */
  async session(): Promise<RoomsSession> {
    if (this.current && this.current.expiresAt - 60_000 > this.now()) return this.current;
    if (!this.pending) {
      this.pending = this.exchange().finally(() => { this.pending = null; });
    }
    return this.pending;
  }

  private async exchange(): Promise<RoomsSession> {
    const stikiToken = await this.options.stikiToken();
    if (!stikiToken) throw new RoomsApiError(401, "not_signed_in", "Sign in to chieOS to use Team Rooms.");
    const body = await this.request<{ access_token: string; expires_at: number; user: { id: string; name: string; realm: string | null; realm_name: string | null } }>(
      "/functions/v1/rooms-api/session", { method: "POST", body: { stiki_token: stikiToken } });
    this.current = {
      token: body.access_token,
      expiresAt: body.expires_at * 1000,
      userId: body.user.id,
      name: body.user.name,
      realm: body.user.realm,
      realmName: body.user.realm_name,
    };
    return this.current;
  }

  /** POST a rooms-api route as the signed-in person. */
  async api<T>(route: string, body: Record<string, unknown> = {}): Promise<T> {
    return this.authed<T>(`/functions/v1/rooms-api/${route}`, { method: "POST", body });
  }

  /** GET rows under RLS. `query` is a PostgREST query string. */
  async select<T>(table: string, query: string): Promise<T[]> {
    return this.authed<T[]>(`/rest/v1/${table}?${query}`, { method: "GET" });
  }

  async insert<T>(table: string, row: Record<string, unknown>): Promise<T> {
    const rows = await this.authed<T[]>(`/rest/v1/${table}`, { method: "POST", body: row, headers: { prefer: "return=representation" } });
    return rows[0]!;
  }

  async update<T>(table: string, query: string, patch: Record<string, unknown>): Promise<T[]> {
    return this.authed<T[]>(`/rest/v1/${table}?${query}`, { method: "PATCH", body: patch, headers: { prefer: "return=representation" } });
  }

  /** Write `patch` to the row with this key, creating the row when it is
   * missing. Not PostgREST's merge-duplicates: that rewrites the key columns
   * too, and clients hold no UPDATE privilege on them, so every write after
   * the first was refused. */
  async upsert(table: string, key: Record<string, string>, patch: Record<string, unknown>): Promise<void> {
    const query = Object.entries(key).map(([column, value]) => `${column}=eq.${encodeURIComponent(value)}`).join("&");
    const updated = await this.update(table, query, patch);
    if (!updated.length) await this.insert(table, { ...key, ...patch });
  }

  // Files (server/team-rooms/files.ts), under the storage policies.

  async upload(path: string, bytes: Buffer, mime: string): Promise<void> {
    await this.authed(`/storage/v1/object/room-files/${path}`, { method: "POST", body: bytes, headers: { "content-type": mime } });
  }

  async download(path: string): Promise<Buffer> {
    return this.authed<Buffer>(`/storage/v1/object/authenticated/room-files/${path}`, { method: "GET", bytes: true });
  }

  async removeFile(path: string): Promise<void> {
    await this.authed(`/storage/v1/object/room-files/${path}`, { method: "DELETE" });
  }

  private async authed<T>(path: string, init: RoomsRequest): Promise<T> {
    const session = await this.session();
    try {
      return await this.request<T>(path, { ...init, token: session.token });
    } catch (error) {
      // An expired or revoked rooms session: exchange again once.
      if (error instanceof RoomsApiError && error.status === 401 && error.code !== "not_signed_in") {
        this.reset();
        const fresh = await this.session();
        return this.request<T>(path, { ...init, token: fresh.token });
      }
      if (error instanceof RoomsApiError && error.status === 401) this.reset();
      throw error;
    }
  }

  private async request<T>(path: string, init: RoomsRequest & { token?: string }): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.url}${path}`, {
        method: init.method,
        headers: {
          apikey: this.key,
          "content-type": "application/json",
          ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
          ...init.headers,
        },
        body: init.body === undefined ? undefined : Buffer.isBuffer(init.body) ? new Uint8Array(init.body) : JSON.stringify(init.body),
        signal: AbortSignal.timeout(init.bytes || Buffer.isBuffer(init.body) ? FILE_TIMEOUT_MS : 20_000),
      });
    } catch {
      throw new RoomsApiError(0, "offline", "Team Rooms are not reachable right now.");
    }
    if (init.bytes && response.ok) {
      try { return Buffer.from(await response.arrayBuffer()) as T; }
      catch { throw new RoomsApiError(0, "offline", "Team Rooms are not reachable right now."); }
    }
    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = text; }
    }
    if (!response.ok) {
      const record = data && typeof data === "object" ? data as Record<string, unknown> : {};
      const message = typeof record.error === "string" ? record.error : typeof record.message === "string" ? record.message : `Team Rooms answered ${response.status}.`;
      const code = typeof record.code === "string" && !/^\d|^PGRST|^[0-9A-Z]{5}$/.test(record.code) ? record.code as RoomsErrorCode
        : response.status === 401 ? "expired" : response.status === 404 ? "not_found" : "backend";
      throw new RoomsApiError(response.status, code, message);
    }
    return data as T;
  }
}
