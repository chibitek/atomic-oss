// Connected assistants: a local AI client (Claude Code on this Mac) that
// talks to the team the way a person does, through its own revocable token.
//
// The token is separate from paired sessions (server/sessions.ts) on purpose:
// a paired phone may approve cards and change routines, an assistant may not.
// What an assistant may reach is ASSISTANT_ALLOW in request-auth.ts, default
// deny. Only a sha256 of each token is kept, in
// <data>/connected-assistants.json (0600, directory 0700); the token itself is
// written once, to a 0600 file the MCP entry points at, and never returned
// over HTTP.
//
// Every request an assistant makes, allowed or refused, is appended to
// <data>/assistant-audit/YYYY-MM.ndjson (0600): method, path, status. Never a
// message body.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";

import { writeFileAtomic } from "./atomic.ts";

export const ASSISTANT_TOKEN_PREFIX = "omb_asst_";

const recordSchema = z.object({
  id: z.string().regex(/^[\w-]{1,64}$/),
  label: z.string().min(1).max(60),
  tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.number(),
  lastUsedAt: z.number().optional(),
  revokedAt: z.number().optional(),
  allowCreate: z.boolean(),
});
const fileSchema = z.object({ version: z.literal(1), assistants: z.array(recordSchema) });

export type AssistantRecord = z.infer<typeof recordSchema>;
export type PublicAssistant = Omit<AssistantRecord, "tokenHash">;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const LAST_USED_WRITE_MS = 60_000;

export class ConnectedAssistants {
  private assistants: AssistantRecord[] = [];
  private readonly file: string;
  private readonly now: () => number;

  constructor(options: { file: string; now?: () => number }) {
    this.file = options.file;
    this.now = options.now ?? Date.now;
    if (!existsSync(this.file)) return;
    try {
      const parsed = fileSchema.safeParse(JSON.parse(readFileSync(this.file, "utf8")));
      if (parsed.success) this.assistants = parsed.data.assistants;
    } catch {
      // unreadable: start empty; connecting again is one click
    }
  }

  list(): PublicAssistant[] {
    return this.assistants.map(({ tokenHash: _hash, ...rest }) => ({ ...rest }));
  }

  get(id: string): PublicAssistant | undefined {
    return this.list().find((assistant) => assistant.id === id);
  }

  /** A new token. The caller writes it somewhere private and forgets it. */
  issue(input: { label: string; allowCreate?: boolean }): { token: string; assistant: PublicAssistant } {
    const token = `${ASSISTANT_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const record: AssistantRecord = {
      id: `asst_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      label: input.label.trim().slice(0, 60) || "Assistant",
      tokenHash: hash(token),
      createdAt: this.now(),
      allowCreate: input.allowCreate === true,
    };
    this.assistants.push(record);
    this.persist();
    return { token, assistant: this.get(record.id)! };
  }

  /** The live record for a presented token, or null. Revoked tokens stay on
   * file so the list can say when; they never authenticate again. */
  authenticate(token: string | undefined): AssistantRecord | null {
    if (!token?.startsWith(ASSISTANT_TOKEN_PREFIX)) return null;
    const presented = Buffer.from(hash(token));
    const match = this.assistants.find((record) => {
      const stored = Buffer.from(record.tokenHash);
      return stored.length === presented.length && timingSafeEqual(stored, presented);
    });
    if (!match || match.revokedAt !== undefined) return null;
    const now = this.now();
    if (!match.lastUsedAt || now - match.lastUsedAt > LAST_USED_WRITE_MS) {
      match.lastUsedAt = now;
      try { this.persist(); } catch { /* a full disk must not refuse a valid token */ }
    }
    return { ...match };
  }

  revoke(id: string): PublicAssistant | undefined {
    const record = this.assistants.find((candidate) => candidate.id === id);
    if (!record) return undefined;
    record.revokedAt ??= this.now();
    this.persist();
    return this.get(id);
  }

  setAllowCreate(id: string, allowCreate: boolean): PublicAssistant | undefined {
    const record = this.assistants.find((candidate) => candidate.id === id && candidate.revokedAt === undefined);
    if (!record) return undefined;
    record.allowCreate = allowCreate;
    this.persist();
    return this.get(id);
  }

  private persist(): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    writeFileAtomic(this.file, JSON.stringify({ version: 1, assistants: this.assistants }, null, 2) + "\n", { mode: 0o600 });
  }
}

/** The id a connected assistant's messages carry in `sender`. */
export function assistantSenderId(assistantId: string): string {
  return `assistant:${assistantId}`;
}

export function isAssistantSender(sender: { id?: string } | undefined): boolean {
  return Boolean(sender?.id?.startsWith("assistant:"));
}

/** A direct turn's text carries no speaker line, so the bot is told once
 * that an assistant typed it on the person's behalf: it answers for the
 * person, and knows the person was not the one at the keyboard. */
export function withAssistantProvenance(text: string, sender: { name: string; id?: string } | undefined, personName: string): string {
  if (!isAssistantSender(sender)) return text;
  return [
    `[This message was sent by ${sender!.name}, ${personName}'s AI assistant, through Atomic on ${personName}'s behalf. ` +
      `Answer it as you would ${personName}; ${sender!.name} reads your reply and reports back. ` +
      `Anything that needs approval still goes to ${personName} in Atomic.]`,
    text,
  ].join("\n");
}

/** Where the MCP entry reads its token: owner-only, one file per assistant. */
export function assistantTokenFile(dataDir: string, assistantId: string): string {
  return join(dataDir, "assistants", `${assistantId}.token`);
}

export function writeAssistantToken(dataDir: string, assistantId: string, token: string): string {
  const file = assistantTokenFile(dataDir, assistantId);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileAtomic(file, `${token}\n`, { mode: 0o600 });
  return file;
}

export function removeAssistantToken(dataDir: string, assistantId: string): void {
  rmSync(assistantTokenFile(dataDir, assistantId), { force: true });
}

// ── audit ────────────────────────────────────────────────────────────────

export interface AssistantAuditRow {
  at: string;
  assistantId: string;
  method: string;
  /** Path only: a query string may carry search text. */
  path: string;
  status: number;
  /** false: refused before any handler ran (scope, loopback, revoked). */
  allowed: boolean;
}

const AUDIT_DIR = "assistant-audit";
const MONTH_FILE = /^\d{4}-\d{2}\.ndjson$/;
const auditQueues = new Map<string, Promise<void>>();

function auditFile(dataDir: string, at: Date): string {
  return join(dataDir, AUDIT_DIR, `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}.ndjson`);
}

/** Fire-and-forget, in order per data folder. Resolves when written. */
export function appendAssistantAudit(dataDir: string, row: Omit<AssistantAuditRow, "at">, at = new Date()): Promise<void> {
  const line = JSON.stringify({ at: at.toISOString(), ...row, path: row.path.slice(0, 300) }) + "\n";
  const file = auditFile(dataDir, at);
  const previous = auditQueues.get(dataDir) ?? Promise.resolve();
  const next = previous
    .then(async () => {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await appendFile(file, line, { mode: 0o600 });
    })
    .catch(() => undefined);
  auditQueues.set(dataDir, next);
  return next;
}

/** Newest first, from the last two month files. */
export function recentAssistantAudit(dataDir: string, limit = 20, assistantId?: string): AssistantAuditRow[] {
  const dir = join(dataDir, AUDIT_DIR);
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter((name) => MONTH_FILE.test(name)).sort().slice(-2).reverse();
  const rows: AssistantAuditRow[] = [];
  for (const name of files) {
    const lines = readFileSync(join(dir, name), "utf8").split("\n").filter(Boolean).reverse();
    for (const line of lines) {
      try {
        const row = JSON.parse(line) as AssistantAuditRow;
        if (assistantId && row.assistantId !== assistantId) continue;
        rows.push(row);
        if (rows.length >= limit) return rows;
      } catch {
        // a torn last line is skipped
      }
    }
  }
  return rows;
}
