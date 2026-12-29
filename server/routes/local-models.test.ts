// /api/local-models over a real HTTP server, against a stubbed Ollama HTTP
// server on another port: listing, streamed pulls, cancel, delete and the
// refusals when Ollama is not running.
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { json, readBody } from "../harness/http.ts";
import { LocalModelSettings } from "../local-model-settings.ts";
import { requiredScope } from "../request-auth.ts";
import { createLocalModelRoutes, installedModelsFromTags, localModelUsage, type LocalModelBot, type LocalModelEngine } from "./local-models.ts";
import { dispatchRoutes } from "./table.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => { server.closeAllConnections(); server.close(done); })));
});

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const TAGS = {
  models: [
    { name: "qwen3:8b", model: "qwen3:8b", modified_at: "2026-09-20T10:00:00Z", size: 5_200_000_000, details: { family: "qwen3", parameter_size: "8.2B", quantization_level: "Q4_K_M" } },
    { name: "gpt-oss:120b-cloud", model: "gpt-oss:120b-cloud", modified_at: "2026-09-21T10:00:00Z", size: 384, remote_host: "https://ollama.com:443", details: { family: "gptoss", parameter_size: "116.8B", quantization_level: "MXFP4" } },
  ],
};

interface FakeOllama {
  url: string;
  pulls: string[];
  deletes: string[];
  pullClosed: Promise<void>;
}

/** A stand-in for Ollama's HTTP API. `slowPull` keeps the pull open after one layer until the client goes away. */
async function fakeOllama(options: { slowPull?: boolean; pullError?: string } = {}): Promise<FakeOllama> {
  const pulls: string[] = [];
  const deletes: string[] = [];
  let closed!: () => void;
  const pullClosed = new Promise<void>((done) => { closed = done; });
  const url = await listen(async (req, res) => {
    if (req.url === "/api/version") return json(res, 200, { version: "0.12.3" });
    if (req.url === "/api/tags") return json(res, 200, TAGS);
    const body = await readBody(req);
    if (req.url === "/api/pull") {
      pulls.push(body.model);
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.on("close", () => closed());
      res.write(`${JSON.stringify({ status: "pulling manifest" })}\n`);
      if (options.pullError) return res.end(`${JSON.stringify({ error: options.pullError })}\n`);
      res.write(`${JSON.stringify({ status: "pulling aaa", digest: "sha256:aaa", total: 1000, completed: 250 })}\n`);
      if (options.slowPull) return;
      res.write(`${JSON.stringify({ status: "pulling bbb", digest: "sha256:bbb", total: 1000, completed: 1000 })}\n`);
      res.write(`${JSON.stringify({ status: "pulling aaa", digest: "sha256:aaa", total: 1000, completed: 1000 })}\n`);
      res.write(`${JSON.stringify({ status: "verifying sha256 digest" })}\n`);
      return res.end(`${JSON.stringify({ status: "success" })}\n`);
    }
    if (req.url === "/api/delete" && req.method === "DELETE") {
      if (body.model === "missing:1b") return json(res, 404, { error: "model 'missing:1b' not found" });
      deletes.push(body.model);
      return json(res, 200, {});
    }
    json(res, 404, { error: "not found" });
  });
  return { url, pulls, deletes, pullClosed };
}

const BOTS: LocalModelBot[] = [
  { id: "b1", name: "Scout", modelSelection: { instanceId: "pi", model: "ollama::qwen3:8b" } },
  { id: "b2", name: "Writer", modelSelection: { instanceId: "claude", model: "sonnet" } },
];
const ENGINES: LocalModelEngine[] = [
  { instanceId: "local-qwen", displayName: "Local Qwen", url: "http://127.0.0.1:11434/v1", model: "qwen3:8b" },
  { instanceId: "openaiCompat", displayName: "OpenAI-compatible", url: "https://ollama.com/v1", model: "qwen3:8b" },
];

async function serve(ollamaUrl: string, overrides: { installed?: boolean; bots?: LocalModelBot[]; fromBot?: boolean; settings?: LocalModelSettings } = {}) {
  const routes = [createLocalModelRoutes({
    ollamaUrl,
    totalMemory: () => 32 * 1024 ** 3,
    ollamaInstalled: () => overrides.installed ?? true,
    otherServers: async () => [{ label: "LM Studio", models: ["glm-4.7-flash"] }, { label: "oMLX", models: [] }],
    bots: () => overrides.bots ?? BOTS,
    engines: () => ENGINES,
    disabled: () => false,
    settings: overrides.settings,
    fromBot: () => overrides.fromBot === true,
  })];
  const base = await listen(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, {
      req, res, url, path: url.pathname, method: req.method ?? "GET",
      auth: { kind: "loopback", scopes: ["admin", "client"] }, json, readBody,
    });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  return base;
}

async function lines(response: Response): Promise<Array<Record<string, unknown>>> {
  return (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
}

/** A port nothing listens on, for "Ollama is not running". */
async function closedPort(): Promise<string> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await new Promise((done) => server.close(done));
  return url;
}

describe("local models routes", () => {
  it("are admin-only", () => {
    expect(requiredScope("GET", "/api/local-models")).toBe("admin");
    expect(requiredScope("POST", "/api/local-models/pull")).toBe("admin");
    expect(requiredScope("DELETE", "/api/local-models")).toBe("admin");
    expect(requiredScope("PUT", "/api/local-models/settings")).toBe("admin");
  });

  it("lists Ollama's models with details, cloud marks and who uses them, plus other local servers", async () => {
    const ollama = await fakeOllama();
    const base = await serve(ollama.url);
    const body = await (await fetch(`${base}/api/local-models`)).json() as any;
    expect(body.ollama.state).toBe("running");
    expect(body.ollama.version).toBe("0.12.3");
    expect(body.memoryBytes).toBe(32 * 1024 ** 3);
    expect(body.runsOtherServices).toBe(false);
    expect(body.others).toEqual([{ label: "LM Studio", models: ["glm-4.7-flash"] }]);
    expect(body.ollama.models).toEqual([
      { name: "gpt-oss:120b-cloud", sizeBytes: 384, family: "gptoss", parameterSize: "116.8B", quantization: "MXFP4", modifiedAt: "2026-09-21T10:00:00Z", cloud: true, usedBy: [] },
      {
        name: "qwen3:8b", sizeBytes: 5_200_000_000, family: "qwen3", parameterSize: "8.2B", quantization: "Q4_K_M", modifiedAt: "2026-09-20T10:00:00Z", cloud: false,
        usedBy: [{ kind: "engine", id: "local-qwen", name: "Local Qwen" }, { kind: "bot", id: "b1", name: "Scout" }],
      },
    ]);
  });

  it("streams pull progress summed across layers and ends with done", async () => {
    const ollama = await fakeOllama();
    const base = await serve(ollama.url);
    const response = await fetch(`${base}/api/local-models/pull`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "qwen3:4b" }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/x-ndjson");
    expect(await lines(response)).toEqual([
      { status: "pulling manifest" },
      { status: "pulling aaa", total: 1000, completed: 250 },
      { status: "pulling bbb", total: 2000, completed: 1250 },
      { status: "pulling aaa", total: 2000, completed: 2000 },
      { status: "verifying sha256 digest", total: 2000, completed: 2000 },
      { status: "success", total: 2000, completed: 2000 },
      { done: true },
    ]);
    expect(ollama.pulls).toEqual(["qwen3:4b"]);
  });

  it("passes Ollama's pull error through as the last line", async () => {
    const ollama = await fakeOllama({ pullError: "pull model manifest: file does not exist" });
    const base = await serve(ollama.url);
    const response = await fetch(`${base}/api/local-models/pull`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "nope:1b" }) });
    expect((await lines(response)).at(-1)).toEqual({ error: "pull model manifest: file does not exist" });
  });

  it("cancels the pull at Ollama when the page stops reading", async () => {
    const ollama = await fakeOllama({ slowPull: true });
    const base = await serve(ollama.url);
    const abort = new AbortController();
    const response = await fetch(`${base}/api/local-models/pull`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "qwen3:14b" }), signal: abort.signal });
    const reader = response.body!.getReader();
    await reader.read();
    abort.abort();
    await expect(ollama.pullClosed).resolves.toBeUndefined();
  });

  it("deletes a model no bot uses, and refuses one in use", async () => {
    const ollama = await fakeOllama();
    const base = await serve(ollama.url);
    const inUse = await fetch(`${base}/api/local-models?name=${encodeURIComponent("qwen3:8b")}`, { method: "DELETE" });
    expect(inUse.status).toBe(409);
    expect(((await inUse.json()) as { error: string }).error).toMatch(/Local Qwen, Scout still use this model/);
    const removed = await fetch(`${base}/api/local-models?name=${encodeURIComponent("gpt-oss:120b-cloud")}`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect(ollama.deletes).toEqual(["gpt-oss:120b-cloud"]);
    expect((await fetch(`${base}/api/local-models?name=missing:1b`, { method: "DELETE" })).status).toBe(404);
  });

  it("refuses pulls and deletes when Ollama is not running, and says when it is not installed", async () => {
    const down = await closedPort();
    const stopped = await serve(down);
    const listing = await (await fetch(`${stopped}/api/local-models`)).json() as any;
    expect(listing.ollama).toMatchObject({ state: "stopped", models: [], downloadUrl: "https://ollama.com/download" });
    const pull = await fetch(`${stopped}/api/local-models/pull`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "qwen3:4b" }) });
    expect(pull.status).toBe(503);
    expect(((await pull.json()) as { error: string }).error).toMatch(/Open the Ollama app/);
    expect((await fetch(`${stopped}/api/local-models?name=qwen3:4b`, { method: "DELETE" })).status).toBe(503);

    const missing = await serve(down, { installed: false });
    const refused = await fetch(`${missing}/api/local-models/pull`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "qwen3:4b" }) });
    expect(await refused.json()).toMatchObject({ ollama: "missing", downloadUrl: "https://ollama.com/download" });
  });

  it("rejects bad names, bots and other methods", async () => {
    const ollama = await fakeOllama();
    const base = await serve(ollama.url);
    const bad = await fetch(`${base}/api/local-models/pull`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "../../etc" }) });
    expect(bad.status).toBe(400);
    expect((await fetch(`${base}/api/local-models/pull`)).status).toBe(405);
    expect(ollama.pulls).toEqual([]);
    const asBot = await serve(ollama.url, { fromBot: true });
    expect((await fetch(`${asBot}/api/local-models`)).status).toBe(403);
    expect(await (await fetch(`${base}/api/local-models-other`)).json()).toEqual({ from: "inline routes" });
  });
});

describe("the runs-other-services setting", () => {
  const settingsDir = () => mkdtempSync(join(homedir(), "local-models-routes-"));
  const put = (base: string, body: unknown) => fetch(`${base}/api/local-models/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("is off until set, then saved and listed", async () => {
    const ollama = await fakeOllama();
    const settings = new LocalModelSettings(settingsDir());
    const base = await serve(ollama.url, { settings });
    const saved = await put(base, { runsOtherServices: true });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ runsOtherServices: true });
    expect(settings.runsOtherServices).toBe(true);
    expect(((await (await fetch(`${base}/api/local-models`)).json()) as { runsOtherServices: boolean }).runsOtherServices).toBe(true);
    expect((await put(base, { runsOtherServices: false })).status).toBe(200);
    expect(settings.runsOtherServices).toBe(false);
  });

  it("refuses anything but true or false, other methods and a bot", async () => {
    const ollama = await fakeOllama();
    const settings = new LocalModelSettings(settingsDir());
    const base = await serve(ollama.url, { settings });
    expect((await put(base, { runsOtherServices: "yes" })).status).toBe(400);
    expect((await put(base, {})).status).toBe(400);
    expect((await fetch(`${base}/api/local-models/settings`)).status).toBe(405);
    const asBot = await serve(ollama.url, { fromBot: true, settings });
    expect((await put(asBot, { runsOtherServices: true })).status).toBe(403);
    expect(settings.runsOtherServices).toBe(false);
  });
});

describe("localModelUsage", () => {
  it("treats name and name:latest as one model and ignores remote endpoints", () => {
    const bots: LocalModelBot[] = [{ id: "b", name: "B", modelSelection: { instanceId: "kimi", model: "local_ollama::llama3.1:latest" } }];
    expect(localModelUsage("llama3.1", bots, ENGINES)).toEqual([{ kind: "bot", id: "b", name: "B" }]);
    expect(localModelUsage("qwen3:8b", [], [ENGINES[1]!])).toEqual([]);
  });

  it("skips malformed tag rows", () => {
    expect(installedModelsFromTags({ models: [null, { size: 3 }, { name: "a:1b" }] }, [], [])).toEqual([{ name: "a:1b", sizeBytes: 0, cloud: false, usedBy: [] }]);
  });
});
