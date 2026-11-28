// What leaves the machine for a Jev answer check, and when nothing does
// (docs/chibitek/engine-tiers.md, "Answer checks with Jev").
//
// Text is scrubbed before it is sent: secrets (the same scrub the rest of
// Atomic uses), email addresses and phone numbers are masked, and each
// piece is cut to a length cap. Attachments are never sent: only the text
// of the request and the reply.
import { redactSecretsInText } from "../../shared/redact.ts";

/** Characters kept from each of the request and the reply. */
export const JEV_TEXT_CAP = 4_000;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** Phone numbers: an optional +country code, then 7 to 15 digits in groups
 * split by spaces, dots, dashes or brackets. Dates (2026-09-26) and times
 * are left alone: a phone needs at least 7 digits in total and must not be
 * a bare ISO date. */
const PHONE = /(?<![\w.])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{1,4}\)[\s.-]?)?\d{2,4}(?:[\s.-]\d{2,4}){1,4}(?![\w])/g;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function maskPhones(text: string): string {
  return text.replace(PHONE, (match) => {
    const digits = match.replace(/\D/g, "").length;
    if (digits < 7 || digits > 15 || ISO_DATE.test(match.trim())) return match;
    return "[phone]";
  });
}

/** One piece of text, ready to send: secrets, emails and phone numbers
 * masked, attachment markers dropped, then cut to `cap` characters. */
export function redactForJev(text: string, cap: number = JEV_TEXT_CAP): string {
  let out = String(text ?? "");
  out = redactSecretsInText(out);
  out = out.replace(EMAIL, "[email]");
  out = maskPhones(out);
  out = out.replace(/\s+\n/g, "\n").trim();
  if (out.length > cap) out = `${out.slice(0, Math.max(0, cap - 1))}…`;
  return out;
}

export type JevRefusal = "off" | "no_key" | "hosted" | "hipaa" | "attachments_only" | "empty";

export interface JevPolicyContext {
  /** Settings, "Check answers with Jev after a model switch". Off by default. */
  enabled: boolean;
  /** A TypeSafe (or gateway) key is set. */
  keySet: boolean;
  /** A hosted or shared workspace (models chosen centrally, or a server whose
   * loopback callers are not the owner). Nothing is ever sent from one. */
  hostedWorkspace: boolean;
  /** The workspace is in HIPAA mode (ATOMIC_HIPAA_MODE=1). */
  hipaaWorkspace: boolean;
  /** The bot is marked HIPAA (`hipaa: true` on its record). */
  hipaaBot: boolean;
}

/** Why nothing may be sent for this turn, or null when it may. Checked
 * before anything is read or scrubbed. */
export function jevRefusal(ctx: JevPolicyContext): Exclude<JevRefusal, "attachments_only" | "empty"> | null {
  if (!ctx.enabled) return "off";
  if (ctx.hostedWorkspace) return "hosted";
  if (ctx.hipaaWorkspace || ctx.hipaaBot) return "hipaa";
  if (!ctx.keySet) return "no_key";
  return null;
}

/** HIPAA mode for the whole workspace, from the server's environment. */
export const hipaaWorkspace = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.ATOMIC_HIPAA_MODE === "1" || env.ATOMIC_HIPAA_MODE?.toLowerCase() === "true";
