// Ollama Cloud (ollama.com) through its OpenAI-compatible API. A dedicated
// driver rather than a second openai-compat instance: every openai-compat
// instance inherits the workspace OpenRouter key, URL and model, and this
// engine must never send that key to ollama.com. The local Ollama server
// (127.0.0.1:11434) is a separate path, detected by local-inject.ts.
import { z } from "zod";
import type { ModelCatalog, ProviderDriver } from "../contracts.ts";
import { createOpenAIChatRuntime } from "./openai-chat.ts";

export const OLLAMA_CLOUD_DRIVER_KIND = "ollamaCloud";
export const OLLAMA_CLOUD_URL = "https://ollama.com/v1";
/** Preferred default when the live catalog lists it; otherwise the first row. */
export const OLLAMA_CLOUD_PREFERRED_MODEL = "kimi-k3";
const DEFAULT_MODELS: ModelCatalog = {
  default: OLLAMA_CLOUD_PREFERRED_MODEL,
  options: [{ id: OLLAMA_CLOUD_PREFERRED_MODEL, label: OLLAMA_CLOUD_PREFERRED_MODEL }],
};

const configSchema = z.object({
  url: z.string().trim().url().default(OLLAMA_CLOUD_URL),
  model: z.string().trim().min(1).optional(),
  tools: z.boolean().optional(),
});
type OllamaCloudConfig = z.output<typeof configSchema>;

function decodeConfig(raw: unknown): OllamaCloudConfig {
  const config = configSchema.parse(raw ?? {});
  config.url = config.url.replace(/\/+$/, "");
  const url = new URL(config.url);
  if (url.protocol !== "https:" && !(url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
    throw new Error("Ollama Cloud requires HTTPS, except for a local test endpoint.");
  }
  return config;
}

const modelRow = z.object({ id: z.string().trim().min(1) });

/** OpenAI-shaped `{ data: [{ id }] }` (or a bare array) to picker options,
 * de-duplicated, with the configured model kept first when it is unlisted. */
export function ollamaCloudCatalog(body: unknown, configuredModel?: string): ModelCatalog | null {
  const record = body && typeof body === "object" && !Array.isArray(body) ? body as { data?: unknown } : null;
  const rows = Array.isArray(body) ? body : Array.isArray(record?.data) ? record.data : [];
  const options: ModelCatalog["options"] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const parsed = modelRow.safeParse(row);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    seen.add(parsed.data.id);
    options.push({ id: parsed.data.id, label: parsed.data.id });
  }
  if (!options.length) return null;
  if (configuredModel && !seen.has(configuredModel)) options.unshift({ id: configuredModel, label: configuredModel });
  const fallback = seen.has(OLLAMA_CLOUD_PREFERRED_MODEL) ? OLLAMA_CLOUD_PREFERRED_MODEL : options[0].id;
  return { default: configuredModel ?? fallback, options };
}

/** Points at the key field on the engine's own card, never at an env var. */
export const OLLAMA_CLOUD_NO_KEY = "No Ollama API key yet. Paste one in Settings > AI & accounts > Subscriptions, in the key field on the Ollama Cloud card.";

export const OllamaCloudDriver: ProviderDriver<OllamaCloudConfig> = {
  driverKind: OLLAMA_CLOUD_DRIVER_KIND,
  metadata: { displayName: "Ollama Cloud", supportsMultipleInstances: true, access: "api" },
  models: DEFAULT_MODELS,
  install: {
    docsUrl: "https://ollama.com/settings/keys",
    key: { config: "ollamaCloud", url: "https://ollama.com/settings/keys" },
  },
  decodeConfig,
  defaultConfig: () => decodeConfig({}),
  async create(input) {
    const { config } = input;
    const apiKey = (input.environment.OLLAMA_API_KEY ?? process.env.OLLAMA_API_KEY ?? "").trim();
    let catalog: ModelCatalog = config.model
      ? { default: config.model, options: [{ id: config.model, label: config.model }] }
      : DEFAULT_MODELS;
    const refreshModels = async () => {
      if (!apiKey) return;
      try {
        const response = await fetch(`${config.url}/models`, {
          headers: { authorization: `Bearer ${apiKey}` },
          redirect: "error",
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) return;
        const next = ollamaCloudCatalog(await response.json(), config.model);
        if (next) catalog = next;
      } catch {
        // A failed refresh keeps the last usable catalog.
      }
    };
    if (apiKey) void refreshModels();
    return createOpenAIChatRuntime({
      input, driverKind: OLLAMA_CLOUD_DRIVER_KIND, apiKey, apiUrl: config.url,
      tools: config.tools, computerUse: true, models: () => catalog, refreshModels,
      requestBody: (model, messages, stream) => ({
        model, messages, stream,
        stream_options: stream ? { include_usage: true } : undefined,
      }),
      httpErrorLabel: "Ollama Cloud",
      missingKeyError: OLLAMA_CLOUD_NO_KEY,
      unavailableReason: OLLAMA_CLOUD_NO_KEY,
      timeoutMs: 180_000, reasoning: true, billing: "metered", includeUsageInCompleted: true,
      nativeLog: {
        source: "ollama-cloud.chat.completions",
        outgoing: (_turn, messages, model) => ({ model, messageCount: messages.length }),
        incoming: ({ text, reasoning, usage }) => ({ textLength: text.length, reasoningLength: reasoning.length, usage }),
      },
    });
  },
};
