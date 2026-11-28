// OMB_TEST_LOCAL_HOSTS: the tests-only override that points a local host at
// a fake server and stops every other host from being probed, so an
// end-to-end test never reads this machine's real Ollama or LM Studio.
import { afterEach, describe, expect, it, vi } from "vitest";

const load = async (value: string | undefined) => {
  vi.resetModules();
  if (value === undefined) delete process.env.OMB_TEST_LOCAL_HOSTS;
  else process.env.OMB_TEST_LOCAL_HOSTS = value;
  return import("./local-inject.ts");
};

afterEach(() => {
  delete process.env.OMB_TEST_LOCAL_HOSTS;
  vi.resetModules();
});

describe("OMB_TEST_LOCAL_HOSTS", () => {
  it("leaves every host as listed when unset", async () => {
    const { LOCAL_HOSTS, probedLocalHost } = await load(undefined);
    expect(LOCAL_HOSTS.find((host) => host.id === "ollama")?.baseUrl).toBe("http://127.0.0.1:11434/v1");
    expect(probedLocalHost("lmstudio")?.baseUrl).toBe("http://127.0.0.1:1234/v1");
  });

  it("points Ollama (both of its ids) at the fake and probes nothing else", async () => {
    const { LOCAL_HOSTS, localHost, probedLocalHost, probeLocalInjects } = await load(JSON.stringify({ ollama: "http://127.0.0.1:40123/v1" }));
    expect(localHost("ollama")?.baseUrl).toBe("http://127.0.0.1:40123/v1");
    expect(localHost("local_ollama")?.baseUrl).toBe("http://127.0.0.1:40123/v1");
    expect(LOCAL_HOSTS.find((host) => host.id === "lmstudio")?.baseUrl).toBe("http://127.0.0.1:1234/v1");
    expect(probedLocalHost("lmstudio")).toBeUndefined();
    const asked: string[] = [];
    const models = await probeLocalInjects({}, (async (url: string | URL) => {
      asked.push(String(url));
      return String(url).endsWith("/v1/models") ? Response.json({ data: [{ id: "qwen3:8b" }] }) : Response.json({ models: [] });
    }) as typeof fetch);
    expect(new Set(asked.map((url) => new URL(url).origin))).toEqual(new Set(["http://127.0.0.1:40123"]));
    expect(models.map((model) => model.id)).toEqual(["ollama::qwen3:8b"]);
  });

  it("lists a signed-in Ollama's cloud tags, labelled as billed to its plan", async () => {
    const { probeLocalInjects } = await load(JSON.stringify({ ollama: "http://127.0.0.1:40123/v1" }));
    const models = await probeLocalInjects({}, (async (url: string | URL) =>
      String(url).endsWith("/v1/models") ? Response.json({ data: [{ id: "qwen3:8b" }, { id: "glm-5.3:cloud" }] }) : Response.json({ models: [] })) as typeof fetch);
    expect(models.map((model) => [model.id, model.label])).toEqual([
      ["ollama::qwen3:8b", "qwen3:8b (Ollama)"],
      ["ollama::glm-5.3:cloud", "glm-5.3:cloud (Ollama, plan-billed)"],
    ]);
  });

  it("ignores anything but a loopback address", async () => {
    const { localHost, probedLocalHost } = await load(JSON.stringify({ ollama: "http://example.com:11434/v1" }));
    expect(localHost("ollama")?.baseUrl).toBe("http://127.0.0.1:11434/v1");
    // Named but refused: nothing is probed at all.
    expect(probedLocalHost("ollama")).toBeUndefined();
  });
});
