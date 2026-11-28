// The desktop app's Chibitek sign-in, as a StikiSessionSource
// (server/stiki-session.ts).
//
// Electron main owns the sign-in and is the only place that refreshes it
// (electron/stiki-signin.mjs). It pushes the current access token and who it
// names over the private utility-process port whenever either changes; when
// the token this server holds is close to expiry, accessToken() asks main for
// a current one. The token is held in memory only: never written to config,
// never logged.
import { randomUUID } from "node:crypto";
import type { StikiIdentity, StikiSessionSource } from "./stiki-session.ts";

/** Ask main for a fresh token once the held one has less than this left. */
const ASK_BEFORE_MS = 5 * 60_000;
/** A token with less than this left is not handed out. */
const MIN_VALID_MS = 30_000;
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

interface HeldSession {
  token: string;
  expiresAt: number;
  identity: StikiIdentity;
}

type Send = (message: { type: "openmausbot:stiki-token-request"; requestId: string; refresh?: true }) => boolean;

const text = (value: unknown, max: number): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : null;

/** The pushed session: null for signed out, undefined when malformed. */
function decodeSession(raw: unknown): HeldSession | null | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const session = raw as Record<string, unknown>;
  const token = typeof session.accessToken === "string" && session.accessToken.length <= 16384 && JWT.test(session.accessToken)
    ? session.accessToken
    : null;
  const userId = text(session.userId, 200);
  if (!token || !userId || !Number.isSafeInteger(session.expiresAt)) return undefined;
  if (typeof session.name !== "string" || session.name.length > 320) return undefined;
  return {
    token,
    expiresAt: session.expiresAt as number,
    identity: { userId, name: session.name, orgId: text(session.orgId, 200), orgName: text(session.orgName, 200) },
  };
}

const sameIdentity = (a: StikiIdentity | null, b: StikiIdentity | null): boolean =>
  a === b || (!!a && !!b && a.userId === b.userId && a.name === b.name && a.orgId === b.orgId && a.orgName === b.orgName);

export class DesktopStikiSession implements StikiSessionSource {
  private held: HeldSession | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly waiting = new Map<string, () => void>();
  private asking: Promise<void> | null = null;
  private readonly send: Send;
  private readonly now: () => number;
  private readonly timeoutMs: number;

  constructor(send: Send, now: () => number = Date.now, timeoutMs = 20_000) {
    this.send = send;
    this.now = now;
    this.timeoutMs = timeoutMs;
  }

  /** Handles `openmausbot:stiki-session`; false for any other message. */
  receive(raw: unknown): boolean {
    const message = (raw as { data?: unknown } | null)?.data ?? raw;
    if (!message || typeof message !== "object" || Array.isArray(message)) return false;
    const record = message as Record<string, unknown>;
    if (record.type !== "openmausbot:stiki-session") return false;
    const next = decodeSession(record.session);
    if (next === undefined) throw new Error("invalid Chibitek session message");
    const before = this.held?.identity ?? null;
    this.held = next;
    if (typeof record.requestId === "string") {
      this.waiting.get(record.requestId)?.();
      this.waiting.delete(record.requestId);
    }
    if (!sameIdentity(before, next?.identity ?? null)) {
      for (const listener of this.listeners) listener();
    }
    return true;
  }

  identity(): StikiIdentity | null {
    return this.held?.identity ?? null;
  }

  async accessToken(): Promise<string | null> {
    if (!this.held) return null;
    if (this.held.expiresAt - this.now() <= ASK_BEFORE_MS) await this.askMain();
    const held = this.held as HeldSession | null;
    return held && held.expiresAt - this.now() > MIN_VALID_MS ? held.token : null;
  }

  /** A server refused the held token: ask main to refresh it now (main
   * rate-limits this), then hand out whatever it answered. */
  async refresh(): Promise<string | null> {
    if (!this.held) return null;
    await this.askMain(true);
    const held = this.held as HeldSession | null;
    return held && held.expiresAt - this.now() > MIN_VALID_MS ? held.token : null;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private askMain(refresh = false): Promise<void> {
    if (this.asking && !refresh) return this.asking;
    const requestId = randomUUID();
    const answered = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(requestId);
        resolve();
      }, this.timeoutMs);
      timer.unref?.();
      this.waiting.set(requestId, () => {
        clearTimeout(timer);
        resolve();
      });
      if (!this.send({ type: "openmausbot:stiki-token-request", requestId, ...(refresh ? { refresh: true as const } : {}) })) {
        clearTimeout(timer);
        this.waiting.delete(requestId);
        resolve();
      }
    });
    // A forced refresh runs on its own; it never replaces the shared ask.
    if (refresh) return answered;
    this.asking = answered.finally(() => {
      this.asking = null;
    });
    return this.asking;
  }
}
