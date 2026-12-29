// Providers a person can add more than one account for (Settings → Engines →
// AI provider accounts). One account is one engine instance, so bots pick an
// account the same way they pick an engine, and failover moves between two
// accounts of the same provider like any other pair of engines. The server
// and the UI both read this table.
import type { ProviderIconPreset } from "./provider-icon.ts";

/** How a provider is paid for. A subscription is a flat monthly plan, even
 * when it is used through a plan key; pay per use is billed by the token;
 * free is a provider's permanent free tier (Settings → AI & accounts lists
 * subscriptions, pay-per-use keys and free providers on separate tabs). */
export type Billing = "subscription" | "payPerUse" | "free";

/** The terms behind a plan, finer than `Billing` (Erick, 2026-11-15: do not
 * assume every API key is billed by the token). `Billing` stays the band a
 * ladder walks; the terms say why, and how much of a plan is already paid for.
 *
 * - `signIn`: a subscription used by signing in to the provider's own app.
 * - `flatPlan`: a flat monthly plan used through a plan key, with hard limits
 *   and no overage (the Qwen Coding Plan, the MiniMax M Plan).
 * - `includedCredit`: a monthly plan that includes a credit. Unused credit
 *   `expires` at the end of the month (use it or lose it) or `rollsOver`;
 *   past it, use is billed by the provider (`overage`) or `stops` until the
 *   next month. While credit is left the account is a subscription; once it
 *   is used up an `overage` account is pay per use (billingWithCredit).
 * - `perToken`: a plain API key, billed per token from the first request.
 * - `free`: a provider's permanent free tier. */
export type PlanTerms =
  | { kind: "signIn" }
  | { kind: "flatPlan" }
  | {
    kind: "includedCredit";
    /** The plan's included credit each month, in US dollars, when the plan
     * has one figure. Ollama's plans differ by tier, so this is per account
     * there. */
    monthlyCreditUsd?: number;
    unusedCredit: "expires" | "rollsOver";
    afterCredit: "overage" | "stops";
  }
  | { kind: "perToken" }
  | { kind: "free" };

/** A pasted API key. The key is kept outside config.json and reaches only
 * this instance, as `envVar`. `config` is the instance's non-secret preset. */
export interface ApiKeyAccountProvider {
  id: string;
  kind: "apiKey";
  label: string;
  billing: Billing;
  driver: string;
  envVar: string;
  icon?: ProviderIconPreset;
  config: Readonly<Record<string, string>>;
  /** The provider-key check (server/provider-key-check.ts) that proves a key
   * works. Absent when the provider has no authenticated read-only endpoint. */
  keyTest?: { provider: "anthropic" | "openaiCompat" | "xai" | "mistral" | "ollamaCloud" | "huggingface"; url?: string };
  /** The account signs in with a device code instead of a pasted key
   * (GitHub Copilot: github.com/login/device). The token that sign-in
   * returns is kept exactly like a pasted key (`envVar`). */
  deviceSignIn?: "githubCopilot";
  /** Needs no pasted key. Its `config.key` is a fixed placeholder, never a
   * secret. Pollinations' anonymous tier is free, opt-in, last in the free
   * chain, and the add form makes the person accept that prompts may be
   * stored. Vertex AI borrows the computer's own gcloud sign-in instead. */
  keyless?: true;
  /** Per-account details the add form asks for besides the key: the
   * account's own endpoint (an Azure resource, an AWS Region, a Google Cloud
   * project) checked against `pattern`, and the model or deployment name. */
  setup?: { url?: { example: string; pattern: string }; model?: { example: string; required?: true } };
  keyUrl: string;
  /** Where to buy the plan or open an account, when that differs from the key page. */
  signupUrl?: string;
  /** The plan's terms, when a plain reading of `billing` would mislead
   * (an included monthly credit). Read through planTerms(). */
  plan?: PlanTerms;
}

/** A CLI subscription login. Each account signs in inside its own home
 * folder, which the CLI reads from `homeEnv` (Claude from its configDir).
 * `null`: the engine already keeps a separate sign-in for every instance
 * (Antigravity's per-instance Google profile), so an added account needs
 * no folder and signs in inside Atomic. */
export interface SignInAccountProvider {
  id: string;
  kind: "signIn";
  label: string;
  billing: "subscription";
  driver: string;
  homeEnv: "CLAUDE_CONFIG_DIR" | "CODEX_HOME" | "GROK_HOME" | "KIMI_CODE_HOME" | "FACTORY_HOME_OVERRIDE" | null;
  icon?: ProviderIconPreset;
  /** The CLI's own login arguments, run with the account's home set. */
  loginArgs: readonly string[];
  /** Where to buy the subscription this sign-in uses. */
  signupUrl: string;
}

export type AccountProvider = ApiKeyAccountProvider | SignInAccountProvider;

export const ACCOUNT_PROVIDERS: readonly AccountProvider[] = [
  { id: "claude", kind: "signIn", label: "Claude subscription", billing: "subscription", driver: "claudeAgent", homeEnv: "CLAUDE_CONFIG_DIR", loginArgs: ["auth", "login"], signupUrl: "https://claude.ai/upgrade" },
  { id: "codex", kind: "signIn", label: "ChatGPT (Codex)", billing: "subscription", driver: "codex", homeEnv: "CODEX_HOME", loginArgs: ["login"], signupUrl: "https://chatgpt.com/pricing" },
  { id: "grok", kind: "signIn", label: "Grok subscription", billing: "subscription", driver: "grokAgent", homeEnv: "GROK_HOME", loginArgs: ["login"], signupUrl: "https://grok.com/plans" },
  // Google AI Pro/Ultra and Workspace accounts sign in through Antigravity,
  // Google's own agent, which keeps a separate Google profile per instance.
  { id: "gemini", kind: "signIn", label: "Google Gemini", billing: "subscription", driver: "antigravityAgent", homeEnv: null, loginArgs: [], signupUrl: "https://gemini.google/subscriptions/" },
  // Kimi Code reads its whole data root (login included) from KIMI_CODE_HOME.
  { id: "kimi", kind: "signIn", label: "Kimi Code", billing: "subscription", driver: "kimiAgent", homeEnv: "KIMI_CODE_HOME", loginArgs: ["login"], signupUrl: "https://www.kimi.com/code" },
  // Droid resolves <FACTORY_HOME_OVERRIDE>/.factory, so the folder is a home, not the data root.
  { id: "droid", kind: "signIn", label: "Factory Droid", billing: "subscription", driver: "droidAgent", homeEnv: "FACTORY_HOME_OVERRIDE", loginArgs: [], signupUrl: "https://factory.com/pricing" },
  {
    id: "anthropic", kind: "apiKey", label: "Anthropic API", billing: "payPerUse", driver: "claudeAgent", envVar: "ANTHROPIC_API_KEY", icon: "anthropic",
    config: {}, keyTest: { provider: "anthropic" }, keyUrl: "https://platform.claude.com/settings/keys",
  },
  {
    id: "openai", kind: "apiKey", label: "OpenAI API", billing: "payPerUse", driver: "openai-compat", envVar: "OPENAI_API_KEY", icon: "openai",
    config: { url: "https://api.openai.com/v1", apiKeyEnv: "OPENAI_API_KEY", model: "gpt-5", provider: "" },
    keyTest: { provider: "openaiCompat", url: "https://api.openai.com/v1" }, keyUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "meta", kind: "apiKey", label: "Meta Muse API", billing: "payPerUse", driver: "openai-compat", envVar: "META_API_KEY", icon: "meta",
    config: { url: "https://api.meta.ai/v1", apiKeyEnv: "META_API_KEY", model: "muse-wonder-1.0", provider: "" },
    keyTest: { provider: "openaiCompat", url: "https://api.meta.ai/v1" }, keyUrl: "https://dev.meta.ai/", signupUrl: "https://dev.meta.ai/docs/overview",
  },
  {
    // Perplexity's model list is public, so no endpoint proves a key without
    // spending a request: there is no key test.
    id: "perplexity", kind: "apiKey", label: "Perplexity API", billing: "payPerUse", driver: "openai-compat", envVar: "PERPLEXITY_API_KEY", icon: "perplexity",
    config: { url: "https://api.perplexity.ai", apiKeyEnv: "PERPLEXITY_API_KEY", model: "sonar-pro", provider: "" },
    keyUrl: "https://console.perplexity.ai/project/keys",
  },
  {
    // Alibaba's flat-price Qwen Coding Plan: one plan key serves Qwen, GLM, Kimi and MiniMax models.
    id: "qwenCodingPlan", kind: "apiKey", label: "Qwen Coding Plan", billing: "subscription", driver: "openai-compat", envVar: "QWEN_CODING_PLAN_API_KEY", icon: "qwen",
    config: { url: "https://coding-intl.dashscope.aliyuncs.com/v1", apiKeyEnv: "QWEN_CODING_PLAN_API_KEY", model: "qwen3.7-plus", provider: "" },
    keyTest: { provider: "openaiCompat", url: "https://coding-intl.dashscope.aliyuncs.com/v1" },
    keyUrl: "https://modelstudio.console.alibabacloud.com/ap-southeast-1/subscription/coding-plan", signupUrl: "https://www.alibabacloud.com/help/en/model-studio/coding-plan",
  },
  {
    // MiniMax's flat-price M Plan (formerly the Coding Plan): an `sk-cp-` plan
    // key, separate from pay-as-you-go keys, that MiniMax allows in any tool
    // (platform.minimax.io/docs/m-plan/faq). Runs on the MiniMax engine.
    id: "minimaxPlan", kind: "apiKey", label: "MiniMax M Plan", billing: "subscription", driver: "minimax", envVar: "MINIMAX_API_KEY",
    config: {}, keyTest: { provider: "openaiCompat", url: "https://api.minimax.io/v1" },
    keyUrl: "https://platform.minimax.io/console/plan", signupUrl: "https://www.minimax.io/m-plan",
  },
  {
    // Coding Plan quota uses its own endpoint, separate from the general Z.ai API.
    id: "zai", kind: "apiKey", label: "Z.ai GLM Coding Plan", billing: "subscription", driver: "openai-compat", envVar: "ZAI_API_KEY",
    config: { url: "https://api.z.ai/api/coding/paas/v4", apiKeyEnv: "ZAI_API_KEY", model: "glm-5.3", provider: "" },
    keyUrl: "https://z.ai/manage-apikey/apikey-list", signupUrl: "https://z.ai/subscribe",
  },
  {
    // GitHub Copilot (Pro, Pro+, Business, Enterprise): a subscription used
    // through a GitHub device-code sign-in. The GitHub token is kept like a
    // key; each request trades it for a short-lived Copilot token
    // (server/drivers/github-copilot.ts). Its models come from several
    // companies, so it walks with the subscriptions but gets no bot of its own.
    id: "githubCopilot", kind: "apiKey", label: "GitHub Copilot", billing: "subscription", driver: "openai-compat", envVar: "GITHUB_COPILOT_TOKEN",
    config: { url: "https://api.githubcopilot.com", apiKeyEnv: "GITHUB_COPILOT_TOKEN", model: "", provider: "", auth: "githubCopilot" },
    deviceSignIn: "githubCopilot", keyUrl: "https://github.com/settings/copilot", signupUrl: "https://github.com/features/copilot/plans",
  },
  {
    id: "xai", kind: "apiKey", label: "xAI API", billing: "payPerUse", driver: "grok", envVar: "XAI_API_KEY", icon: "xai",
    config: {}, keyTest: { provider: "xai" }, keyUrl: "https://console.x.ai",
  },
  {
    id: "mistral", kind: "apiKey", label: "Mistral API", billing: "payPerUse", driver: "mistral", envVar: "MISTRAL_API_KEY", icon: "mistral",
    config: {}, keyTest: { provider: "mistral" }, keyUrl: "https://console.mistral.ai/api-keys",
  },
  {
    // OpenRouter with credit: one key for hundreds of models from every
    // company, billed per token. OpenRouter reports each request's cost, so
    // the ledger and the monthly spend limit count it exactly. `openrouter/auto`
    // lets OpenRouter pick until a model is chosen. A key with no credit can
    // still use the free models: add it as "OpenRouter (free models)".
    id: "openrouter", kind: "apiKey", label: "OpenRouter", billing: "payPerUse", driver: "openai-compat", envVar: "OPENROUTER_API_KEY", icon: "openrouter",
    config: { url: "https://openrouter.ai/api/v1", apiKeyEnv: "OPENROUTER_API_KEY", model: "openrouter/auto", provider: "" },
    keyTest: { provider: "openaiCompat", url: "https://openrouter.ai/api/v1" }, keyUrl: "https://openrouter.ai/settings/keys", signupUrl: "https://openrouter.ai/",
  },
  {
    // Hugging Face Inference Providers: one Hugging Face token, an
    // OpenAI-compatible router in front of many inference companies, billed
    // per use to the Hugging Face account (a PRO account includes a small
    // monthly credit). The router's model list is public, so the key test
    // asks Hugging Face who the token belongs to instead.
    id: "huggingface", kind: "apiKey", label: "Hugging Face", billing: "payPerUse", driver: "openai-compat", envVar: "HF_TOKEN",
    config: { url: "https://router.huggingface.co/v1", apiKeyEnv: "HF_TOKEN", model: "openai/gpt-oss-120b", provider: "" },
    keyTest: { provider: "huggingface" }, keyUrl: "https://huggingface.co/settings/tokens/new?tokenType=fineGrained", signupUrl: "https://huggingface.co/docs/inference-providers",
  },
  // Pay-per-use API keys, read 2026-11-22 from each vendor's own docs.
  {
    // DeepSeek's own API (api-docs.deepseek.com): OpenAI format at
    // api.deepseek.com, models deepseek-flash and deepseek-v4-pro.
    id: "deepseek", kind: "apiKey", label: "DeepSeek", billing: "payPerUse", driver: "openai-compat", envVar: "DEEPSEEK_API_KEY",
    config: { url: "https://api.deepseek.com", apiKeyEnv: "DEEPSEEK_API_KEY", model: "deepseek-flash", provider: "" },
    keyTest: { provider: "openaiCompat", url: "https://api.deepseek.com" }, keyUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    id: "together", kind: "apiKey", label: "Together AI", billing: "payPerUse", driver: "openai-compat", envVar: "TOGETHER_API_KEY",
    config: { url: "https://api.together.xyz/v1", apiKeyEnv: "TOGETHER_API_KEY", model: "openai/gpt-oss-120b", provider: "" },
    keyTest: { provider: "openaiCompat", url: "https://api.together.xyz/v1" }, keyUrl: "https://api.together.ai/settings/api-keys",
  },
  {
    id: "fireworks", kind: "apiKey", label: "Fireworks AI", billing: "payPerUse", driver: "openai-compat", envVar: "FIREWORKS_API_KEY",
    config: { url: "https://api.fireworks.ai/inference/v1", apiKeyEnv: "FIREWORKS_API_KEY", model: "accounts/fireworks/models/gpt-oss-120b", provider: "" },
    keyTest: { provider: "openaiCompat", url: "https://api.fireworks.ai/inference/v1" }, keyUrl: "https://app.fireworks.ai/settings/users/api-keys",
  },
  {
    // The paid tiers use the same endpoints as the free-tier accounts below;
    // only the account's billing differs, so they stay separate accounts.
    id: "groq", kind: "apiKey", label: "Groq", billing: "payPerUse", driver: "openai-compat", envVar: "GROQ_API_KEY",
    config: { url: "https://api.groq.com/openai/v1", apiKeyEnv: "GROQ_API_KEY", model: "openai/gpt-oss-120b", provider: "" },
    keyTest: { provider: "openaiCompat", url: "https://api.groq.com/openai/v1" }, keyUrl: "https://console.groq.com/keys", signupUrl: "https://console.groq.com/settings/billing",
  },
  {
    id: "cerebras", kind: "apiKey", label: "Cerebras", billing: "payPerUse", driver: "openai-compat", envVar: "CEREBRAS_API_KEY",
    config: { url: "https://api.cerebras.ai/v1", apiKeyEnv: "CEREBRAS_API_KEY", model: "gpt-oss-120b", provider: "" },
    keyTest: { provider: "openaiCompat", url: "https://api.cerebras.ai/v1" }, keyUrl: "https://cloud.cerebras.ai/platform/apikeys", signupUrl: "https://cloud.cerebras.ai/",
  },
  {
    // Amazon Bedrock's OpenAI-compatible Chat Completions on bedrock-runtime
    // with a Bedrock API key as the bearer token. Keys are per Region, and
    // short-term ones last at most 12 hours. bedrock-runtime has no model
    // list, so the model id is asked for (default: gpt-oss-120b).
    id: "bedrock", kind: "apiKey", label: "Amazon Bedrock", billing: "payPerUse", driver: "openai-compat", envVar: "AWS_BEARER_TOKEN_BEDROCK",
    config: { url: "https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1", apiKeyEnv: "AWS_BEARER_TOKEN_BEDROCK", model: "openai.gpt-oss-120b-1:0", provider: "" },
    setup: {
      url: { example: "https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1", pattern: "^https://bedrock-runtime\\.[a-z0-9-]+\\.amazonaws\\.com/openai/v1$" },
      model: { example: "openai.gpt-oss-120b-1:0" },
    },
    keyUrl: "https://console.aws.amazon.com/bedrock/home#/api-keys",
  },
  {
    // Azure OpenAI v1 API: the resource's own endpoint plus /openai/v1, the
    // resource key as the bearer token, and the deployment name as the model.
    id: "azureOpenai", kind: "apiKey", label: "Azure OpenAI", billing: "payPerUse", driver: "openai-compat", envVar: "AZURE_OPENAI_API_KEY",
    config: { url: "", apiKeyEnv: "AZURE_OPENAI_API_KEY", model: "", provider: "" },
    setup: {
      url: { example: "https://your-resource.openai.azure.com/openai/v1", pattern: "^https://[a-z0-9-]+\\.(openai\\.azure\\.com|services\\.ai\\.azure\\.com|cognitiveservices\\.azure\\.com)/openai/v1$" },
      model: { example: "gpt-5.4-mini", required: true },
    },
    keyUrl: "https://portal.azure.com/#view/Microsoft_Azure_ProjectOxford/CognitiveServicesHub/~/OpenAI",
  },
  {
    // Google Vertex AI's OpenAI-compatible endpoint accepts only a Google
    // Cloud access token, so the account borrows this computer's gcloud
    // sign-in (server/drivers/gcloud-token.ts) and stores no key.
    id: "vertexAi", kind: "apiKey", label: "Google Vertex AI", billing: "payPerUse", driver: "openai-compat", envVar: "VERTEX_AI_ACCESS_TOKEN", keyless: true,
    config: { url: "", apiKeyEnv: "VERTEX_AI_ACCESS_TOKEN", key: "gcloud", auth: "gcloud", model: "google/gemini-3.8-flash", provider: "" },
    setup: {
      url: { example: "https://aiplatform.googleapis.com/v1/projects/your-project/locations/global/endpoints/openapi", pattern: "^https://([a-z0-9-]+-)?aiplatform\\.googleapis\\.com/v1(beta1)?/projects/[a-z0-9-]+/locations/[a-z0-9-]+/endpoints/openapi$" },
      model: { example: "google/gemini-3.8-flash" },
    },
    keyUrl: "https://console.cloud.google.com/vertex-ai",
  },
  {
    // Abliteration (abliteration.ai): OpenAI-compatible API at
    // api.abliteration.ai/v1 with Bearer project API keys (ak_...),
    // default model arlen-1. /v1/models requires authentication, so the
    // key test verifies the key and lists the account's live models.
    id: "abliteration", kind: "apiKey", label: "Abliteration", billing: "payPerUse", driver: "openai-compat", envVar: "ABLIT_KEY",
    config: { url: "https://api.abliteration.ai/v1", apiKeyEnv: "ABLIT_KEY", model: "arlen-1", provider: "" },
    keyTest: { provider: "openaiCompat", url: "https://api.abliteration.ai/v1" },
    keyUrl: "https://abliteration.ai/console", signupUrl: "https://abliteration.ai/pricing",
  },
  {
    // Ollama's Free, Pro, Max and Team plans each include a monthly credit.
    // Unused credit does not carry over (use it or lose it); use past it is
    // billed by Ollama (Erick, 2026-11-15).
    id: "ollamaCloud", kind: "apiKey", label: "Ollama Cloud", billing: "subscription", driver: "ollamaCloud", envVar: "OLLAMA_API_KEY", icon: "ollama",
    config: {}, keyTest: { provider: "ollamaCloud" }, keyUrl: "https://ollama.com/settings/keys", signupUrl: "https://ollama.com/pricing",
    plan: { kind: "includedCredit", unusedCredit: "expires", afterCredit: "overage" },
  },
  {
    // Nous Portal's OpenAI-compatible API with a portal key: no Hermes needed
    // (Erick, 2026-11-08). Counted as the person's Nous subscription, not pay
    // per use (Erick, 2026-11-15, reversing the 2026-11-13 per-use reading of
    // Portal's terms): it walks with the subscriptions and Atomic Engine uses
    // it as the `nous-api` provider (server/atomic-engine-accounts.ts).
    id: "nous", kind: "apiKey", label: "Nous Research", billing: "subscription", driver: "openai-compat", envVar: "NOUS_API_KEY",
    config: { url: "https://inference-api.nousresearch.com/v1", apiKeyEnv: "NOUS_API_KEY", model: "Hermes-4-405B", provider: "" },
    keyTest: { provider: "openaiCompat", url: "https://inference-api.nousresearch.com/v1" }, keyUrl: "https://portal.nousresearch.com/", signupUrl: "https://portal.nousresearch.com/",
  },
  {
    // OpenCode Go is a flat monthly plan used through an OpenCode key.
    id: "opencodeGo", kind: "apiKey", label: "OpenCode Go", billing: "subscription", driver: "opencodeGo", envVar: "OPENCODE_API_KEY",
    config: {}, keyUrl: "https://opencode.ai/go", signupUrl: "https://opencode.ai/go",
  },
  // Permanent free tiers (docs/specs/free-models-in-auto): with "Allow free
  // models" on (engineTiers.includeFree, off by default), Auto uses them after
  // every subscription and local model and before any pay-per-use key.
  {
    id: "openrouterFree", kind: "apiKey", label: "OpenRouter (free models)", billing: "free", driver: "openai-compat", envVar: "OPENROUTER_FREE_API_KEY", icon: "openrouter",
    // Only free models are listed (`:free` ids and OpenRouter's own free
    // router, the default), so this account can never spend credit.
    config: { url: "https://openrouter.ai/api/v1", apiKeyEnv: "OPENROUTER_FREE_API_KEY", model: "openrouter/free", provider: "", modelFilter: "free" },
    keyTest: { provider: "openaiCompat", url: "https://openrouter.ai/api/v1" }, keyUrl: "https://openrouter.ai/keys", signupUrl: "https://openrouter.ai/models?max_price=0",
  },
  {
    id: "googleAiStudioFree", kind: "apiKey", label: "Google AI Studio (free tier)", billing: "free", driver: "openai-compat", envVar: "GOOGLE_AI_STUDIO_FREE_API_KEY", icon: "google",
    config: { url: "https://generativelanguage.googleapis.com/v1beta/openai", apiKeyEnv: "GOOGLE_AI_STUDIO_FREE_API_KEY", model: "", provider: "" },
    keyTest: { provider: "openaiCompat", url: "https://generativelanguage.googleapis.com/v1beta/openai" }, keyUrl: "https://aistudio.google.com/apikey", signupUrl: "https://aistudio.google.com/",
  },
  {
    id: "groqFree", kind: "apiKey", label: "Groq (free tier)", billing: "free", driver: "openai-compat", envVar: "GROQ_FREE_API_KEY",
    config: { url: "https://api.groq.com/openai/v1", apiKeyEnv: "GROQ_FREE_API_KEY", model: "", provider: "" },
    keyTest: { provider: "openaiCompat", url: "https://api.groq.com/openai/v1" }, keyUrl: "https://console.groq.com/keys", signupUrl: "https://console.groq.com/",
  },
  {
    id: "cerebrasFree", kind: "apiKey", label: "Cerebras (free tier)", billing: "free", driver: "openai-compat", envVar: "CEREBRAS_FREE_API_KEY",
    config: { url: "https://api.cerebras.ai/v1", apiKeyEnv: "CEREBRAS_FREE_API_KEY", model: "", provider: "" },
    keyTest: { provider: "openaiCompat", url: "https://api.cerebras.ai/v1" }, keyUrl: "https://cloud.cerebras.ai/platform/apikeys", signupUrl: "https://cloud.cerebras.ai/",
  },
  {
    id: "nvidiaFree", kind: "apiKey", label: "NVIDIA NIM (free tier)", billing: "free", driver: "openai-compat", envVar: "NVIDIA_FREE_API_KEY",
    config: { url: "https://integrate.api.nvidia.com/v1", apiKeyEnv: "NVIDIA_FREE_API_KEY", model: "", provider: "" },
    keyTest: { provider: "openaiCompat", url: "https://integrate.api.nvidia.com/v1" }, keyUrl: "https://build.nvidia.com/settings/api-keys", signupUrl: "https://build.nvidia.com/",
  },
  // No key, no sign-up: Pollinations' anonymous tier serves one small model
  // (openai-fast, gpt-oss-20b, Añejo). It answered an identical prompt with
  // an identical cached reply when checked (2026-11-22), so prompts may be
  // stored: opt-in only.
  {
    id: "pollinationsFree", kind: "apiKey", label: "Pollinations (no sign-up)", billing: "free", driver: "openai-compat", envVar: "POLLINATIONS_FREE_API_KEY", keyless: true,
    config: { url: "https://text.pollinations.ai/openai", apiKeyEnv: "POLLINATIONS_FREE_API_KEY", key: "anonymous", model: "openai-fast", provider: "" },
    keyUrl: "https://pollinations.ai/",
  },
];

/** An account added as a provider that needs no key (Pollinations). */
export const keylessAccount = (accountId: unknown): boolean => {
  const provider = ACCOUNT_PROVIDERS.find((entry) => entry.id === accountId);
  return provider?.kind === "apiKey" && provider.keyless === true;
};

/** A provider's plan terms: its own `plan` when it names one, else read
 * from `billing` (a sign-in is `signIn`, a subscription key a `flatPlan`). */
export function planTerms(provider: AccountProvider): PlanTerms {
  if (provider.kind === "signIn" || provider.deviceSignIn) return { kind: "signIn" };
  if (provider.plan) return provider.plan;
  if (provider.billing === "subscription") return { kind: "flatPlan" };
  return provider.billing === "free" ? { kind: "free" } : { kind: "perToken" };
}

/** The band an account is in this month. An included-credit plan is a
 * subscription while credit is left (or while Atomic cannot tell); once the
 * credit is used up, an `overage` plan bills per use and so walks with the
 * pay-per-use keys, which opens the one-time notice. A `stops` plan stays a
 * subscription and simply runs out like any other. Other terms keep their
 * plain billing. */
export function billingWithCredit(terms: PlanTerms, creditLeftUsd?: number): Billing {
  switch (terms.kind) {
    case "includedCredit":
      return creditLeftUsd !== undefined && creditLeftUsd <= 0 && terms.afterCredit === "overage" ? "payPerUse" : "subscription";
    case "perToken":
      return "payPerUse";
    case "free":
      return "free";
    default:
      return "subscription";
  }
}

/** Ollama's Team plan includes this much credit each month (Erick,
 * 2026-11-15). Free, Pro and Max differ and are not tracked unless the person
 * enters their own figure. */
export const OLLAMA_TEAM_MONTHLY_CREDIT_USD = 1000;

export function accountProvider(id: unknown): AccountProvider | undefined {
  return ACCOUNT_PROVIDERS.find((provider) => provider.id === id);
}

/** The sign-in provider for a driver: every Claude, Codex, Grok, Antigravity,
 * Kimi or Droid instance is a subscription account, whether or not it was
 * added here. */
export function signInProviderForDriver(driver: string): SignInAccountProvider | undefined {
  return ACCOUNT_PROVIDERS.find((provider): provider is SignInAccountProvider =>
    provider.kind === "signIn" && provider.driver === driver);
}

/** Engines that are paid one way whichever account runs them. Local engines,
 * harnesses that bring their own model, and the Computer are neither. */
export const DRIVER_BILLING: Readonly<Record<string, Billing>> = {
  claudeAgent: "subscription",
  codex: "subscription",
  grokAgent: "subscription",
  kimiAgent: "subscription",
  droidAgent: "subscription",
  cursorAgent: "subscription",
  museCode: "subscription",
  vibeAgent: "subscription",
  antigravityAgent: "subscription",
  geminiAgent: "subscription",
  qwenAgent: "subscription",
  opencodeGo: "subscription",
  ollamaCloud: "subscription",
  grok: "payPerUse",
  mistral: "payPerUse",
  "openai-compat": "payPerUse",
  minimax: "payPerUse",
};

/** An engine added as a provider account is paid like that provider (an
 * Anthropic API account runs the Claude engine but is billed per use). */
export function engineBilling(instance: { driverKind: string; providerAccount?: { provider: string } }): Billing | undefined {
  const account = instance.providerAccount ? accountProvider(instance.providerAccount.provider) : undefined;
  return account?.billing ?? (Object.hasOwn(DRIVER_BILLING, instance.driverKind) ? DRIVER_BILLING[instance.driverKind] : undefined);
}
