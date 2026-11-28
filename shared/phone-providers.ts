// Phone API endpoints are fixed provider origins, never supplied by a message.
// Account labels/billing/sign-in inventory come from the desktop registries.
import { ACCOUNT_PROVIDERS } from "./provider-accounts.ts";
import { SUBSCRIPTION_CATALOG } from "./subscription-catalog.ts";

const native: Record<string, { baseURL: string; format: string; model: string }> = {
  anthropic: { baseURL: "https://api.anthropic.com/v1", format: "messages", model: "claude-opus-5-5" },
  xai: { baseURL: "https://api.x.ai/v1", format: "chat", model: "grok-4.7" },
  mistral: { baseURL: "https://api.mistral.ai/v1", format: "chat", model: "mistral-large-latest" },
  ollamaCloud: { baseURL: "https://ollama.com", format: "ollama", model: "kimi-k3:cloud" },
  opencodeGo: { baseURL: "https://opencode.ai/zen/go/v1", format: "chat", model: "kimi-k3" },
  minimaxPlan: { baseURL: "https://api.minimax.io/v1", format: "chat", model: "MiniMax-M3.1-Flash" },
};
export const PHONE_API_PROVIDERS = ACCOUNT_PROVIDERS.flatMap(provider => {
  // Free tiers are a desktop failover band whose model comes from each
  // provider's live /models list (docs/specs/free-models-in-auto); the phone
  // calls fixed origins with a fixed model, so they cannot ride along.
  // A device-code sign-in (GitHub Copilot) trades its token per request on
  // the desktop; the phone sends a fixed key, so it stays desktop-only. So do
  // accounts at an address of their own (Azure, Bedrock, Vertex) and Vertex's
  // borrowed gcloud sign-in.
  if (provider.kind !== "apiKey" || provider.billing === "free" || provider.deviceSignIn || provider.setup?.url || provider.keyless) return [];
  const transport = native[provider.id] ?? (provider.config.url && provider.config.model
    ? { baseURL: provider.config.url, format: "chat", model: provider.config.model } : undefined);
  if (!transport) throw new Error(`Missing phone transport for ${provider.id}`);
  return [{ id: provider.id, label: provider.label, billing: provider.billing, keyURL: provider.keyUrl,
    signupURL: provider.signupUrl, driver: provider.driver, ...transport }];
});
export const PHONE_SUBSCRIPTIONS = SUBSCRIPTION_CATALOG.map(provider => {
  const account = provider.signIn.kind === "account" ? provider.signIn.provider : undefined;
  return {
    id: provider.id, label: provider.name, plansURL: provider.plansUrl,
    apiProviderID: PHONE_API_PROVIDERS.some(p => p.id === account) ? account : undefined,
  };
});
