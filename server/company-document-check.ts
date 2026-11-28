// The server half of "Did you mean to share this in your Private Bot?"
// (shared/company-document.ts). The composer sends what it is about to send
// to the Private Bot (attachment names, where each file came from on this
// computer, and pasted text); this reads the start of each attached file
// from Atomic's own attachment folder and answers whether Chibi should ask.
// Everything stays on this computer: nothing is uploaded to classify it.

import { closeSync, openSync, readSync } from "node:fs";
import { extname, resolve, sep } from "node:path";

import {
  COMPANY_TEXT_SCAN_CHARS, companyMessageVerdict,
  type CompanyContext, type CompanyDocumentInput, type CompanyDocumentReason,
} from "../shared/company-document.ts";

export interface CompanyCheckItem {
  name?: string;
  /** Where Atomic stored the attachment (its attachment folder). */
  path?: string;
  /** Where the file was on this computer before it was attached. */
  sourcePath?: string;
  /** Where it came from when it is not a file (a Mochii or Nexus link). */
  origin?: string;
  /** Pasted text. */
  text?: string;
}

export interface CompanyCheckResult {
  company: boolean;
  reasons: CompanyDocumentReason[];
  items: string[];
}

const MAX_ITEMS = 20;
const READ_BYTES = 256 * 1024;
const TEXT_EXTENSIONS = new Set([".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".html", ".htm", ".xml", ".rtf", ".yaml", ".yml", ".log", ".eml"]);

const str = (value: unknown, max: number): string | undefined =>
  typeof value === "string" && value.length > 0 ? value.slice(0, max) : undefined;

/** The request body, checked: at most twenty items of bounded strings. */
export function parseCompanyCheck(body: unknown): CompanyCheckItem[] | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const items = (body as { items?: unknown }).items;
  if (!Array.isArray(items)) return null;
  return items.slice(0, MAX_ITEMS).flatMap((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
    const item = raw as Record<string, unknown>;
    const parsed: CompanyCheckItem = {};
    const name = str(item.name, 300);
    const path = str(item.path, 4096);
    const sourcePath = str(item.sourcePath, 4096);
    const origin = str(item.origin, 2048);
    const text = str(item.text, COMPANY_TEXT_SCAN_CHARS);
    if (name) parsed.name = name;
    if (path) parsed.path = path;
    if (sourcePath) parsed.sourcePath = sourcePath;
    if (origin) parsed.origin = origin;
    if (text) parsed.text = text;
    return Object.keys(parsed).length ? [parsed] : [];
  });
}

/** The start of a stored attachment as text, only from Atomic's attachment
 * folder (a request can never make the server read anywhere else). */
export function readAttachmentStart(attachmentsDir: string, path: string): string {
  const root = resolve(attachmentsDir);
  const file = resolve(path);
  if (!file.startsWith(`${root}${sep}`)) return "";
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const buffer = Buffer.alloc(READ_BYTES);
    const read = readSync(fd, buffer, 0, READ_BYTES, 0);
    const bytes = buffer.subarray(0, read);
    // Text files as text; anything else as Latin-1, where plain words in a
    // document's header or metadata still read as words.
    return (TEXT_EXTENSIONS.has(extname(file).toLowerCase()) ? bytes.toString("utf8") : bytes.toString("latin1")).slice(0, COMPANY_TEXT_SCAN_CHARS);
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function companyCheck(items: readonly CompanyCheckItem[], context: CompanyContext, attachmentsDir: string): CompanyCheckResult {
  const inputs: CompanyDocumentInput[] = items.map((item) => ({
    ...(item.name ? { name: item.name } : {}),
    // The path that says where it came from is the one before Atomic copied it.
    ...(item.sourcePath ? { path: item.sourcePath } : {}),
    ...(item.origin ? { origin: item.origin } : {}),
    text: [item.text ?? "", item.path ? readAttachmentStart(attachmentsDir, item.path) : ""].filter(Boolean).join("\n"),
  }));
  const verdict = companyMessageVerdict(inputs, context);
  return { company: verdict.company, reasons: verdict.reasons, items: verdict.items.filter(Boolean) };
}

/** The organization's names and email domains, from what this computer
 * already knows: the company connection, the managed policy, the MDM
 * GoogleDomain key, and a Chibitek setup. */
export function companyContext(input: {
  orgNames: Array<string | null | undefined>;
  emails: Array<string | null | undefined>;
  domains: Array<string | null | undefined>;
  hipaa: boolean;
  workspaceDirs?: string[];
  privateDirs?: string[];
}): CompanyContext {
  const names = input.orgNames.filter((name): name is string => typeof name === "string" && name.trim().length > 0);
  const domains = [
    ...input.domains.filter((domain): domain is string => typeof domain === "string" && domain.trim().length > 0),
    ...input.emails.flatMap((email) => (typeof email === "string" && email.includes("@") ? [email.split("@").pop()!] : [])),
  ];
  return { orgNames: [...new Set(names)], orgDomains: [...new Set(domains.map((domain) => domain.trim().toLowerCase()))], hipaa: input.hipaa, workspaceDirs: input.workspaceDirs ?? [], privateDirs: input.privateDirs ?? [] };
}
