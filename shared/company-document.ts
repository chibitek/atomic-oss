// "Did you mean to share this in your Private Bot?" (Erick, 2026-10-02).
//
// When a person attaches or pastes something into their Private Bot that
// looks like a company document, Chibi politely asks before it is kept
// private: keep it here, move it to Chibi or a work bot, or cancel. Private
// chats stay out of work memory, so a company document dropped here by
// mistake would be hidden from the work bots that need it.
//
// Only cheap, local signals are used: where the file came from (its path on
// this computer, or a Mochii, Nexus or PAW origin), the organization's name
// and email domains, a few "this is internal" keywords, and, in HIPAA mode,
// patient-data markers. Nothing is ever sent anywhere to classify it. The
// check only asks; it never blocks, and a "keep it private" answer is final
// for that message.

/** Why something looks like a company document, most telling first. */
export type CompanyDocumentReason =
  | "company_drive"
  | "shared_folder"
  | "company_workspace"
  | "company_origin"
  | "company_domain"
  | "company_name"
  | "confidential"
  | "client_file"
  | "patient_data";

export interface CompanyDocumentInput {
  /** The file name the person sees (or "pasted text"). */
  name?: string;
  /** Where the file is on this computer, when known. Read here only. */
  path?: string;
  /** Where it came from when it is not a plain local file: a URL such as
   * mochii://, a Nexus file id, a PAW path. */
  origin?: string;
  /** The first part of its text, when it is text (pasted or a text file). */
  text?: string;
}

export interface CompanyContext {
  /** The organization's names (managed desktop, managed policy). */
  orgNames: readonly string[];
  /** The organization's email domains (MDM GoogleDomain, the company account). */
  orgDomains: readonly string[];
  /** HIPAA mode: patient-data markers count as company data too. */
  hipaa: boolean;
  /** The person's PAW (Personal AI Workspace) folder, which holds work knowledge. */
  workspaceDirs?: readonly string[];
  /** Folders that are the person's own even inside a work folder (PAW's
   * me/personal, which only the Private Bot reads). */
  privateDirs?: readonly string[];
}

export interface CompanyDocumentVerdict {
  company: boolean;
  reasons: CompanyDocumentReason[];
}

/** How much of a text is read: the letterhead and the first pages. */
export const COMPANY_TEXT_SCAN_CHARS = 20_000;

// Cloud and shared folders that hold company files on macOS and Windows.
const COMPANY_DRIVE_PATTERNS: readonly RegExp[] = [
  /[\\/]Shared drives[\\/]/i,
  /[\\/]Shared with me[\\/]/i,
  /[\\/]OneDrive - [^\\/]+[\\/]/i,
  /[\\/]CloudStorage[\\/]OneDrive-(?!Personal)[^\\/]+[\\/]/i,
  /[\\/]SharePoint[^\\/]*[\\/]/i,
  /[\\/]Dropbox \([^)]+\)[\\/]/i,
  /[\\/]Box(?: Sync)?[\\/]/i,
  /[\\/]Egnyte[\\/]/i,
];
const SHARED_FOLDER_PATTERNS: readonly RegExp[] = [
  /^\\\\[^\\]+\\/,
  /^\/Volumes\/(?!Macintosh HD)[^/]+\//,
  /^smb:\/\//i,
  /^afp:\/\//i,
];
const CLIENT_PATH = /[\\/](?:clients?|customers?)[\\/]/i;
const COMPANY_ORIGIN = /^(?:mochii|nexus):|\b(?:mochii|nexus)\.example\.invalid|\bnexus[:/]file\b/i;
const CONFIDENTIAL = /\b(?:company confidential|confidential(?:ity)? notice|strictly confidential|internal use only|for internal use|internal only|proprietary (?:and|&) confidential|proprietary information|do not (?:distribute|forward|share)|not for (?:external )?distribution|trade secret|attorney[- ]client privileged)\b/i;
const CLIENT_DOC = /\b(?:statement of work|master services agreement|purchase order|invoice (?:no|number|#)|client (?:name|id|number)|customer (?:name|id|number)|account manager|non-disclosure agreement)\b/i;
const PATIENT = /#patient-?data\b|\[(?:PHI|patient data)\]|\bpatient[-_ ]data:|\bPHI:|\b(?:MRN|medical record (?:no|number|#))\b|\bdate of birth\b|\bDOB:|\bdiagnos(?:is|es)\b.*\bpatient\b|\bpatient\b.*\bdiagnos(?:is|es)\b/i;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function cleanDomains(domains: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of domains) {
    const domain = raw.trim().toLowerCase().replace(/^@/, "");
    // Free mail domains never mean "company".
    if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) && !FREE_MAIL.has(domain)) out.add(domain);
  }
  return [...out];
}

function cleanNames(names: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of names) {
    const name = raw.trim();
    // Very short or generic names would match ordinary words.
    if (name.length >= 3 && !/^(?:company|my company|organization|personal|home|test)$/i.test(name)) out.add(name);
  }
  return [...out];
}

const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "icloud.com", "me.com", "mac.com",
  "yahoo.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "gmx.de", "mail.com", "zoho.com", "yandex.com", "qq.com", "163.com",
]);

function under(path: string, dir: string): boolean {
  const a = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const b = dir.replace(/\\/g, "/").replace(/\/+$/, "");
  return b !== "" && (a === b || a.startsWith(`${b}/`));
}

/** Whether one attachment or paste looks like a company document, and why. */
export function companyDocumentVerdict(input: CompanyDocumentInput, context: CompanyContext): CompanyDocumentVerdict {
  const reasons = new Set<CompanyDocumentReason>();
  const path = input.path ?? "";
  const name = input.name ?? "";
  const text = (input.text ?? "").slice(0, COMPANY_TEXT_SCAN_CHARS);
  const domains = cleanDomains(context.orgDomains);
  const names = cleanNames(context.orgNames);

  if (path) {
    if (COMPANY_DRIVE_PATTERNS.some((pattern) => pattern.test(path))) reasons.add("company_drive");
    if (SHARED_FOLDER_PATTERNS.some((pattern) => pattern.test(path))) reasons.add("shared_folder");
    const ownFolder = (context.privateDirs ?? []).some((dir) => under(path, dir));
    if (!ownFolder && (context.workspaceDirs ?? []).some((dir) => under(path, dir))) reasons.add("company_workspace");
    if (CLIENT_PATH.test(path)) reasons.add("client_file");
    // A Google Drive folder named after a company account: GoogleDrive-user@example.invalid.
    for (const domain of domains) {
      if (new RegExp(`[\\\\/]GoogleDrive-[^\\\\/]*@${escapeRegExp(domain)}[\\\\/]`, "i").test(path)) reasons.add("company_drive");
    }
  }
  if (input.origin && COMPANY_ORIGIN.test(input.origin)) reasons.add("company_origin");

  const haystack = `${name}\n${text}`;
  for (const domain of domains) {
    if (new RegExp(`(?:@|//|www\\.|\\b)${escapeRegExp(domain)}\\b`, "i").test(haystack)) {
      reasons.add("company_domain");
      break;
    }
  }
  for (const orgName of names) {
    if (new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(orgName)}(?:$|[^\\p{L}\\p{N}])`, "iu").test(haystack)) {
      reasons.add("company_name");
      break;
    }
  }
  if (CONFIDENTIAL.test(haystack)) reasons.add("confidential");
  if (CLIENT_DOC.test(haystack)) reasons.add("client_file");
  if (context.hipaa && (PATIENT.test(haystack) || PATIENT.test(path))) reasons.add("patient_data");

  const ordered = ORDER.filter((reason) => reasons.has(reason));
  return { company: ordered.length > 0, reasons: ordered };
}

const ORDER: readonly CompanyDocumentReason[] = [
  "patient_data", "company_drive", "shared_folder", "company_workspace", "company_origin",
  "confidential", "client_file", "company_domain", "company_name",
];

/** One verdict for a whole message: any attachment, or the pasted text. */
export function companyMessageVerdict(items: readonly CompanyDocumentInput[], context: CompanyContext): CompanyDocumentVerdict & { items: string[] } {
  const reasons = new Set<CompanyDocumentReason>();
  const flagged: string[] = [];
  for (const item of items) {
    const verdict = companyDocumentVerdict(item, context);
    if (!verdict.company) continue;
    flagged.push(item.name ?? "");
    for (const reason of verdict.reasons) reasons.add(reason);
  }
  const ordered = ORDER.filter((reason) => reasons.has(reason));
  return { company: ordered.length > 0, reasons: ordered, items: flagged };
}

/** Text pasted into the composer counts as a document past this length:
 * a sentence that names the company is conversation, not a document. */
export const PASTED_DOCUMENT_MIN_CHARS = 400;

/** The answer a person gives to Chibi's question. */
export type CompanyDocumentChoice = "keep_private" | "move_to_work" | "cancel";

/** The refusal code the server answers with when a Private Bot message needs
 * the person's answer first (HTTP 409). */
export const COMPANY_DOCUMENT_CHECK = "company_document_check" as const;
