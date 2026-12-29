// Where a well-known API's key is sent, so a key saved under the provider's
// name alone ("ElevenLabs", with the key as the password and no website)
// can be imported ready to use. Only the provider's own API host is listed,
// with the header its documentation asks for. A name that matches nothing
// here is still imported, without an address (shared/vault-csv.ts).
export interface ApiProvider {
  /** Matched against the item's name, case-insensitively. */
  name: RegExp;
  /** The provider's own API hosts: the only places the key may be sent. */
  origins: readonly string[];
  header: string;
  prefix: string;
  /** Officially verified for automatic request-time selection. */
  automatic?: boolean;
}

const bearer = (name: RegExp, ...origins: string[]): ApiProvider => ({ name, origins, header: "Authorization", prefix: "Bearer " });
const keyed = (name: RegExp, header: string, ...origins: string[]): ApiProvider => ({ name, origins, header, prefix: "" });

// Order matters where names overlap: the first match wins.
export const API_PROVIDERS: readonly ApiProvider[] = [
  // Voice, video and media
  { ...keyed(/\b(?:eleven\s*labs|11\s*labs)\b/i, "xi-api-key", "https://api.elevenlabs.io"), automatic: true },
  { ...keyed(/\bheygen\b/i, "X-Api-Key", "https://api.heygen.com"), automatic: true },
  bearer(/\breplicate\b/i, "https://api.replicate.com"),
  // Model providers and routers
  bearer(/\bopen\s*router\b/i, "https://openrouter.ai"),
  bearer(/\bollama\b/i, "https://ollama.com"),
  bearer(/\b(?:hugging\s*face|hf)\b/i, "https://huggingface.co", "https://router.huggingface.co", "https://api-inference.huggingface.co"),
  bearer(/\b(?:nous(?:\s*research)?|hermes)\b/i, "https://inference-api.nousresearch.com"),
  keyed(/\b(?:anthropic|claude)\b/i, "x-api-key", "https://api.anthropic.com"),
  keyed(/\b(?:gemini|google\s+ai|ai\s+studio)\b/i, "x-goog-api-key", "https://generativelanguage.googleapis.com"),
  bearer(/\b(?:openai|chatgpt)\b/i, "https://api.openai.com"),
  bearer(/\bgroq\b/i, "https://api.groq.com"),
  bearer(/\bmistral\b/i, "https://api.mistral.ai"),
  bearer(/\bdeepseek\b/i, "https://api.deepseek.com"),
  bearer(/\b(?:xai|x\.ai|grok)\b/i, "https://api.x.ai"),
  bearer(/\bperplexity\b/i, "https://api.perplexity.ai"),
  bearer(/\b(?:kimi|moonshot)\b/i, "https://api.moonshot.ai"),
  bearer(/\bminimax\b/i, "https://api.minimax.io"),
  bearer(/\b(?:z\.ai|zai|zhipu|glm)\b/i, "https://api.z.ai"),
  bearer(/\btogether(?:\s*ai)?\b/i, "https://api.together.xyz"),
  bearer(/\bfireworks\b/i, "https://api.fireworks.ai"),
  bearer(/\babliteration(?:\.ai)?\b/i, "https://api.abliteration.ai"),
  bearer(/\bcohere\b/i, "https://api.cohere.com"),
  // Hosting and developer platforms
  bearer(/\bvercel\b/i, "https://api.vercel.com"),
  bearer(/\bsupabase\b/i, "https://api.supabase.com"),
  bearer(/\brailway\b/i, "https://backboard.railway.com"),
  bearer(/\bgithub\b/i, "https://api.github.com"),
  bearer(/\bcloudflare\b/i, "https://api.cloudflare.com"),
  // Business services
  bearer(/\bstripe\b/i, "https://api.stripe.com"),
  bearer(/\bresend\b/i, "https://api.resend.com"),
  bearer(/\bsendgrid\b/i, "https://api.sendgrid.com"),
  bearer(/\bnotion\b/i, "https://api.notion.com"),
  bearer(/\bslack\b/i, "https://slack.com"),
  // Search and web
  bearer(/\btavily\b/i, "https://api.tavily.com"),
  bearer(/\bfirecrawl\b/i, "https://api.firecrawl.dev"),
  keyed(/\bbrave\b/i, "X-Subscription-Token", "https://api.search.brave.com"),
];

/** The provider an item's name points at, or undefined. */
export function apiProviderFor(name: string): ApiProvider | undefined {
  return API_PROVIDERS.find((provider) => provider.name.test(name));
}

/** Match only verified HTTPS origins, never labels or host suffixes.
 * Docs: https://elevenlabs.io/docs/api-reference/authentication
 * https://www.heygen.com/integrations */
// Legacy items have no provenance. Only the exact former default pair is
// treated as automatic; non-default headers OR prefixes remain custom.
export function vaultAuthMode(saved: { authMode?: "auto" | "custom"; header?: string; prefix?: string }): "auto" | "custom" {
  return saved.authMode ?? ((saved.header ?? "Authorization").toLowerCase() === "authorization" && (saved.prefix ?? "Bearer ") === "Bearer " ? "auto" : "custom");
}

export function apiAuthFor(destination: string, saved: { authMode?: "auto" | "custom"; header: string; prefix: string }): { header: string; prefix: string } {
  const origin = new URL(destination).origin;
  const provider = API_PROVIDERS.find((candidate) => candidate.automatic && candidate.origins.includes(origin));
  // Changing the old Authorization default to a vendor key header could
  // leave its Bearer prefix behind. These verified key headers take raw keys,
  // including when the saved item explicitly uses custom mode.
  if (provider?.prefix === "" && saved.header.toLowerCase() === provider.header.toLowerCase() && saved.prefix === "Bearer ") {
    return { header: saved.header, prefix: "" };
  }
  if (vaultAuthMode(saved) === "custom") return saved;
  return provider ?? saved;
}
