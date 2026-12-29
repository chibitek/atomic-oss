// Transcript-replay driver for Ollama Cloud (the Atomic default), Groq, Together,
// llama.cpp, and other endpoints that speak the OpenAI chat-completions contract.
import type { ModelCatalog, ProviderDriver } from "../contracts.ts";
import { OLLAMA_CLOUD_PREFERRED_MODEL, OLLAMA_CLOUD_URL } from "./ollama-cloud.ts";
import { createOpenAIChatRuntime } from "./openai-chat.ts";
import { openAiTeamHeaders } from "../provider-key-check.ts";
import { COPILOT_HEADERS, copilotSessionCache, fetchCopilotModels } from "./github-copilot.ts";
import { gcloudTokenCache } from "./gcloud-token.ts";

const DRIVER_KIND = "openai-compat";
export const DEFAULT_IDLE_TIMEOUT_MS = 180_000;
const idleTimeoutMs = () => {
  const raw = process.env.OPENMAUS_OPENAI_COMPAT_IDLE_TIMEOUT_MS;
  if (!raw) return DEFAULT_IDLE_TIMEOUT_MS;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1_000 && value <= 2_147_483_647 ? value : DEFAULT_IDLE_TIMEOUT_MS;
};
const DEFAULT_MODELS: ModelCatalog = {
  default: OLLAMA_CLOUD_PREFERRED_MODEL,
  options: [{ id: OLLAMA_CLOUD_PREFERRED_MODEL, label: `${OLLAMA_CLOUD_PREFERRED_MODEL} (Ollama)`, custom: true }],
};

export interface OpenAICompatConfig {
  tools?: boolean;
  url: string;
  apiKeyEnv: string;
  key?: string;
  model?: string;
  provider?: string;
  managedModels?: string[];
  organization?: string;
  project?: string;
  /** "free": list only models that cost nothing (OpenRouter's `:free` ids
   * and its free router), so a free-tier account never spends credit. */
  modelFilter?: "free";
  /** "githubCopilot": the key is a GitHub token traded per request for a
   * Copilot token (./github-copilot.ts). */
  auth?: "githubCopilot" | "gcloud";
}

/** OpenRouter's free models: `:free` ids and the `openrouter/free` router. */
export function isFreeOpenRouterModel(id: string): boolean {
  return id.endsWith(":free") || id === "openrouter/free";
}

/** Ids of models that do not hold a conversation: embeddings, speech, images,
 * safety filters, code completion. Some providers list these first. */
const NOT_CHAT = /embed|retriev|rerank|whisper|tts|speech|transcri|translate|imagen|image|veo-|lyria|aqa|clip|guard|safety|detect|gliner|starcoder|calibration|decider/i;

/** The model an account runs when nobody set one: OpenRouter's own free
 * router when it is listed, else the first that can hold a conversation. */
export function listedDefault(ids: readonly string[]): string {
  return ids.find((id) => id === "openrouter/free") ?? ids.find((id) => !NOT_CHAT.test(id)) ?? ids[0]!;
}


function isOpenRouterUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
}

function decodeConfig(raw: unknown): OpenAICompatConfig {
  const config = (raw ?? {}) as Record<string, unknown>;
  if (config.tools !== undefined && typeof config.tools !== "boolean") throw new Error("tools must be a boolean");
  if (config.managedModels !== undefined && (!Array.isArray(config.managedModels) || !config.managedModels.length || config.managedModels.some(model => typeof model !== "string" || !model.trim()))) throw new Error("Invalid managed models.");
  const envUrl = process.env.OPENAI_COMPAT_URL;
  return {
    ...(config.tools !== undefined ? { tools: config.tools as boolean } : {}),
    ...(config.managedModels ? { managedModels: config.managedModels as string[] } : {}),
    url: (typeof config.url === "string" && config.url ? config.url : envUrl || OLLAMA_CLOUD_URL)
      .replace(/\/+$/, ""),
    apiKeyEnv: typeof config.apiKeyEnv === "string" && config.apiKeyEnv
      ? config.apiKeyEnv
      : "OLLAMA_API_KEY",
    key: typeof config.key === "string" && config.key ? config.key : undefined,
    model: typeof config.model === "string" && config.model
      ? config.model
      : process.env.OPENAI_COMPAT_MODEL || undefined,
    // An explicit empty override disables inherited routing for an isolated
    // connection (CLI setup uses this). Absent still inherits the global pin.
    provider: typeof config.provider === "string"
      ? config.provider || undefined
      : process.env.OPENAI_COMPAT_PROVIDER || undefined,
    ...(typeof config.organization === "string" && config.organization ? { organization: config.organization } : {}),
    // Accounts added as "OpenRouter (free models)" before the filter existed
    // are known by their key's variable.
    ...(config.modelFilter === "free" || config.apiKeyEnv === "OPENROUTER_FREE_API_KEY" ? { modelFilter: "free" as const } : {}),
    ...(config.auth === "githubCopilot" || config.auth === "gcloud" ? { auth: config.auth } : {}),
    ...(typeof config.project === "string" && config.project ? { project: config.project } : {}),
  };
}

/** Points at the key field on the engine's own card, never at an env var. */
export const OPENAI_COMPAT_NO_KEY = "No API key yet. Paste one in Settings > AI & accounts > API keys, in the key field on this engine's card.";

export const OpenAICompatDriver: ProviderDriver<OpenAICompatConfig> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "OpenAI-compatible (Ollama by default)",
    supportsMultipleInstances: true,
    access: "custom",
  },
  models: DEFAULT_MODELS,
  // Nothing to install: the card shows a key field and a Get a key link.
  // `command` and `signInCommand` stay absent, since a sentence is not a
  // command (shared/engine-commands.ts).
  install: {
    docsUrl: "https://ollama.com/settings/keys",
    key: { config: "openaiCompat", url: "https://ollama.com/settings/keys" },
  },
  decodeConfig,
  defaultConfig: () => decodeConfig({}),

  async create(input) {
    const { config } = input;
    const apiKey =
      config.key ??
      input.environment[config.apiKeyEnv] ??
      input.environment.OPENAI_COMPAT_API_KEY ??
      process.env[config.apiKeyEnv] ??
      process.env.OPENAI_COMPAT_API_KEY ??
      "";
    // An instance's own ids win; the workspace connection's come next.
    const teamHeaders = openAiTeamHeaders({
      organization: config.organization ?? input.environment.OPENAI_COMPAT_ORGANIZATION ?? process.env.OPENAI_COMPAT_ORGANIZATION,
      project: config.project ?? input.environment.OPENAI_COMPAT_PROJECT ?? process.env.OPENAI_COMPAT_PROJECT,
    });
    let catalog: ModelCatalog = config.managedModels
      ? { default: config.managedModels[0], options: config.managedModels.map(id => ({ id, label: id })) }
      : config.model
      ? {
          default: config.model,
          options: DEFAULT_MODELS.options.some((model) => model.id === config.model)
            ? DEFAULT_MODELS.options
            : [{ id: config.model, label: config.model, custom: true }, ...DEFAULT_MODELS.options],
        }
      : DEFAULT_MODELS;

    const copilot = config.auth === "githubCopilot" && apiKey ? copilotSessionCache(apiKey) : undefined;
    // Vertex AI: the token comes from the person's own gcloud sign-in.
    const gcloud = config.auth === "gcloud" ? gcloudTokenCache() : undefined;
    const useOptions = (options: ModelCatalog["options"]) => {
      if (!options.length) return;
      if (config.model && !options.some((model) => model.id === config.model)) {
        options.unshift({ id: config.model, label: config.model, custom: true });
      }
      catalog = { default: config.model || listedDefault(options.map((option) => option.id)), options };
    };
    const fetchModels = async () => {
      if (config.managedModels || gcloud) return;
      if (!apiKey) return;
      if (copilot) {
        try { useOptions(await fetchCopilotModels(await copilot())); } catch { /* the turn reports a sign-in problem */ }
        return;
      }
      try {
        const response = await fetch(`${config.url}/models`, {
          headers: { ...teamHeaders, authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) return;
        const json = await response.json() as { data?: Array<{ id?: unknown; name?: unknown }> } | Array<{ id?: unknown; name?: unknown }>;
        const rows = Array.isArray(json) ? json : Array.isArray(json.data) ? json.data : [];
        const seen = new Set<string>();
        const options: ModelCatalog["options"] = [];
        for (const row of rows) {
          const id = typeof row.id === "string" ? row.id : "";
          if (!id || seen.has(id)) continue;
          if (config.modelFilter === "free" && !isFreeOpenRouterModel(id)) continue;
          seen.add(id);
          options.push({
            id,
            label: typeof row.name === "string" && row.name.trim() ? row.name : id,
            custom: true,
          });
        }
        useOptions(options);
      } catch {
        // Catalog refresh is opportunistic; keep the seeded options.
      }
    };
    if (apiKey) void fetchModels();

    return createOpenAIChatRuntime({
      input,
      driverKind: DRIVER_KIND,
      apiKey,
      apiUrl: config.url,
      extraHeaders: teamHeaders,
      ...(copilot ? {
        authorize: async () => {
          const session = await copilot();
          return { apiKey: session.token, apiUrl: session.apiUrl, headers: { ...COPILOT_HEADERS } };
        },
      } : gcloud ? { authorize: async () => ({ apiKey: await gcloud() }) } : {}),
      tools: config.tools,
      computerUse: true,
      models: () => catalog,
      refreshModels: fetchModels,
      requestBody: (model, messages, stream) => ({
        model,
        messages,
        stream,
        stream_options: stream ? { include_usage: true } : undefined,
        ...(config.provider && isOpenRouterUrl(config.url)
          ? { provider: { order: [config.provider], allow_fallbacks: false } }
          : {}),
        // OpenRouter then reports each request's price, which the ledger and
        // the monthly spend limit use instead of an estimate.
        ...(isOpenRouterUrl(config.url) ? { usage: { include: true } } : {}),
      }),
      httpErrorLabel: "upstream",
      missingKeyError: OPENAI_COMPAT_NO_KEY,
      unavailableReason: OPENAI_COMPAT_NO_KEY,
      timeoutMs: idleTimeoutMs(),
      reasoning: true,
      // A Copilot plan is a subscription, not metered by the token.
      ...(copilot ? {} : { billing: "metered" as const }),
      includeUsageInCompleted: true,
      nativeLog: {
        source: "openai-compat.chat.completions",
        outgoing: (_turn, messages, model) => ({ model, messageCount: messages.length }),
        incoming: ({ text, reasoning, usage }) => ({
          textLength: text.length,
          reasoningLength: reasoning.length,
          usage,
        }),
      },
    });
  },
};
