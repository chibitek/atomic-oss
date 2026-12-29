// The tools a bot gets for its allowed Google, Microsoft and Apple accounts. The
// stdio proxy (accounts-proxy.ts) only lists them and forwards calls; every
// call runs here, in the server, with the chosen account's access token,
// after the internal route has re-checked that this bot may use it.
import { z } from "zod";

import { OAUTH_PROVIDERS, type AccountProviderId, type AccountToolFamily } from "../shared/oauth-providers.ts";
import { APPLE_FAMILY_LABEL, APPLE_RUNNERS, APPLE_TOOLS, accountMissing } from "./apple-account-tools.ts";
import {
  CREATES, GRAPH, MAX_DOWNLOAD_BYTES, READS, SENDS, ToolInputError, accountArg, addresses, base, bounded, call, graphRecipient, htmlToText, json, noNewlines, parse, providerLabel, recipient,
  type AllowedAccount, type Runner, type ToolContext, type ToolDefinition, type ToolOutcome,
} from "./oauth-account-core.ts";
import { CALENDAR_RUNNERS, GOOGLE_CALENDAR_TOOLS, OUTLOOK_CALENDAR_TOOLS } from "./oauth-calendar-tools.ts";
import { officeKind, officeText } from "./office-text.ts";
import { gateSend, SendRefused, type OutboundSend } from "./send-gate.ts";

export type { AllowedAccount, McpToolAnnotations, ToolContext, ToolOutcome } from "./oauth-account-core.ts";
export { ToolInputError } from "./oauth-account-core.ts";
export { graphDateTime } from "./oauth-calendar-tools.ts";

const MAX_BODY_CHARS = 20_000;
const MAX_FILE_TEXT_CHARS = 40_000;

const emailList = z.union([z.string(), z.array(z.string()).max(50)]);


const searchArgs = base.extend({ q: z.string().min(1).max(500), max: z.number().int().min(1).max(25).optional() }).strict();
const idArgs = (key: "id" | "draftId" | "fileId") => base.extend({ [key]: z.string().min(1).max(512).regex(/^[A-Za-z0-9!_.=+\-/~:]+$/, "not a valid id") }).strict();
const draftArgs = base.extend({
  to: emailList,
  subject: z.string().max(998).refine(noNewlines, "subject must be one line"),
  body: z.string().max(200_000),
  cc: emailList.optional(),
}).strict();
const listAccountsArgs = z.object({}).strict();

const searchSchema = (what: string) => ({
  type: "object",
  properties: { account: accountArg, q: { type: "string", description: what }, max: { type: "integer", minimum: 1, maximum: 25, description: "Most results to return (default 10)." } },
  required: ["q"],
  additionalProperties: false,
});
const idSchema = (key: string, what: string) => ({
  type: "object",
  properties: { account: accountArg, [key]: { type: "string", description: what } },
  required: [key],
  additionalProperties: false,
});
const addressList = { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }], description: "One address, a comma-separated list, or an array of addresses." };
const draftSchema = {
  type: "object",
  properties: { account: accountArg, to: addressList, subject: { type: "string" }, body: { type: "string", description: "Plain-text message body." }, cc: addressList },
  required: ["to", "subject", "body"],
  additionalProperties: false,
};
export const ACCOUNT_TOOLS: readonly ToolDefinition[] = [
  { name: "list_accounts", provider: null, description: "List the Google, Microsoft and Apple accounts this bot may use, by email.", inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: READS, args: listAccountsArgs },
  { name: "gmail_search", provider: "google", family: "gmail", description: "Search Gmail with Gmail search syntax (e.g. from:alex newer_than:7d). Returns message ids, senders, subjects, dates and snippets.", inputSchema: searchSchema("Gmail search query."), annotations: READS, args: searchArgs },
  { name: "gmail_read", provider: "google", family: "gmail", description: "Read one Gmail message by id: headers, plain-text body and attachment names.", inputSchema: idSchema("id", "Message id from gmail_search."), annotations: READS, args: idArgs("id") },
  { name: "gmail_create_draft", provider: "google", family: "gmailSend", description: "Create a plain-text Gmail draft. Nothing is sent until gmail_send_draft.", inputSchema: draftSchema, annotations: CREATES, args: draftArgs },
  { name: "gmail_send_draft", provider: "google", family: "gmailSend", description: "Send an existing Gmail draft by its draft id.", inputSchema: idSchema("draftId", "Draft id from gmail_create_draft."), annotations: SENDS, args: idArgs("draftId") },
  ...GOOGLE_CALENDAR_TOOLS,
  { name: "drive_search", provider: "google", family: "drive", description: "Search Google Drive files by words in their name or content.", inputSchema: searchSchema("Words to look for."), annotations: READS, args: searchArgs },
  { name: "drive_read", provider: "google", family: "drive", description: "Read a Google Drive file by id: text for Docs, Sheets (CSV), Slides, Office and text files; details and a link otherwise.", inputSchema: idSchema("fileId", "File id from drive_search."), annotations: READS, args: idArgs("fileId") },
  { name: "outlook_search", provider: "microsoft", family: "outlook", description: "Search Outlook mail by words (sender, subject, body). Returns message ids, senders, subjects, dates and previews.", inputSchema: searchSchema("Words to search for."), annotations: READS, args: searchArgs },
  { name: "outlook_read", provider: "microsoft", family: "outlook", description: "Read one Outlook message by id: headers and plain-text body.", inputSchema: idSchema("id", "Message id from outlook_search."), annotations: READS, args: idArgs("id") },
  { name: "outlook_create_draft", provider: "microsoft", family: "outlook", description: "Create a plain-text Outlook draft. Nothing is sent until outlook_send_draft.", inputSchema: draftSchema, annotations: CREATES, args: draftArgs },
  { name: "outlook_send_draft", provider: "microsoft", family: "outlook", description: "Send an existing Outlook draft by its id.", inputSchema: idSchema("draftId", "Draft id from outlook_create_draft."), annotations: SENDS, args: idArgs("draftId") },
  ...OUTLOOK_CALENDAR_TOOLS,
  { name: "onedrive_search", provider: "microsoft", family: "onedrive", description: "Search OneDrive files by words in their name or content.", inputSchema: searchSchema("Words to look for."), annotations: READS, args: searchArgs },
  { name: "onedrive_read", provider: "microsoft", family: "onedrive", description: "Read a OneDrive file by id: text for small text and Office files, details and a link otherwise.", inputSchema: idSchema("fileId", "File id from onedrive_search."), annotations: READS, args: idArgs("fileId") },
  ...APPLE_TOOLS,
];

const TOOL_BY_NAME = new Map(ACCOUNT_TOOLS.map((tool) => [tool.name, tool]));

/** The MCP tools/list entries for a bot whose allowed accounts cover these
 * providers. `list_accounts` is always available, including without grants. */
export function accountToolList(providers: readonly AccountProviderId[]) {
  return ACCOUNT_TOOLS
    .filter((tool) => tool.provider === null || providers.includes(tool.provider))
    .map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations }));
}

export function isReadOnlyAccountTool(name: string): boolean {
  return TOOL_BY_NAME.get(name)?.annotations.readOnlyHint === true;
}


function describeIssues(error: z.ZodError): string {
  return error.issues.slice(0, 5).map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`).join("; ");
}

/** Pick the account a call acts as. `account` may be an email or an id. */
export function resolveAccount(provider: AccountProviderId, allowed: readonly AllowedAccount[], requested: string | undefined): AllowedAccount {
  const label = providerLabel(provider);
  const candidates = allowed.filter((account) => account.provider === provider);
  if (!candidates.length) throw new ToolInputError(`This bot has no ${label} account. The person can allow one in the bot's settings under Access.`);
  if (requested?.trim()) {
    const wanted = requested.trim().toLowerCase();
    const match = candidates.find((account) => account.email.toLowerCase() === wanted || account.id === requested.trim());
    if (match) return match;
    throw new ToolInputError(`This bot may not use ${requested.trim()}. Allowed ${label} accounts: ${candidates.map((account) => account.email).join(", ")}.`);
  }
  if (candidates.length === 1) return candidates[0]!;
  throw new ToolInputError(`Pass account: this bot has more than one ${label} account (${candidates.map((account) => account.email).join(", ")}).`);
}

function decodeBase64Url(data: string | undefined): string {
  return data ? Buffer.from(data, "base64url").toString("utf8") : "";
}


function encodeHeader(value: string): string {
  return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

/** An RFC 5322 plain-text message for Gmail's `raw` field. */
export function buildRawMessage(input: { to: string[]; cc: string[]; subject: string; body: string }): string {
  const body = Buffer.from(input.body, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");
  const lines = [
    `To: ${input.to.join(", ")}`,
    ...(input.cc.length ? [`Cc: ${input.cc.join(", ")}`] : []),
    `Subject: ${encodeHeader(input.subject)}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    body,
  ];
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}

const TEXT_MIME = /^(text\/|application\/(json|xml|csv|x-yaml|yaml|javascript|x-sh|sql|rtf))/;
const TEXT_EXTENSION = /\.(txt|md|markdown|csv|tsv|json|xml|ya?ml|log|html?|js|ts|py|sh|sql|ini|conf|toml)$/i;

function fileText(name: string, mimeType: string, bytes: Buffer): string | null {
  const office = officeKind(name, mimeType);
  if (office) return officeText(office, bytes);
  if (TEXT_MIME.test(mimeType) || TEXT_EXTENSION.test(name)) {
    const text = bytes.toString("utf8");
    return /html/.test(mimeType) || /\.html?$/i.test(name) ? htmlToText(text) : text;
  }
  return null;
}

function readable(name: string, mimeType: string): boolean {
  return Boolean(officeKind(name, mimeType)) || TEXT_MIME.test(mimeType) || TEXT_EXTENSION.test(name);
}

// ── Google ────────────────────────────────────────────────────────────────
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const DRIVE = "https://www.googleapis.com/drive/v3";

type GmailPart = { mimeType?: string; filename?: string; body?: { data?: string; size?: number; attachmentId?: string }; parts?: GmailPart[]; headers?: Array<{ name: string; value: string }> };
const gmailPartSchema: z.ZodType<GmailPart> = z.lazy(() => z.object({
  mimeType: z.string().optional(),
  filename: z.string().optional(),
  headers: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
  body: z.object({ data: z.string().optional(), size: z.number().optional(), attachmentId: z.string().optional() }).optional(),
  parts: z.array(gmailPartSchema).optional(),
}));
const gmailMessageSchema = z.object({
  id: z.string(),
  threadId: z.string().optional(),
  snippet: z.string().optional(),
  labelIds: z.array(z.string()).optional(),
  payload: gmailPartSchema.optional(),
});
const gmailListSchema = z.object({ messages: z.array(z.object({ id: z.string() })).optional() });

function header(part: GmailPart | undefined, name: string): string | undefined {
  return part?.headers?.find((item) => item.name.toLowerCase() === name.toLowerCase())?.value;
}

function gmailBody(part: GmailPart | undefined): { text: string; attachments: string[] } {
  const attachments: string[] = [];
  let plain = "";
  let html = "";
  const walk = (node: GmailPart | undefined, depth: number) => {
    if (!node || depth > 20) return;
    if (node.filename && node.body?.attachmentId) attachments.push(node.filename);
    else if (node.mimeType === "text/plain" && !plain) plain = decodeBase64Url(node.body?.data);
    else if (node.mimeType === "text/html" && !html) html = decodeBase64Url(node.body?.data);
    for (const child of node.parts ?? []) walk(child, depth + 1);
  };
  walk(part, 0);
  return { text: plain || htmlToText(html), attachments };
}

async function gmailSearch(ctx: ToolContext, account: AllowedAccount, args: z.infer<typeof searchArgs>) {
  const list = parse(gmailListSchema, await call(ctx, account, `${GMAIL}/messages?${new URLSearchParams({ q: args.q, maxResults: String(args.max ?? 10) })}`, { expect: "json" }), "Gmail");
  const ids = (list.messages ?? []).map((message) => message.id);
  const messages = await Promise.all(ids.map(async (id) => {
    const query = new URLSearchParams({ format: "metadata" });
    for (const name of ["From", "To", "Subject", "Date"]) query.append("metadataHeaders", name);
    const message = parse(gmailMessageSchema, await call(ctx, account, `${GMAIL}/messages/${encodeURIComponent(id)}?${query}`, { expect: "json" }), "Gmail");
    return {
      id: message.id,
      threadId: message.threadId,
      from: header(message.payload, "From"),
      to: header(message.payload, "To"),
      subject: header(message.payload, "Subject"),
      date: header(message.payload, "Date"),
      snippet: message.snippet,
      unread: message.labelIds?.includes("UNREAD") ?? false,
    };
  }));
  return json({ account: account.email, messages });
}

async function gmailRead(ctx: ToolContext, account: AllowedAccount, args: { id: string }) {
  const message = parse(gmailMessageSchema, await call(ctx, account, `${GMAIL}/messages/${encodeURIComponent(args.id)}?format=full`, { expect: "json" }), "Gmail");
  const body = gmailBody(message.payload);
  return json({
    account: account.email,
    id: message.id,
    threadId: message.threadId,
    from: header(message.payload, "From"),
    to: header(message.payload, "To"),
    cc: header(message.payload, "Cc"),
    subject: header(message.payload, "Subject"),
    date: header(message.payload, "Date"),
    attachments: body.attachments,
    body: bounded(body.text, MAX_BODY_CHARS),
  });
}

async function gmailCreateDraft(ctx: ToolContext, account: AllowedAccount, args: z.infer<typeof draftArgs>) {
  const to = addresses(args.to, "to");
  if (!to.length) throw new ToolInputError("to: at least one address is required");
  const raw = buildRawMessage({ to, cc: addresses(args.cc, "cc"), subject: args.subject, body: args.body });
  const draft = parse(
    z.object({ id: z.string(), message: z.object({ id: z.string() }).optional() }),
    await call(ctx, account, `${GMAIL}/drafts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: { raw } }), expect: "json" }),
    "Gmail draft",
  );
  return json({ account: account.email, draftId: draft.id, messageId: draft.message?.id, note: "Draft saved. Nothing was sent." });
}

/** RFC 2047 encoded words, as the draft tools write them, back to text. */
function decodeWords(value: string): string {
  return value.replace(/=\?UTF-8\?([BQ])\?([^?]*)\?=/gi, (_, kind: string, data: string) => kind.toUpperCase() === "B"
    ? Buffer.from(data, "base64").toString("utf8")
    : Buffer.from(data.replace(/_/g, " ").replace(/=([0-9A-F]{2})/gi, (__, hex: string) => String.fromCharCode(parseInt(hex, 16))), "latin1").toString("utf8"));
}

const PLAIN_ONLY = "Atomic sends only a plain-text draft with no attachments, so the person approves exactly what goes out. Create it with the draft tool. Nothing was sent.";

/** The Gmail draft as the send gate shows it. Anything it cannot show in full is refused. */
async function gmailDraftForSend(ctx: ToolContext, account: AllowedAccount, draftId: string): Promise<OutboundSend> {
  const draft = parse(z.object({ message: gmailMessageSchema }), await call(ctx, account, `${GMAIL}/drafts/${encodeURIComponent(draftId)}?format=full`, { expect: "json" }), "Gmail draft");
  const payload = draft.message.payload;
  if (!payload || payload.mimeType !== "text/plain" || payload.parts?.length || payload.body?.attachmentId) throw new SendRefused(PLAIN_ONLY);
  const list = (name: string) => addresses(decodeWords(header(payload, name) ?? ""), name.toLowerCase());
  return { channel: "Gmail", account: account.email, to: list("To"), cc: list("Cc"), bcc: list("Bcc"), subject: decodeWords(header(payload, "Subject") ?? ""), body: decodeBase64Url(payload.body?.data) };
}

async function gmailSendDraft(ctx: ToolContext, account: AllowedAccount, args: { draftId: string }) {
  await gateSend(ctx.approveSend, await gmailDraftForSend(ctx, account, args.draftId), () => gmailDraftForSend(ctx, account, args.draftId));
  const sent = parse(
    z.object({ id: z.string(), threadId: z.string().optional() }),
    await call(ctx, account, `${GMAIL}/drafts/send`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: args.draftId }), expect: "json" }),
    "Gmail send",
  );
  return json({ account: account.email, sent: true, messageId: sent.id, threadId: sent.threadId });
}

const driveFileSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  mimeType: z.string().optional(),
  size: z.string().optional(),
  modifiedTime: z.string().optional(),
  webViewLink: z.string().optional(),
  owners: z.array(z.object({ emailAddress: z.string().optional() })).optional(),
});
const DRIVE_FIELDS = "id,name,mimeType,size,modifiedTime,webViewLink,owners(emailAddress)";

function driveQueryLiteral(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

async function driveSearch(ctx: ToolContext, account: AllowedAccount, args: z.infer<typeof searchArgs>) {
  const query = new URLSearchParams({
    q: `fullText contains '${driveQueryLiteral(args.q)}' and trashed = false`,
    pageSize: String(args.max ?? 10),
    fields: `files(${DRIVE_FIELDS})`,
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
  });
  const list = parse(z.object({ files: z.array(driveFileSchema).optional() }), await call(ctx, account, `${DRIVE}/files?${query}`, { expect: "json" }), "Drive");
  return json({ account: account.email, files: (list.files ?? []).map((file) => ({ ...file, owners: file.owners?.map((owner) => owner.emailAddress) })) });
}

const GOOGLE_EXPORTS: Record<string, string> = {
  "application/vnd.google-apps.document": "text/plain",
  "application/vnd.google-apps.spreadsheet": "text/csv",
  "application/vnd.google-apps.presentation": "text/plain",
};

async function driveRead(ctx: ToolContext, account: AllowedAccount, args: { fileId: string }) {
  const id = encodeURIComponent(args.fileId);
  const file = parse(driveFileSchema, await call(ctx, account, `${DRIVE}/files/${id}?${new URLSearchParams({ fields: DRIVE_FIELDS, supportsAllDrives: "true" })}`, { expect: "json" }), "Drive");
  const details = { account: account.email, id: file.id, name: file.name, mimeType: file.mimeType, size: file.size, modified: file.modifiedTime, link: file.webViewLink };
  const mimeType = file.mimeType ?? "";
  const exportType = GOOGLE_EXPORTS[mimeType];
  let bytes: Buffer | null = null;
  if (exportType) {
    bytes = await call(ctx, account, `${DRIVE}/files/${id}/export?${new URLSearchParams({ mimeType: exportType })}`, { expect: "bytes" });
  } else if (readable(file.name ?? "", mimeType) && Number(file.size ?? "0") <= MAX_DOWNLOAD_BYTES) {
    bytes = await call(ctx, account, `${DRIVE}/files/${id}?${new URLSearchParams({ alt: "media", supportsAllDrives: "true" })}`, { expect: "bytes" });
  }
  const text = bytes ? (exportType ? bytes.toString("utf8") : fileText(file.name ?? "", mimeType, bytes)) : null;
  return json(text === null
    ? { ...details, note: "This file's text cannot be read here; share the link instead." }
    : { ...details, text: bounded(text, MAX_FILE_TEXT_CHARS) });
}

// ── Microsoft Graph ───────────────────────────────────────────────────────
const graphMessageSchema = z.object({
  id: z.string(),
  conversationId: z.string().optional(),
  subject: z.string().nullable().optional(),
  from: graphRecipient.nullable().optional(),
  toRecipients: z.array(graphRecipient).optional(),
  ccRecipients: z.array(graphRecipient).optional(),
  receivedDateTime: z.string().optional(),
  bodyPreview: z.string().optional(),
  isRead: z.boolean().optional(),
  hasAttachments: z.boolean().optional(),
  body: z.object({ contentType: z.string().optional(), content: z.string().optional() }).optional(),
});


async function outlookSearch(ctx: ToolContext, account: AllowedAccount, args: z.infer<typeof searchArgs>) {
  const query = new URLSearchParams({
    $search: `"${args.q.replace(/["\\]/g, " ")}"`,
    $top: String(args.max ?? 10),
    $select: "id,conversationId,subject,from,toRecipients,receivedDateTime,bodyPreview,isRead",
  });
  const list = parse(z.object({ value: z.array(graphMessageSchema) }), await call(ctx, account, `${GRAPH}/me/messages?${query}`, { expect: "json" }), "Outlook");
  return json({
    account: account.email,
    messages: list.value.map((message) => ({
      id: message.id,
      conversationId: message.conversationId,
      from: recipient(message.from),
      to: message.toRecipients?.map(recipient).filter(Boolean),
      subject: message.subject,
      date: message.receivedDateTime,
      preview: message.bodyPreview,
      unread: message.isRead === false,
    })),
  });
}

async function outlookRead(ctx: ToolContext, account: AllowedAccount, args: { id: string }) {
  const query = new URLSearchParams({ $select: "id,conversationId,subject,from,toRecipients,ccRecipients,receivedDateTime,body,hasAttachments" });
  const message = parse(graphMessageSchema, await call(ctx, account, `${GRAPH}/me/messages/${encodeURIComponent(args.id)}?${query}`, {
    headers: { prefer: 'outlook.body-content-type="text"' }, expect: "json",
  }), "Outlook");
  const content = message.body?.content ?? "";
  return json({
    account: account.email,
    id: message.id,
    conversationId: message.conversationId,
    from: recipient(message.from),
    to: message.toRecipients?.map(recipient).filter(Boolean),
    cc: message.ccRecipients?.map(recipient).filter(Boolean),
    subject: message.subject,
    date: message.receivedDateTime,
    hasAttachments: message.hasAttachments,
    body: bounded(message.body?.contentType === "html" ? htmlToText(content) : content, MAX_BODY_CHARS),
  });
}

async function outlookCreateDraft(ctx: ToolContext, account: AllowedAccount, args: z.infer<typeof draftArgs>) {
  const to = addresses(args.to, "to");
  if (!to.length) throw new ToolInputError("to: at least one address is required");
  const cc = addresses(args.cc, "cc");
  const created = parse(graphMessageSchema, await call(ctx, account, `${GRAPH}/me/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      subject: args.subject,
      body: { contentType: "Text", content: args.body },
      toRecipients: to.map((address) => ({ emailAddress: { address } })),
      ...(cc.length ? { ccRecipients: cc.map((address) => ({ emailAddress: { address } })) } : {}),
    }),
    expect: "json",
  }), "Outlook draft");
  return json({ account: account.email, draftId: created.id, note: "Draft saved. Nothing was sent." });
}

const graphAddresses = z.array(z.object({ emailAddress: z.object({ address: z.string() }) })).optional();
const outlookDraftSchema = z.object({
  subject: z.string().nullable().optional(), hasAttachments: z.boolean().optional(),
  body: z.object({ contentType: z.string(), content: z.string() }),
  toRecipients: graphAddresses, ccRecipients: graphAddresses, bccRecipients: graphAddresses,
});

/** The Outlook draft as the send gate shows it. Anything it cannot show in full is refused. */
async function outlookDraftForSend(ctx: ToolContext, account: AllowedAccount, draftId: string): Promise<OutboundSend> {
  const select = "subject,body,hasAttachments,toRecipients,ccRecipients,bccRecipients";
  const draft = parse(outlookDraftSchema, await call(ctx, account, `${GRAPH}/me/messages/${encodeURIComponent(draftId)}?$select=${select}`, { expect: "json" }), "Outlook draft");
  if (draft.hasAttachments || draft.body.contentType.toLowerCase() !== "text") throw new SendRefused(PLAIN_ONLY);
  const list = (items: z.infer<typeof graphAddresses>) => (items ?? []).map((item) => item.emailAddress.address);
  return { channel: "Outlook", account: account.email, to: list(draft.toRecipients), cc: list(draft.ccRecipients), bcc: list(draft.bccRecipients), subject: draft.subject ?? "", body: draft.body.content };
}

async function outlookSendDraft(ctx: ToolContext, account: AllowedAccount, args: { draftId: string }) {
  await gateSend(ctx.approveSend, await outlookDraftForSend(ctx, account, args.draftId), () => outlookDraftForSend(ctx, account, args.draftId));
  await call(ctx, account, `${GRAPH}/me/messages/${encodeURIComponent(args.draftId)}/send`, { method: "POST", expect: "none" });
  return json({ account: account.email, sent: true, draftId: args.draftId });
}

const driveItemSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  size: z.number().optional(),
  webUrl: z.string().optional(),
  lastModifiedDateTime: z.string().optional(),
  file: z.object({ mimeType: z.string().optional() }).optional(),
  folder: z.object({ childCount: z.number().optional() }).optional(),
});

function driveItem(item: z.infer<typeof driveItemSchema>) {
  return { id: item.id, name: item.name, kind: item.folder ? "folder" : "file", mimeType: item.file?.mimeType, size: item.size, modified: item.lastModifiedDateTime, link: item.webUrl };
}

async function onedriveSearch(ctx: ToolContext, account: AllowedAccount, args: z.infer<typeof searchArgs>) {
  const q = args.q.replace(/'/g, "''");
  const query = new URLSearchParams({ $top: String(args.max ?? 10), $select: "id,name,size,webUrl,lastModifiedDateTime,file,folder" });
  const list = parse(z.object({ value: z.array(driveItemSchema) }), await call(ctx, account, `${GRAPH}/me/drive/root/search(q='${encodeURIComponent(q)}')?${query}`, { expect: "json" }), "OneDrive");
  return json({ account: account.email, files: list.value.map(driveItem) });
}

async function onedriveRead(ctx: ToolContext, account: AllowedAccount, args: { fileId: string }) {
  const id = encodeURIComponent(args.fileId);
  const item = parse(driveItemSchema, await call(ctx, account, `${GRAPH}/me/drive/items/${id}?${new URLSearchParams({ $select: "id,name,size,webUrl,lastModifiedDateTime,file,folder" })}`, { expect: "json" }), "OneDrive");
  const details = { account: account.email, ...driveItem(item) };
  const name = item.name ?? "";
  const mimeType = item.file?.mimeType ?? "";
  if (!item.file || !readable(name, mimeType) || (item.size ?? 0) > MAX_DOWNLOAD_BYTES) {
    return json({ ...details, note: item.folder ? "This is a folder." : "This file's text cannot be read here; share the link instead." });
  }
  const bytes = await call(ctx, account, `${GRAPH}/me/drive/items/${id}/content`, { expect: "bytes" });
  const text = bytes ? fileText(name, mimeType, bytes) : null;
  return json(text === null
    ? { ...details, note: "This file's text cannot be read here; share the link instead." }
    : { ...details, text: bounded(text, MAX_FILE_TEXT_CHARS) });
}

const RUNNERS: Record<string, Runner> = {
  gmail_search: gmailSearch as Runner,
  gmail_read: gmailRead as Runner,
  gmail_create_draft: gmailCreateDraft as Runner,
  gmail_send_draft: gmailSendDraft as Runner,
  ...CALENDAR_RUNNERS,
  drive_search: driveSearch as Runner,
  drive_read: driveRead as Runner,
  outlook_search: outlookSearch as Runner,
  outlook_read: outlookRead as Runner,
  outlook_create_draft: outlookCreateDraft as Runner,
  outlook_send_draft: outlookSendDraft as Runner,
  onedrive_search: onedriveSearch as Runner,
  onedrive_read: onedriveRead as Runner,
  ...APPLE_RUNNERS,
};

const FAMILY_LABEL: Record<AccountToolFamily, string> = {
  gmail: "Gmail (reading email)",
  gmailSend: "Gmail drafts and sending",
  calendar: "Google Calendar",
  drive: "Google Drive",
  outlook: "Outlook mail",
  outlookCalendar: "Outlook calendar",
  onedrive: "OneDrive",
  ...APPLE_FAMILY_LABEL,
};

/** What to ask the person to do for one account, in the words of the screen
 * they will use, or undefined when nothing is wrong. list_accounts carries it
 * so a bot that finds an account unusable says the fix instead of only the
 * fault. */
export function accountFix(account: AllowedAccount, missing: readonly AccountToolFamily[]): string | undefined {
  if ("status" in account && account.status === "reauth") {
    return "Ask the person to open Settings → Accounts and choose Sign in again next to " + account.email + ". Until they do, none of this account's tools work.";
  }
  if (!missing.length) return undefined;
  const names = missing.map((family) => FAMILY_LABEL[family]).join(", ");
  if (account.provider === "apple" || OAUTH_PROVIDERS[account.provider].incremental) {
    return "Ask the person to open Settings → Accounts and choose Turn on" + (missing.length > 1 ? " (or Turn on all)" : "") + " next to " + names + " for " + account.email + ".";
  }
  return "Ask the person to open Settings → Accounts, choose Sign in again next to " + account.email + " and allow " + names + ".";
}

/** Validate, pick the account, and run one tool. Never throws: every
 * failure comes back as an error result the model can read. */
export async function runAccountTool(ctx: ToolContext, name: string, rawArgs: unknown): Promise<ToolOutcome> {
  const tool = TOOL_BY_NAME.get(name);
  if (!tool) return { text: `Unknown tool: ${name.slice(0, 80)}`, isError: true };
  const parsed = tool.args.safeParse(rawArgs ?? {});
  if (!parsed.success) return { text: `Invalid arguments: ${describeIssues(parsed.error)}`, isError: true };
  try {
    if (tool.provider === null) {
      return {
        text: json({
          accounts: ctx.allowed.map((account) => ({
            id: account.id,
            email: account.email,
            provider: providerLabel(account.provider),
            status: "status" in account && account.status === "reauth" ? "needs sign-in again" : "signed in",
            missing: accountMissing(account), ...(account.provider === "apple" ? { sensitivity: "personal" } : {}),
            ...(accountFix(account, accountMissing(account)) ? { fix: accountFix(account, accountMissing(account)) } : {}),
          })),
          ...(!ctx.allowed.length ? {
            guidance: "This bot cannot use any Google or Microsoft account right now. If none is connected, ask the person to connect one in Settings → Accounts; a connected account works in every bot by default. If one is connected but this bot still sees none, the bot's own Settings → Access list is restricting it. Do not use an LLM account’s connectors instead.",
          } : {}),
        }),
        isError: false,
      };
    }
    const args = parsed.data as { account?: string };
    const account = resolveAccount(tool.provider, ctx.allowed, args.account);
    if (tool.family && accountMissing(account).includes(tool.family)) {
      const label = FAMILY_LABEL[tool.family];
      throw new ToolInputError(account.provider === "apple" || OAUTH_PROVIDERS[account.provider].incremental
        ? `${label} is not turned on for ${account.email} yet. Ask the person to open Settings → Accounts and choose "Turn on" next to ${label} for this account.`
        : `${account.email} did not allow ${label} when it was connected. Ask the person to connect it again in Settings → Accounts and allow ${label}.`);
    }
    return { text: bounded(await RUNNERS[tool.name]!(ctx, account, args as never)), isError: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { text: message.slice(0, 1_000), isError: true };
  }
}
