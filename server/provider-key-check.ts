// One cheap, read-only request with a short timeout, from the server that
// will use the key. OpenRouter's model catalog is public, so authenticate
// there through /key. Other compatible servers retain their models probe,
// whose success proves only catalog access, not authentication or chat.
// The answer is a verdict and, on success, a few model ids; never the key,
// never the raw response. Keys travel only over TLS, except to a loopback
// test double. Hugging Face's router lists its models publicly too, so a
// Hugging Face token is checked by asking who it belongs to (whoami-v2).
export type ProviderKeyKind = "anthropic" | "openaiCompat" | "xai" | "mistral" | "ollamaCloud" | "huggingface";

export type ProviderKeyVerdict =
  | { ok: true; check: "authentication" | "models"; models: string[] }
  | { ok: false; reason: "rejected" | "unreachable" | "unexpected"; status?: number };

export const PROVIDER_KEY_KINDS: readonly ProviderKeyKind[] = ["anthropic", "openaiCompat", "xai", "mistral", "ollamaCloud", "huggingface"];

const DEFAULT_URLS: Record<ProviderKeyKind, string> = {
  anthropic: "https://api.anthropic.com",
  openaiCompat: "https://openrouter.ai/api/v1",
  xai: "https://api.x.ai/v1",
  mistral: "https://api.mistral.ai/v1",
  ollamaCloud: "https://ollama.com/v1",
  huggingface: "https://huggingface.co/api",
};

/** OpenAI's team headers (https://developers.openai.com/api/reference/overview):
 * which organization and project a key's requests count against. Only sent
 * when set, and never to anyone but the configured endpoint. */
export function openAiTeamHeaders(ids: { organization?: string; project?: string }): Record<string, string> {
  return {
    ...(ids.organization?.trim() ? { "OpenAI-Organization": ids.organization.trim() } : {}),
    ...(ids.project?.trim() ? { "OpenAI-Project": ids.project.trim() } : {}),
  };
}

const sameAddress = (left: string, right: string) => left.trim().replace(/\/+$/, "") === right.trim().replace(/\/+$/, "");

/** Every provider address this workspace already has configured on an engine. */
export function configuredProviderUrls(cfg: { instances?: Record<string, { config?: unknown } | undefined> }): string[] {
  return Object.values(cfg.instances ?? {}).flatMap((instance) => {
    const url = (instance?.config as { url?: unknown } | undefined)?.url;
    return typeof url === "string" && url.trim() ? [url.trim()] : [];
  });
}

/** The address a key test may go to instead of the saved one. A caller may
 * name any address for a key it pastes in the same request. A saved key is
 * only ever sent to an address this workspace already configured, so no
 * caller can have the server post a stored key to a host of its choosing. */
export function pastedKeyTestUrl(body: unknown, configured: readonly string[] = []): string | undefined {
  const draft = body && typeof body === "object" ? (body as { key?: unknown; url?: unknown }) : null;
  const url = typeof draft?.url === "string" ? draft.url.trim() : "";
  if (!url) return undefined;
  if (typeof draft?.key === "string") return url;
  return configured.some((known) => sameAddress(known, url)) ? url : undefined;
}

const MAX_MODELS = 5;

function isLoopback(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.startsWith("127.");
}

/** The models endpoint for a provider, from its base URL or the default. */
export function providerModelsUrl(provider: ProviderKeyKind, base?: string | null): string {
  const root = (base?.trim() || DEFAULT_URLS[provider]).replace(/\/+$/, "");
  if (provider === "anthropic") return root.endsWith("/v1") ? `${root}/models` : `${root}/v1/models`;
  if (provider === "huggingface") return `${root}/whoami-v2`;
  return `${root}/models`;
}

function modelIds(body: unknown): string[] | null {
  const record = body && typeof body === "object" ? (body as { data?: unknown; models?: unknown }) : null;
  const list = Array.isArray(body) ? body : Array.isArray(record?.data) ? record.data : Array.isArray(record?.models) ? record.models : null;
  if (!list) return null;
  const ids: string[] = [];
  for (const entry of list) {
    const item = entry && typeof entry === "object" ? (entry as { id?: unknown; name?: unknown }) : null;
    const id = typeof item?.id === "string" ? item.id : typeof item?.name === "string" ? item.name : null;
    if (id && id.length <= 120) ids.push(id);
    if (ids.length === MAX_MODELS) break;
  }
  return ids;
}

export async function checkProviderKey(
  input: { provider: ProviderKeyKind; key: string; url?: string | null; headers?: Record<string, string> },
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 10_000,
): Promise<ProviderKeyVerdict> {
  if (!input.key.trim()) return { ok: false, reason: "rejected" };
  let url: URL;
  try {
    url = new URL(providerModelsUrl(input.provider, input.url));
  } catch {
    return { ok: false, reason: "unexpected" };
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) {
    return { ok: false, reason: "unexpected" };
  }
  const authenticate = input.provider === "openaiCompat"
    && url.origin === "https://openrouter.ai" && url.pathname === "/api/v1/models";
  if (authenticate) url.pathname = "/api/v1/key";
  const headers: Record<string, string> =
    input.provider === "anthropic"
      ? { "x-api-key": input.key, "anthropic-version": "2023-06-01" }
      : { ...input.headers, authorization: `Bearer ${input.key}` };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // A redirect is never followed: the key must not be replayed to
    // whichever host the provider's front door points at today.
    const response = await fetchImpl(url, { headers, signal: controller.signal, redirect: "manual" });
    if (response.status === 401 || response.status === 403) return { ok: false, reason: "rejected", status: response.status };
    if (!response.ok) return { ok: false, reason: "unexpected", status: response.status };
    const body: unknown = await response.json().catch(() => null);
    if (!body || typeof body !== "object") return { ok: false, reason: "unexpected", status: response.status };
    if (input.provider === "huggingface") {
      // whoami-v2 also returns the account's name, email and orgs; none belong in this verdict.
      return typeof (body as { name?: unknown }).name === "string"
        ? { ok: true, check: "authentication", models: [] }
        : { ok: false, reason: "unexpected", status: response.status };
    }
    if (authenticate) {
      const data = (body as { data?: unknown }).data;
      if (!data || typeof data !== "object" || Array.isArray(data)
        || typeof (data as { is_free_tier?: unknown }).is_free_tier !== "boolean") {
        return { ok: false, reason: "unexpected", status: response.status };
      }
      // /key also returns account and usage details; none belong in this verdict.
      return { ok: true, check: "authentication", models: [] };
    }
    const models = modelIds(body);
    return models === null
      ? { ok: false, reason: "unexpected", status: response.status }
      : { ok: true, check: "models", models };
  } catch {
    return { ok: false, reason: "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}
