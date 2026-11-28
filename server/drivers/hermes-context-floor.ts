// Hermes, and Atomic Engine built on it, refuses a model whose context
// window is under 64,000 tokens (agent/agent_init.py _enforce_minimum_context
// in the engine). A local Ollama model such as qwen3:8b (40,960) was still
// listed in their pickers, so a bot pinned to it hit the refusal on every
// turn and ran on the engine's default instead (Erick, 2026-11-22). Their
// catalogs leave such a model out, measured the way the engine measures it.
import { isOllamaCloudModel } from "../../shared/local-models.ts";
import type { ModelCatalog } from "../contracts.ts";
import { anthropicBaseUrl, decodeInjectId, hostApiKey, localHost, type LocalHost } from "./local-inject.ts";

/** The engine's MINIMUM_CONTEXT_LENGTH (agent/model_metadata.py). */
export const HERMES_MIN_CONTEXT = 64_000;

const OLLAMA_HOSTS = new Set(["ollama", "local_ollama"]);

/** The window Ollama serves a model at, from its /api/show payload, read as
 * the engine reads it for a local server: the Modelfile's num_ctx, else the
 * model's own context_length. */
export function ollamaServedWindow(show: unknown): number | undefined {
  if (!show || typeof show !== "object") return undefined;
  const { parameters, model_info: info } = show as { parameters?: unknown; model_info?: unknown };
  if (typeof parameters === "string") {
    for (const line of parameters.split("\n")) {
      const parts = line.trim().split(/\s+/);
      const value = Number(parts.at(-1));
      if (parts[0] === "num_ctx" && Number.isInteger(value) && value > 0) return value;
    }
  }
  if (info && typeof info === "object") {
    for (const [key, value] of Object.entries(info)) {
      if (key.endsWith("context_length") && typeof value === "number" && value > 0) return value;
    }
  }
  return undefined;
}

async function ollamaShow(host: LocalHost, model: string, env: Record<string, string | undefined>, fetchImpl: typeof fetch): Promise<unknown> {
  try {
    const response = await fetchImpl(`${anthropicBaseUrl(host)}/api/show`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${hostApiKey(host, env)}` },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(1500),
    });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

/** The window Hermes would see for a catalog row, when Atomic can tell: an
 * Ollama model's /api/show (/api/ps's figure is only what is loaded now, and
 * the engine asks Ollama for the larger window itself). */
async function hermesWindow(id: string, env: Record<string, string | undefined>, fetchImpl: typeof fetch): Promise<number | undefined> {
  const inject = decodeInjectId(id);
  const host = inject ? localHost(inject.host) : undefined;
  if (!inject || !host || !OLLAMA_HOSTS.has(host.id) || isOllamaCloudModel(inject.model)) return undefined;
  return ollamaServedWindow(await ollamaShow(host, inject.model, env, fetchImpl));
}

/** A Hermes-family catalog without the local models the engine would refuse.
 * A window Atomic cannot read keeps the row: the engine is the judge then. */
export async function withoutUnderSizedLocalModels(
  catalog: ModelCatalog,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<ModelCatalog> {
  const windows = await Promise.all(catalog.options.map((option) => hermesWindow(option.id, env, fetchImpl)));
  const options = catalog.options.filter((_, index) => (windows[index] ?? HERMES_MIN_CONTEXT) >= HERMES_MIN_CONTEXT);
  if (options.length === catalog.options.length) return catalog;
  const kept = new Set(options.map((option) => option.id));
  return { default: kept.has(catalog.default) ? catalog.default : (options[0]?.id ?? ""), options };
}
