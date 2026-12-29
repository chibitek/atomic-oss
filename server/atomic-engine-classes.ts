// Class Auto inside Atomic Engine (docs/chibitek/engine-tiers.md, "Atomic
// Engine picks by class"). Atomic grades every model it can run (Mezcal,
// Plata, Reposado, Añejo; server/model-levels). When Atomic starts the
// engine, each managed account's model is that account's best model in the
// class asked for, else the nearest class in Atomic's failover order
// (failoverClassOrder: the classes below, then above). Accounts are then
// ordered by that class, so the engine's own fallback chain walks the asked
// class across every subscription before it drops a class, as Atomic's
// ladders do. Within a class the kind order (Claude, ChatGPT, plan keys) and
// the order the person added accounts hold.
import type { ModelClass } from "../shared/engine-tiers.ts";
import type { ClassedModel } from "./ladder-order.ts";

/** The Atomic driver whose graded runs name a model for each engine
 * provider. Only providers whose Atomic driver runs nothing else: an
 * OpenAI-compatible key (Qwen, Z.ai, Nous) shares `openai-compat` runs with
 * other hosts, so it keeps its plan's own model. */
const PROVIDER_DRIVER: Readonly<Record<string, string>> = {
  anthropic: "claudeAgent",
  "openai-codex": "codex",
  "ollama-cloud": "ollamaCloud",
  minimax: "minimax",
};

export interface ClassPick {
  model: string;
  modelClass: ModelClass;
}

/** Ollama's `:cloud` tag is how a local daemon proxies a cloud model; the
 * engine talks to ollama.com directly, where the model has no tag. */
const engineModelId = (provider: string, model: string) => provider === "ollama-cloud" ? model.replace(/:cloud$/i, "") : model;

/** A ChatGPT (Codex) sign-in can only run OpenAI's own models. A Codex run
 * graded under an Ollama ':cloud' tag ('codex --oss' against an Ollama
 * daemon, e.g. kimi-k3:cloud) is not one of them: ChatGPT rejects it with
 * "model is not supported when using Codex with a ChatGPT account". */
export const isOllamaCloudTag = (model: string) => /:cloud$/i.test(model.trim());
export const runnableOnProvider = (provider: string, model: string) => provider !== "openai-codex" || !isOllamaCloudTag(model);

/** The account's model in the first class of `order` that has one for its
 * provider, from `models` in ladder order (best first in each class). */
export function classPick(provider: string, models: readonly ClassedModel[], order: readonly ModelClass[]): ClassPick | undefined {
  const driverKind = PROVIDER_DRIVER[provider];
  if (!driverKind) return undefined;
  for (const modelClass of order) {
    for (const graded of models) {
      if (graded.modelClass !== modelClass) continue;
      const run = graded.runs.find((candidate) => candidate.driverKind === driverKind && runnableOnProvider(provider, candidate.model));
      if (run) return { model: engineModelId(provider, run.model), modelClass };
    }
  }
  return undefined;
}
