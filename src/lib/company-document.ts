// The composer's half of "Did you mean to share this in your Private Bot?"
// (shared/company-document.ts, server/company-document-check.ts). Before a
// message goes to the Private Bot, what it carries is checked on this
// computer; when it looks like a company document, Chibi asks first.

import { api } from "@/state/store";
import type { Attachment } from "@/lib/composer-attachments";
import { PASTED_DOCUMENT_MIN_CHARS, COMPANY_TEXT_SCAN_CHARS, type CompanyDocumentReason } from "../../shared/company-document";

export interface CompanyCheckItem {
  name?: string;
  path?: string;
  sourcePath?: string;
  origin?: string;
  text?: string;
}

export interface CompanyCheckVerdict {
  company: boolean;
  reasons: CompanyDocumentReason[];
  items: string[];
}

const LINK = /\bhttps?:\/\/(?:mochii|nexus)\.example\.invalid\/\S+|\b(?:mochii|nexus):\/\/\S+/gi;

/** What a message carries that the check should look at: every attached
 * file and picture, pasted blocks, a long typed text, and Mochii or Nexus
 * links. Nothing when it is a short message with no attachments. */
export function companyCheckItems(text: string, attachments: readonly Attachment[]): CompanyCheckItem[] {
  const items: CompanyCheckItem[] = [];
  for (const attachment of attachments) {
    if (attachment.kind === "paste") {
      items.push({ name: attachment.pointed ?? "pasted text", text: attachment.text.slice(0, COMPANY_TEXT_SCAN_CHARS) });
    } else {
      items.push({
        name: attachment.name,
        ...(attachment.path ? { path: attachment.path } : {}),
        ...(attachment.sourcePath ? { sourcePath: attachment.sourcePath } : {}),
      });
    }
  }
  const typed = text.trim();
  if (typed.length >= PASTED_DOCUMENT_MIN_CHARS) items.push({ name: "message", text: typed.slice(0, COMPANY_TEXT_SCAN_CHARS) });
  for (const link of typed.match(LINK) ?? []) items.push({ name: link.slice(0, 300), origin: link.slice(0, 2048) });
  return items.slice(0, 20);
}

/** Ask this computer's Atomic server. Any failure means "go ahead": the
 * check only ever asks, it never stops a message. */
export async function checkCompanyDocument(items: CompanyCheckItem[]): Promise<CompanyCheckVerdict | null> {
  if (items.length === 0) return null;
  try {
    return await api<CompanyCheckVerdict>("/api/personal-bot/company-check", { method: "POST", body: JSON.stringify({ items }) });
  } catch {
    return null;
  }
}
