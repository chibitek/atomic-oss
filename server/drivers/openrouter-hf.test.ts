// OpenRouter (pay per use and free models) and Hugging Face Inference
// Providers on the OpenAI-compatible engine, against test doubles of their
// endpoints.
import { afterEach, describe, expect, it, vi } from "vitest";

import { accountProvider } from "../../shared/provider-accounts.ts";
import { recordEvents } from "../testing/events.ts";
import { OpenAICompatDriver, isFreeOpenRouterModel } from "./openai-compat.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const preset = (id: string) => {
  const provider = accountProvider(id);
  if (provider?.kind !== "apiKey") throw new Error(`no API-key provider ${id}`);
  return provider;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("provider presets", () => {
  it("OpenRouter is pay per use, its free models a free account, Hugging Face pay per use, Copilot a subscription", () => {
    expect(preset("openrouter")).toMatchObject({ billing: "payPerUse", driver: "openai-compat", config: { url: "https://openrouter.ai/api/v1", model: "openrouter/auto" } });
    expect(preset("openrouterFree")).toMatchObject({ billing: "free", config: { model: "openrouter/free", modelFilter: "free" } });
    expect(preset("huggingface")).toMatchObject({ billing: "payPerUse", envVar: "HF_TOKEN", config: { url: "https://router.huggingface.co/v1" }, keyTest: { provider: "huggingface" } });
    expect(preset("githubCopilot")).toMatchObject({ billing: "subscription", deviceSignIn: "githubCopilot", config: { auth: "githubCopilot" } });
  });

  it("knows OpenRouter's free models", () => {
    expect(isFreeOpenRouterModel("nvidia/nemotron-3.5-lightning:free")).toBe(true);
    expect(isFreeOpenRouterModel("openrouter/free")).toBe(true);
    expect(isFreeOpenRouterModel("openrouter/auto")).toBe(false);
    expect(isFreeOpenRouterModel("anthropic/claude-opus-5")).toBe(false);
  });
});

describe("OpenRouter", () => {
  const catalog = { data: [
    { id: "anthropic/claude-opus-5", name: "Claude Opus 5" },
    { id: "nvidia/nemotron-3.5-lightning:free", name: "Nemotron Lightning (free)" },
    { id: "openrouter/free", name: "Free Models Router" },
  ] };

  it("a free-models account lists only free models, so the free band can never spend credit", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(catalog)));
    const inst = await OpenAICompatDriver.create({ instanceId: "orf", displayName: "OpenRouter free", enabled: true,
      config: preset("openrouterFree").config as never, environment: { OPENROUTER_FREE_API_KEY: "sk-or-fixture" } });
    try {
      await inst.refreshModels?.();
      expect(inst.models.default).toBe("openrouter/free");
      expect(inst.models.options.map((option) => option.id)).toEqual(["nvidia/nemotron-3.5-lightning:free", "openrouter/free"]);
    } finally { await inst.dispose(); }
  });

  it("an older free-models account, added before the filter, is filtered too", () => {
    expect(OpenAICompatDriver.decodeConfig({ url: "https://openrouter.ai/api/v1", apiKeyEnv: "OPENROUTER_FREE_API_KEY", model: "" }).modelFilter).toBe("free");
    expect(OpenAICompatDriver.decodeConfig({ url: "https://openrouter.ai/api/v1", apiKeyEnv: "OPENROUTER_API_KEY" }).modelFilter).toBeUndefined();
  });

  it("asks OpenRouter for each request's cost and reports it as the turn's cost", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/models")) return json(catalog);
      bodies.push(JSON.parse(String(init?.body)));
      return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\ndata: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20,"cost":0.0042}}\ndata: [DONE]\n',
        { status: 200, headers: { "content-type": "text/event-stream" } });
    }));
    const inst = await OpenAICompatDriver.create({ instanceId: "or", displayName: "OpenRouter", enabled: true,
      config: preset("openrouter").config as never, environment: { OPENROUTER_API_KEY: "sk-or-fixture" } });
    try {
      const recorder = recordEvents(inst.adapter);
      await inst.adapter.sendTurn({ threadId: "t", text: "hello", model: "anthropic/claude-opus-5" });
      const completed = await recorder.until((event) => event.type === "turn.completed");
      expect(bodies[0]).toMatchObject({ model: "anthropic/claude-opus-5", usage: { include: true } });
      expect(completed).toMatchObject({ ok: true, cost: 0.0042, usage: { input: 100, output: 20 } });
    } finally { await inst.dispose(); }
  });
});

describe("Hugging Face Inference Providers", () => {
  it("chats on the router with the Hugging Face token and leaves cost to the ledger's estimate", async () => {
    const chats: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/models")) return json({ object: "list", data: [{ id: "openai/gpt-oss-120b" }, { id: "Qwen/Qwen3.5-Coder" }] });
      chats.push({ url, auth: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) });
      return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\ndata: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":1}}\ndata: [DONE]\n',
        { status: 200, headers: { "content-type": "text/event-stream" } });
    }));
    const inst = await OpenAICompatDriver.create({ instanceId: "hf", displayName: "Hugging Face", enabled: true,
      config: preset("huggingface").config as never, environment: { HF_TOKEN: "hf_fixture" } });
    try {
      await inst.refreshModels?.();
      expect(inst.models.default).toBe("openai/gpt-oss-120b");
      const recorder = recordEvents(inst.adapter);
      await inst.adapter.sendTurn({ threadId: "t", text: "hello", model: "Qwen/Qwen3.5-Coder" });
      const completed = await recorder.until((event) => event.type === "turn.completed");
      expect(chats[0]).toMatchObject({ url: "https://router.huggingface.co/v1/chat/completions", auth: "Bearer hf_fixture" });
      expect(chats[0]!.body.usage).toBeUndefined();
      expect(completed).toMatchObject({ ok: true, cost: null });
    } finally { await inst.dispose(); }
  });
});
