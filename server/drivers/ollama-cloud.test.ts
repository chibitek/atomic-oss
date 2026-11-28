import { afterEach, describe, expect, it, vi } from "vitest";
import { recordEvents } from "../testing/events.ts";
import { OllamaCloudDriver, ollamaCloudCatalog } from "./ollama-cloud.ts";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const create = (config = {}, environment: Record<string, string> = { OLLAMA_API_KEY: "fixture-ollama-key" }) =>
  OllamaCloudDriver.create({
    instanceId: "ollamaCloud", displayName: "Ollama Cloud", enabled: true,
    config: OllamaCloudDriver.decodeConfig(config), environment,
  });

describe("Ollama Cloud provider", () => {
  it("defaults to the ollama.com OpenAI-compatible endpoint and refuses non-TLS remotes", () => {
    expect(OllamaCloudDriver.defaultConfig().url).toBe("https://ollama.com/v1");
    expect(() => OllamaCloudDriver.decodeConfig({ url: "http://ollama.com/v1" })).toThrow("HTTPS");
    expect(() => OllamaCloudDriver.decodeConfig({ tools: "yes" })).toThrow();
    expect(OllamaCloudDriver.decodeConfig({ url: "http://127.0.0.1:1234/v1/" }).url).toBe("http://127.0.0.1:1234/v1");
  });

  it("is unavailable without a key and never contacts the provider", async () => {
    vi.stubEnv("OLLAMA_API_KEY", "");
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    // A workspace OpenRouter key riding along must not stand in for an Ollama key.
    const instance = await create({}, { OPENAI_COMPAT_API_KEY: "fixture-openrouter-key" });
    expect(await instance.snapshot()).toMatchObject({ state: "unavailable", reason: expect.stringContaining("Ollama API key") });
    await instance.refreshModels?.();
    expect(fetcher).not.toHaveBeenCalled();
    await instance.dispose();
  });

  it("is available with a saved key, and falls back to OLLAMA_API_KEY from the environment", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [] })));
    const saved = await create();
    expect(await saved.snapshot()).toMatchObject({ state: "available" });
    await saved.dispose();
    vi.stubEnv("OLLAMA_API_KEY", "fixture-env-key");
    const fromEnv = await create({}, {});
    expect(await fromEnv.snapshot()).toMatchObject({ state: "available" });
    await fromEnv.dispose();
  });

  it("lists models from GET /v1/models with the key and prefers kimi-k3", async () => {
    const fetcher = vi.fn(async () => Response.json({ object: "list", data: [
      { id: "glm-5.3", object: "model" }, { id: "gpt-oss:120b" }, { id: "kimi-k3" },
      { id: "qwen3.5:397b" }, { id: "glm-5.3" }, { id: "" }, null, { id: 7 },
    ] }));
    vi.stubGlobal("fetch", fetcher);
    const instance = await create();
    await instance.refreshModels?.();
    expect(instance.models.default).toBe("kimi-k3");
    expect(instance.models.options).toEqual([
      { id: "glm-5.3", label: "glm-5.3" },
      { id: "gpt-oss:120b", label: "gpt-oss:120b" },
      { id: "kimi-k3", label: "kimi-k3" },
      { id: "qwen3.5:397b", label: "qwen3.5:397b" },
    ]);
    expect(fetcher.mock.calls[0]).toMatchObject(["https://ollama.com/v1/models", {
      headers: { authorization: "Bearer fixture-ollama-key" }, redirect: "error",
    }]);
    await instance.dispose();
  });

  it("defaults to the first listed model without kimi-k3, and keeps a configured model", () => {
    expect(ollamaCloudCatalog({ data: [{ id: "gpt-oss:120b" }, { id: "glm-5.3" }] })?.default).toBe("gpt-oss:120b");
    expect(ollamaCloudCatalog([{ id: "glm-5.3" }], "private-model")).toEqual({
      default: "private-model",
      options: [{ id: "private-model", label: "private-model" }, { id: "glm-5.3", label: "glm-5.3" }],
    });
    expect(ollamaCloudCatalog({ error: "unauthorized" })).toBeNull();
  });

  it("chats through /v1/chat/completions with the Ollama key and reports usage", async () => {
    let request: { url: string; init?: RequestInit } | undefined;
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (String(url).endsWith("/models")) return Response.json({ data: [{ id: "kimi-k3" }] });
      request = { url: String(url), init };
      return new Response('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n' +
        'data: {"choices":[{"delta":{"content":" there"},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":2}}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } });
    }));
    const instance = await create();
    const recorder = recordEvents(instance.adapter);
    await instance.adapter.sendTurn({ threadId: "chat", text: "hello" });
    const completed = await recorder.until((event) => event.type === "turn.completed");
    expect(completed).toMatchObject({ ok: true, usage: { input: 9, output: 2 } });
    expect(request?.url).toBe("https://ollama.com/v1/chat/completions");
    expect(new Headers(request?.init?.headers).get("authorization")).toBe("Bearer fixture-ollama-key");
    expect(JSON.parse(String(request?.init?.body))).toMatchObject({ model: "kimi-k3", stream: true,
      messages: [{ role: "user", content: "hello" }] });
    recorder.stop(); await instance.dispose();
  });
});
