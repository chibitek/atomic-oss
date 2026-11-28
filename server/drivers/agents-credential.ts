import { CREDENTIAL_TARGETS, isCredentialTargetId } from "../../shared/credential-request.ts";
import type { HarnessClient, Json } from "./agents-client.ts";
import type { ToolCallResult } from "./agents-call.ts";
import { callVaultTool, vaultTools } from "./agents-vault.ts";

export { vaultTools };

/** request_credential and the Vault tools: every way a bot reaches a secret it never sees. */
export function callCredentialTool(name: string, args: Json, BOT_ID: string, THREAD_ID: string, api: HarnessClient["api"]): Promise<ToolCallResult> {
  return name === "request_credential" ? requestCredential(args, BOT_ID, THREAD_ID, api) : callVaultTool(args, api);
}

export async function requestCredential(args: Json, BOT_ID: string, THREAD_ID: string, api: HarnessClient["api"]): Promise<ToolCallResult> {
  const credentialId = args.credential_id;
  if (!isCredentialTargetId(credentialId)) {
    return { text: "request_credential needs a supported credential_id.", isError: true };
  }
  const reason = typeof args.reason === "string" ? args.reason.trim().slice(0, 240) : "";
  const r = await api("/api/internal/request-credential", {
    method: "POST",
    body: JSON.stringify({
      fromBotId: BOT_ID,
      fromThreadId: THREAD_ID,
      credentialId,
      ...(credentialId === "connectionSecret" ? { connection: args.connection } : {}),
      ...(reason ? { reason } : {}),
    }),
  });
  if (r.error) return { text: String(r.error), isError: true };
  if (r.alreadyConfigured) {
    return { text: `${r.label ?? CREDENTIAL_TARGETS[credentialId].label} is already configured. Continue the task.` };
  }
  return {
    text: `A secure ${r.label ?? CREDENTIAL_TARGETS[credentialId].label} request is ready. The desktop app and a freshly QR-paired mobile app show its secure entry card; older mobile pairings explain how to pair again or finish on the computer. End this turn; Atomic will resume the task after the user saves or declines. Never ask them to paste the key into chat.`,
  };
}

export const credentialTool = {
  name: "request_credential",
  description:
    "Ask for a password, API key or token through Atomic's secure credential flow. Use connectionSecret with connection details for any HTTPS MCP service, or a built-in credential_id for a provider. The desktop app and a freshly QR-paired mobile app show a secure entry card; older mobile pairings show how to pair again or finish on the computer. Never claim a secure field opened unless this request succeeds, and never ask the user to paste a secret into chat. The secret is saved by the desktop app and is never returned to you. After calling this tool, end the turn; Atomic resumes the task after the user saves or declines.",
  inputSchema: {
    type: "object",
    properties: {
      credential_id: {
        type: "string",
        enum: Object.keys(CREDENTIAL_TARGETS),
        description: "The credential the current task requires.",
      },
      connection: {
        type: "object",
        description: "Required for connectionSecret. The person reviews this HTTPS MCP destination before entering a password, API key or token. Never include the secret here.",
        properties: {
          name: { type: "string", description: "MCP server name." },
          url: { type: "string", description: "Official HTTPS MCP URL, without credentials or query parameters." },
          header: { type: "string", description: "Credential header name, for example x-api-key or Authorization." },
          prefix: { type: "string", enum: ["Bearer "], description: "Only when the service requires a Bearer token." },
        },
        required: ["name", "url", "header"],
        additionalProperties: false,
      },
      reason: {
        type: "string",
        description: "Optional short, non-sensitive explanation of why the task needs it.",
      },
    },
    required: ["credential_id"],
  },
  };
