// What every account tool shares: the account and call types, argument
// basics, and one authenticated request to Google or Microsoft Graph.
import { z } from "zod";

import { OAUTH_PROVIDERS, type AccountProviderId, type AccountToolFamily } from "../shared/oauth-providers.ts";
import type { AppleAccount, AppleDataClient } from "./apple-data.ts";
import type { StoredOAuthAccount } from "./oauth-account-vault.ts";
import type { ApproveSend } from "./send-gate.ts";

const HTTP_TIMEOUT_MS = 30_000;
const MAX_RESULT_CHARS = 48_000;
const MAX_JSON_BYTES = 4 * 1024 * 1024;
export const MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024;

export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}


export const READS: McpToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
export const CREATES: McpToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
/** Sends mail or invitations to other people: cannot be taken back. */
export const SENDS: McpToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };

export const accountArg = { type: "string", description: "Email address of the account to use. Optional only when this bot has exactly one account of this provider." };
export const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
export const noNewlines = (value: string) => !/[\r\n]/.test(value);

export const base = z.object({ account: z.string().max(320).optional() });

export interface ToolDefinition {
  name: string;
  provider: AccountProviderId | null;
  family?: AccountToolFamily;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
  args: z.ZodType;
}

export type AllowedAccount = (StoredOAuthAccount & { id: string }) | AppleAccount;

export function providerLabel(provider: AccountProviderId): string {
  return provider === "apple" ? "Apple" : OAUTH_PROVIDERS[provider].label;
}

export interface ToolContext {
  allowed: readonly AllowedAccount[];
  /** The Apple data helper on this Mac (apple-data.ts); absent elsewhere. */
  apple?: AppleDataClient;
  accessToken(accountId: string): Promise<string>;
  invalidate(accountId: string): void;
  fetch?: typeof fetch;
  /** Raises the send card (server/send-gate.ts). Without it every send is refused. */
  approveSend?: ApproveSend;
}

export interface ToolOutcome {
  text: string;
  isError: boolean;
}

export class ToolInputError extends Error {}

export function bounded(text: string, limit = MAX_RESULT_CHARS): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n[truncated: ask for less]`;
}

export function addresses(value: string | string[] | undefined, field: string): string[] {
  if (value === undefined) return [];
  const list = (Array.isArray(value) ? value : value.split(",")).map((item) => item.trim()).filter(Boolean);
  if (list.length > 50) throw new ToolInputError(`${field}: at most 50 addresses`);
  for (const item of list) {
    if (!EMAIL.test(item)) throw new ToolInputError(`${field}: "${item.slice(0, 80)}" is not an email address`);
  }
  return list;
}

export class ProviderApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function readLimited(response: Response, limit: number): Promise<Buffer | null> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > limit) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export function providerErrorMessage(body: unknown, status: number): string {
  const error = (body as { error?: unknown } | null)?.error;
  const message = typeof error === "string"
    ? error
    : error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message
      : "";
  return (message || `request failed with HTTP ${status}`).split(/\r?\n/)[0]!.slice(0, 300);
}

export type Expect = "json" | "bytes" | "none";

export async function call(ctx: ToolContext, account: AllowedAccount, url: string, init: RequestInit & { expect: "json" }): Promise<unknown>;
export async function call(ctx: ToolContext, account: AllowedAccount, url: string, init: RequestInit & { expect: "bytes" }): Promise<Buffer | null>;
export async function call(ctx: ToolContext, account: AllowedAccount, url: string, init: RequestInit & { expect: "none" }): Promise<void>;
export async function call(ctx: ToolContext, account: AllowedAccount, url: string, init: RequestInit & { expect: Expect }): Promise<unknown> {
  const fetcher = ctx.fetch ?? fetch;
  const { expect, ...request } = init;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = await ctx.accessToken(account.id);
    const headers = new Headers(request.headers);
    headers.set("authorization", `Bearer ${token}`);
    if (!headers.has("accept") && expect === "json") headers.set("accept", "application/json");
    const response = await fetcher(url, { ...request, headers, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
    if (response.status === 401 && attempt === 0) {
      await response.body?.cancel().catch(() => {});
      ctx.invalidate(account.id);
      continue;
    }
    if (!response.ok) {
      const raw = await readLimited(response, 64 * 1024);
      let body: unknown = null;
      try {
        body = raw ? JSON.parse(raw.toString("utf8")) : null;
      } catch {
        body = null;
      }
      const message = providerErrorMessage(body, response.status);
      if (response.status === 403) throw new ProviderApiError(403, `${account.email} does not allow this: ${message}`);
      if (response.status === 404) throw new ProviderApiError(404, `Not found in ${account.email}: ${message}`);
      throw new ProviderApiError(response.status, `${providerLabel(account.provider)} refused the request for ${account.email}: ${message}`);
    }
    if (expect === "none") {
      await response.body?.cancel().catch(() => {});
      return undefined;
    }
    const bytes = await readLimited(response, expect === "json" ? MAX_JSON_BYTES : MAX_DOWNLOAD_BYTES);
    if (expect === "bytes") return bytes;
    if (!bytes) throw new ProviderApiError(502, "The response was too large");
    try {
      return JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new ProviderApiError(502, "The service returned an unreadable response");
    }
  }
  throw new ProviderApiError(401, `${account.email} needs to sign in again: open Settings → Accounts and connect it again.`);
}

export function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ProviderApiError(502, `Unexpected ${what} response`);
  return parsed.data;
}

export function json(value: unknown): string {
  return JSON.stringify(value, null, 1);
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const GRAPH = "https://graph.microsoft.com/v1.0";

export const graphRecipient = z.object({ emailAddress: z.object({ address: z.string().optional(), name: z.string().optional() }).optional() });

export function recipient(value: z.infer<typeof graphRecipient> | null | undefined): string | undefined {
  const address = value?.emailAddress?.address;
  const name = value?.emailAddress?.name;
  return address ? (name && name !== address ? `${name} <${address}>` : address) : undefined;
}

export type Runner = (ctx: ToolContext, account: AllowedAccount, args: never) => Promise<string>;
