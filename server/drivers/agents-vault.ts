// The Vault tool: a bot lists the API keys its owner granted it and asks
// Atomic to make an HTTPS request with one. The harness sends the request
// and adds the key; no result here ever contains it.
import type { HarnessClient, Json } from "./agents-client.ts";
import type { ToolCallResult } from "./agents-call.ts";

export async function callVaultTool(args: Json, api: HarnessClient["api"]): Promise<ToolCallResult> {
  try {
    if (args.item_id === undefined && args.url === undefined) {
      const r = await api("/api/internal/vault/keys");
      const items = Array.isArray(r.items) ? r.items : [];
      const logins = Array.isArray(r.logins) ? r.logins : [];
      if (!items.length && !logins.length) {
        return { text: "Nothing in the Vault is shared with you. The person can add an API key or a login in Settings > Vault and tick your name under Allowed bots." };
      }
      return { text: JSON.stringify({ apiKeys: items, logins, howToUseLogins: "Open the login's website in the browser, then call the browser tool vault_fill_login with its id." }, null, 2) };
    }
    const r = await api("/api/internal/vault/request", { method: "POST", body: JSON.stringify(args) });
    return { text: JSON.stringify(r, null, 2) };
  } catch (error) {
    return { text: error instanceof Error ? error.message : "Vault could not complete the request.", isError: true };
  }
}

export const vaultTools = [
  {
    name: "vault_request",
    description:
      "Use an API key from the person's Atomic Vault without seeing it. No arguments: list the keys shared with you (id, name, allowed HTTPS addresses, header). With item_id and url: Atomic sends that request and adds the key header itself, so never set it. Text comes back; other files are saved and their path returned. Check here before asking for an API key.",
    inputSchema: {
      type: "object",
      properties: {
        item_id: { type: "string" },
        url: { type: "string", description: "https:// endpoint at one of the item's addresses." },
        method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
        headers: { type: "object", additionalProperties: { type: "string" } },
        body: { type: "string" },
        save_as: { type: "string", description: "File name for a response to keep." },
      },
      additionalProperties: false,
    },
  },
];
