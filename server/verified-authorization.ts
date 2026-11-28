// The user's own words behind a handoff, checked by Atomic.
//
// A bot that hands off a gate-worthy action names the user's messages that
// approved it (authorization_message_ids). Atomic looks each id up only in
// the caller's own conversations, accepts it only when a person wrote it,
// and quotes it to the recipient under a stamp no bot can write
// (peer-provenance.ts). One bad id refuses the whole handoff: a partial
// authorization is never delivered.

import type { VerifiedAuthorization } from "./peer-provenance.ts";
import { peerProvenanceAuthor } from "./peer-provenance.ts";
import type { Message } from "./store.ts";

export const MAX_AUTHORIZATION_IDS = 5;

/** Where a message id was found, as the caller's own conversations hold it. */
export interface LocatedMessage {
  threadId: string;
  message: Message;
  /** On the thread's visible branch, not an edited-away one. */
  onActivePath: boolean;
  /** The thread runs a routine: its user lines are Atomic's prompts. */
  automatedThread?: boolean;
}

export type AuthorizationRejection = "not found in your conversations" | "not written by the user";

/** Whether a stored line is a person's own words: a user-role text message
 * with nothing on it saying a bot, a routine, a webhook, an import, the
 * local API or a connected assistant put it there. */
export function personAuthored(message: Message): boolean {
  if (message.role !== "user" || message.kind !== "text" || !message.text?.trim()) return false;
  if (message.peerAsk || message.from || message.peerPost || message.roomRequest) return false;
  if (message.origin || message.via) return false;
  if (message.sender?.id?.startsWith("assistant:")) return false;
  if (message.id.startsWith("grok-") || message.id.startsWith("card-")) return false;
  if (peerProvenanceAuthor(message.text) !== null) return false;
  if (/^\[(?:Delegated by @|Thread opened by @|Posted by @|Thread you opened yourself)/.test(message.text)) return false;
  return true;
}

export function parseAuthorizationIds(raw: unknown): { ok: true; ids: string[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, ids: [] };
  if (!Array.isArray(raw) || raw.length > MAX_AUTHORIZATION_IDS ||
    !raw.every((id) => typeof id === "string" && id.trim() && id.length <= 128)) {
    return { ok: false, error: `authorization_message_ids must be an array of at most ${MAX_AUTHORIZATION_IDS} message ids; nothing was sent.` };
  }
  return { ok: true, ids: [...new Set(raw.map((id: string) => id.trim()))] };
}

/** Resolve every id or none. `locate` must search only the caller's own
 * conversations. */
export function resolveAuthorizations(input: {
  ids: readonly string[];
  locate: (messageId: string) => LocatedMessage | null;
  personName: (message: Message) => string;
  conversationBotName: string;
}): { ok: true; authorizations: VerifiedAuthorization[] } | { ok: false; error: string; rejected: Array<{ id: string; reason: AuthorizationRejection }> } {
  const authorizations: VerifiedAuthorization[] = [];
  const rejected: Array<{ id: string; reason: AuthorizationRejection }> = [];
  for (const id of input.ids) {
    const found = input.locate(id);
    if (!found || !found.onActivePath) {
      rejected.push({ id, reason: "not found in your conversations" });
      continue;
    }
    if (found.automatedThread || !personAuthored(found.message)) {
      rejected.push({ id, reason: "not written by the user" });
      continue;
    }
    authorizations.push({
      messageId: id,
      personName: input.personName(found.message),
      conversationBotName: input.conversationBotName,
      at: found.message.at,
      text: found.message.text!,
    });
  }
  if (rejected.length) {
    return {
      ok: false,
      rejected,
      error: `authorization_message_ids rejected, so nothing was sent: ${rejected.map((r) => `${r.id} (${r.reason})`).join("; ")}. Pass only ids of the user's own messages in your conversations, or ask the user directly.`,
    };
  }
  return { ok: true, authorizations };
}
