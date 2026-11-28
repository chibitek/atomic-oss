import { randomUUID } from "node:crypto";
import { CREDENTIAL_TARGETS, credentialIsConfigured, isCredentialTargetId, isReusableCredentialRequest, type CredentialConfig, type CredentialTargetId } from "../shared/credential-request.ts";
import { connectionCredential, connectionCredentialServer, sameConnectionCredential } from "./connection-credential.ts";
import type { StoredMcpServer } from "./mcp-registry.ts";
import type { BotRecord, Store } from "./store.ts";
const answer = (status: number, body: Record<string, unknown>) => ({ status, body });
const handoff = (label: string) => `Securely provide the ${label} from Atomic on your phone or computer. It is never added to chat.`;

export function requestCredentialCard(body: Record<string, unknown>, from: BotRecord, fromThreadId: string, room: boolean, cfg: CredentialConfig, store: Store, storage: () => string, refusalFor: (name: string, server: StoredMcpServer) => string | undefined) {
  if (!isCredentialTargetId(body.credentialId)) {
    return answer(400, { error: "unsupported credential id" });
  }
  const credentialId: CredentialTargetId = body.credentialId;
  const target = CREDENTIAL_TARGETS[credentialId];
  const connection = credentialId === "connectionSecret" ? connectionCredential(body.connection) : undefined;
  if (connection) {
    if (storage() !== "os") return answer(503, { error: "Secure connection entry requires this computer's encrypted credential store." });
    if (from.mcpServers && !from.mcpServers.includes(connection.name)) return answer(403, { error: "Enable this connection for this bot before requesting its credential." });
    const server = connectionCredentialServer(connection, cfg.mcpServers ?? {});
    const refusal = refusalFor(connection.name, server);
    if (refusal) return answer(403, { error: refusal });
  }
  if (credentialIsConfigured(cfg, credentialId)) {
    return answer(200, { alreadyConfigured: true, label: target.label });
  }
  const existing = store.activePath(fromThreadId).find((message) =>
    isReusableCredentialRequest(message, credentialId, from.id, room) && sameConnectionCredential(message.secret?.connection, connection)
  );
  if (existing) {
    if (!existing.text?.trim()) {
      store.patchMessage(fromThreadId, existing.id, {
        text: handoff(target.label),
      });
    }
    return answer(200, { messageId: existing.id, label: target.label });
  }
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 240) : "";
  const message = store.appendMessage(fromThreadId, {
    role: "bot",
    kind: "secret",
    text: handoff(target.label),
    ...(room ? { from: { botId: from.id, name: from.name, color: from.color } } : {}),
    secret: {
      target: credentialId,
      ...(connection ? { connection } : {}),
      label: connection ? `${connection.name} credential` : target.label,
      description: `${reason ? `${target.description} ${reason}` : target.description} ${connection ? `Save for ${connection.url}, field ${connection.header}. ` : ""}${from.name} can use it but never read it back.`,
      placeholder: target.placeholder,
      helpUrl: target.helpUrl,
      requestKey: randomUUID(),
    },
  });
  return answer(201, { messageId: message.id, label: target.label });
}
