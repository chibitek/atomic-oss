// Task authorization evidence, Atomic Engineering, 2026-12-04.
// Called by every handoff route; never turns quoted words into a tool grant.
import type { BotRecord, GroupRecord, Store } from "./store.ts";
import type { VerifiedAuthorization } from "./peer-provenance.ts";
import { findMessageInThreads } from "./message-db.ts";
import { MAX_AUTHORIZATION_IDS, parseAuthorizationIds, personAuthored, resolveAuthorizations } from "./verified-authorization.ts";

export function taskAuthorizations(input: {
  store: Store; from: BotRecord; sourceThreadId: string; raw: unknown;
  requestId?: string; inherited?: readonly VerifiedAuthorization[];
  connector: boolean; canReadRoom(group: GroupRecord): boolean; personName: string;
}): { ok: true; authorizations: VerifiedAuthorization[] } | { ok: false; error: string } {
  const { store, from, sourceThreadId } = input;
  const parsed = parseAuthorizationIds(input.raw);
  if (!parsed.ok) return parsed;
  const own = new Set([from.threadId, ...(from.tasks ?? []).map(task => task.threadId)]);
  if (input.connector) own.add(sourceThreadId);
  for (const group of store.groups) {
    if (!group.memberIds.includes(from.id) || !input.canReadRoom(group)) continue;
    own.add(group.threadId);
    for (const task of group.tasks ?? []) own.add(task.threadId);
  }
  // Never guess the latest message: only the request that owns this turn.
  const request = own.has(sourceThreadId) && input.requestId
    ? store.activePath(sourceThreadId).find(message => message.id === input.requestId) : undefined;
  const inherited = new Map((input.inherited ?? request?.authorizations ?? []).map(auth => [auth.messageId, auth]));
  const automatic = request && personAuthored(request) && !store.taskByThread(from.id, sourceThreadId)?.routineRunId
    ? [request.id] : [];
  const ids = [...new Set([...parsed.ids, ...automatic, ...inherited.keys()])];
  if (ids.length > MAX_AUTHORIZATION_IDS) return { ok: false, error: "Too many approval references for this handoff; split the work without dropping its approval evidence." };
  const resolved = resolveAuthorizations({
    ids: ids.filter(id => !inherited.has(id)),
    locate: id => {
      const hit = findMessageInThreads(id, [...own]);
      return hit ? { ...hit, onActivePath: store.activePath(hit.threadId).some(m => m.id === id),
        automatedThread: Boolean(store.taskByThread(from.id, hit.threadId)?.routineRunId) } : null;
    },
    personName: message => message.sender?.name ?? input.personName,
    conversationBotName: from.name,
  });
  if (!resolved.ok) return resolved;
  return { ok: true, authorizations: [...resolved.authorizations, ...inherited.values()] };
}
