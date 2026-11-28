import { describe, expect, it } from "vitest";

import { HERMES_MIN_CONTEXT, ollamaServedWindow, withoutUnderSizedLocalModels } from "./hermes-context-floor.ts";

const show = (byModel: Record<string, unknown>) => (async (url: string | URL, init?: RequestInit) => {
  if (String(url) !== "http://127.0.0.1:11434/api/show") return new Response("not here", { status: 404 });
  const { model } = JSON.parse(String(init?.body)) as { model: string };
  return model in byModel ? Response.json(byModel[model]) : new Response("no such model", { status: 404 });
}) as typeof fetch;

describe("Hermes' 64k context floor", () => {
  it("reads the window the way the engine does: Modelfile num_ctx first, then the model's own length", () => {
    expect(ollamaServedWindow({ parameters: "temperature 0.6\nnum_ctx 65536", model_info: { "qwen3.context_length": 40960 } })).toBe(65536);
    expect(ollamaServedWindow({ parameters: "temperature 0.6", model_info: { "qwen3.context_length": 40960 } })).toBe(40960);
    expect(ollamaServedWindow({ model_info: { "general.architecture": "qwen3" } })).toBeUndefined();
    expect(ollamaServedWindow(null)).toBeUndefined();
  });

  it("leaves out a local Ollama model the engine would refuse, and keeps the rest", async () => {
    const catalog = {
      default: "atomic/auto",
      options: [
        { id: "atomic/auto", label: "Atomic Engine (Auto)" },
        { id: "ollama::qwen3:8b", label: "qwen3:8b (Ollama)", contextWindow: 40960 },
        { id: "ollama::gemma4:latest", label: "gemma4 (Ollama)" },
        { id: "ollama::qwen3:8b-64k", label: "qwen3 64k (Ollama)" },
        { id: "ollama::mystery:1b", label: "mystery (Ollama)" },
        { id: "ollama::gpt-oss:120b-cloud", label: "gpt-oss (Ollama, plan-billed)" },
      ],
    };
    const fetchImpl = show({
      "qwen3:8b": { model_info: { "qwen3.context_length": 40960 } },
      "gemma4:latest": { model_info: { "gemma4.context_length": 131072 } },
      "qwen3:8b-64k": { parameters: "num_ctx 65536", model_info: { "qwen3.context_length": 40960 } },
      "gpt-oss:120b-cloud": { model_info: { "gptoss.context_length": 8192 } },
    });
    const filtered = await withoutUnderSizedLocalModels(catalog, {}, fetchImpl);
    expect(filtered.options.map((option) => option.id)).toEqual([
      "atomic/auto", "ollama::gemma4:latest", "ollama::qwen3:8b-64k",
      // unknown window: the engine judges it; a cloud model is not this machine's
      "ollama::mystery:1b", "ollama::gpt-oss:120b-cloud",
    ]);
    expect(filtered.default).toBe("atomic/auto");
  });

  it("moves the default off a refused model and returns the same catalog when nothing is refused", async () => {
    const fetchImpl = show({ "qwen3:8b": { model_info: { "qwen3.context_length": HERMES_MIN_CONTEXT - 1 } } });
    const refusedDefault = { default: "ollama::qwen3:8b", options: [{ id: "ollama::qwen3:8b", label: "q" }, { id: "nous:x", label: "x" }] };
    expect(await withoutUnderSizedLocalModels(refusedDefault, {}, fetchImpl)).toEqual({ default: "nous:x", options: [{ id: "nous:x", label: "x" }] });
    const fine = { default: "nous:x", options: [{ id: "nous:x", label: "x" }] };
    expect(await withoutUnderSizedLocalModels(fine, {}, fetchImpl)).toBe(fine);
  });
});
