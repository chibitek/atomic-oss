// Local mode through the real server (docs/chibitek/engine-tiers.md,
// "Pay-per-use notice"). Every subscription is resting, so Atomic runs a
// turn on a pay-per-use key and the app offers "Use local models (free)".
// Once the person picks it, the next turn runs on a model this machine
// serves, the largest that fits this machine's memory for the job: here the
// small general model, because the other model is bigger than the machine,
// and never an Ollama Cloud row or an embedding model. A job no
// installed model suits stops if its only key engine lacks coding tools.
// When a subscription is back, turns return to it and the episode ends.
//
// The server judges what fits by this machine's real memory (os.totalmem()),
// so the small model is sized from the same number: 5.2 GB where that loads
// (a 32 GB machine or more), smaller on a smaller machine (about 1 GB on a 7.8 GB CI runner). The switch
// and its log line are then checked on any machine; one too small to load any
// model fails beforeAll with a reason rather than skipping.
//
// Fakes: Claude (fake CLI) as the subscription, which also lists the local
// models (Hermes runs Nous only), a pay-per-use API key (an OpenAI-compatible
// engine on a local fixture) and a tiny Ollama HTTP server on a random port.
// OMB_TEST_LOCAL_HOSTS points the server's Ollama host at it and stops it
// from probing any real local host. POSIX-gated like the other CLI e2es.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { openSse, type SseRecorder } from "./testing/sse.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const PORT = 28800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const posixOnly = describe.skipIf(process.platform === "win32");
const KEY_MODEL = "sonar-pro";
const KEY_REPLY = "hello from the API key";
const GB = 1024 ** 3;

/** The small general model's size in GB: 5.2 where the server lets that load
 * on a machine with `totalBytes` of memory, otherwise a tenth of a GB under
 * 90% of the largest that does. The fake Ollama lists no architecture details,
 * so the picker sizes its cache at 65,536 tokens as 2 times its weights and a
 * model fits when 3 times its weights are within 60% of memory. Undefined when
 * the machine cannot load even half a GB. Takes the total as an argument so it
 * is tested on any machine. */
function largestModelFor(totalBytes: number): number {
  return (totalBytes * 0.6) / 3;
}
function smallModelGb(totalBytes: number): number | undefined {
  const largestGb = largestModelFor(totalBytes) / GB;
  if (largestGb < 0.5) return undefined;
  return Math.min(5.2, Math.floor(largestGb * 0.9 * 10) / 10);
}
const SMALL_GB = smallModelGb(totalmem());

/** What the fake Ollama has installed, shaped like /api/tags and /api/show. */
const INSTALLED: Array<{ name: string; sizeGb: number; capabilities: string[]; remote?: boolean }> = [
  // Larger than this machine's memory, so it never fits whatever machine this runs on.
  { name: "big-general:70b-bf16", sizeGb: Math.ceil(totalmem() / GB) + 1, capabilities: ["completion", "tools", "vision"] },
  { name: "qwen3:8b", sizeGb: SMALL_GB ?? 5.2, capabilities: ["completion", "tools", "thinking"] },
  { name: "glm-5.3:cloud", sizeGb: 0, capabilities: ["completion", "tools"], remote: true },
  { name: "bge-m3:567m-fp16", sizeGb: 1.1, capabilities: ["embedding"] },
];

function fakeOllama(): Promise<Server> {
  const server = createServer((req, res) => {
    const send = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/v1/models") return send({ object: "list", data: INSTALLED.map((model) => ({ id: model.name, object: "model", owned_by: "library" })) });
    if (req.url === "/api/ps") return send({ models: [] });
    if (req.url === "/api/tags") {
      return send({ models: INSTALLED.map((model) => ({ name: model.name, model: model.name, size: Math.round(model.sizeGb * GB) || 317,
        digest: model.name.replace(/\W/g, "").padEnd(64, "0"), modified_at: "2026-09-20T18:15:28Z",
        ...(model.remote ? { remote_model: model.name.replace(/:cloud$/, ""), remote_host: "https://ollama.com:443" } : {}),
        details: { format: "gguf", family: "", parameter_size: "", quantization_level: "" } })) });
    }
    if (req.url === "/api/show" && req.method === "POST") {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        const model = INSTALLED.find((entry) => entry.name === (JSON.parse(raw || "{}") as { model?: string }).model);
        if (!model) {
          res.writeHead(404);
          return res.end();
        }
        send({ details: {}, model_info: {}, capabilities: model.capabilities, modified_at: "2026-09-20T18:15:28Z" });
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** The pay-per-use key's provider: one model, one streamed reply. */
function fakeKeyProvider(): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.url?.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ data: [{ id: KEY_MODEL }] }));
    }
    req.resume();
    const frame = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(frame({ content: KEY_REPLY }, "stop") + "data: [DONE]\n\n");
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

posixOnly("local mode e2e", () => {
  let child: ChildProcess;
  let ollama: Server;
  let keyProvider: Server;
  let ollamaBase: string;
  let home: string;
  let claudeDump: string;
  let stderr = "";
  let stream: SseRecorder;

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const getBot = async (id: string) => (await api("GET", "/api/bots")).body.bots.find((bot: any) => bot.id === id);
  const threadModel = async (botId: string, threadId: string) =>
    (await getBot(botId)).tasks.find((task: any) => task.threadId === threadId).modelSelection;
  const waitFor = async (predicate: () => Promise<boolean> | boolean, what: string, ms = 30_000) => {
    const deadline = Date.now() + ms;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}. stderr: ${stderr.slice(-3000)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const turn = async (botId: string, text: string) => {
    const before = (await getBot(botId)).messages.length;
    expect((await api("POST", `/api/bots/${botId}/messages`, { text })).status).toBe(202);
    await waitFor(async () => {
      const bot = await getBot(botId);
      return !bot.busy && bot.messages.length > before + 1;
    }, `the turn "${text}" to settle`);
    return (await getBot(botId)).messages.slice(before) as any[];
  };
  const tieredBot = async (name: string, tier: string) => {
    const bot = (await api("POST", "/api/bots", { name })).body.bot;
    const patched = await api("PATCH", `/api/bots/${bot.id}`, { tier, enginePin: false });
    expect(patched.status).toBe(200);
    return patched.body.bot;
  };
  const errorChips = (messages: any[]) => messages.filter((message) => message.kind === "activity" && message.tool?.ok === false);
  const texts = (messages: any[]) => messages.filter((message) => message.role === "bot" && message.kind === "text").map((message) => message.text);
  const episode = async () => (await api("GET", "/api/engine-tiers")).body.payPerUse?.[0];

  beforeAll(async () => {
    if (SMALL_GB === undefined) throw new Error(`this machine has ${(totalmem() / GB).toFixed(1)} GB of memory, too little for the server to load any local model`);
    chmodSync(FAKE_CLAUDE, 0o755);
    ollama = await fakeOllama();
    keyProvider = await fakeKeyProvider();
    ollamaBase = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
    home = mkdtempSync(join(tmpdir(), "omb-local-mode-"));
    const dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    claudeDump = join(home, "claude-dump.json");
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: {
        fakeClaude: { driver: "claudeAgent", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" }, environment: { FAKE_CLAUDE_DUMP: claudeDump } },
        fakeKey: { driver: "openai-compat", displayName: "Pay-per-use key",
          config: { url: `http://127.0.0.1:${(keyProvider.address() as AddressInfo).port}/v1`, apiKeyEnv: "KEY_FIXTURE_KEY", model: KEY_MODEL, provider: "" } },
      },
      // The default run-out policy (ask-before-paid) stops before the key;
      // this fixture follows the pay-per-use notice, so it allows the key.
      engineTiers: { connectionRunOut: "keep-going", ladders: {
        // A subscription first, then a pay-per-use API key.
        writing: [{ engine: "claudeAgent" }, { engine: "fakeKey" }],
        engineering: [{ engine: "claudeAgent" }, { engine: "fakeKey" }],
      } },
    }));
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_MODEL_LEVELS_REFRESH: "0", OMB_TEST_LOCAL_HOSTS: JSON.stringify({ ollama: `${ollamaBase}/v1` }), KEY_FIXTURE_KEY: "synthetic-fixture-key" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr!.on("data", (chunk) => (stderr += chunk));
    const deadline = Date.now() + 20_000;
    for (;;) {
      try {
        if ((await fetch(`${BASE}/api/health`)).ok) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error(`server never came up. stderr:\n${stderr}`);
      if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}. stderr:\n${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    await waitFor(async () => {
      const instances = (await api("GET", "/api/instances")).body.instances as Array<{ instanceId: string; models?: { options?: Array<{ id: string }> } }>;
      const ids = (instanceId: string) => new Set(instances.find((instance) => instance.instanceId === instanceId)?.models?.options?.map((option) => option.id) ?? []);
      return ids("fakeKey").has(KEY_MODEL) && ids("fakeClaude").has("ollama::qwen3:8b");
    }, "the key's model and the fake Ollama's models on Claude");
    stream = await openSse(`${BASE}/api/events`);
  }, 60_000);

  afterAll(async () => {
    stream?.close();
    // The server and every CLI it spawned (each in a process group of its own).
    await waitForExit(child, { signal: "SIGTERM" });
    for (const server of [ollama, keyProvider]) await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    if (home) await removeTempDir(home);
  });

  it("sizes the small model from the memory of the machine it runs on", () => {
    expect(smallModelGb(64 * GB)).toBe(5.2);
    expect(smallModelGb(16 * GB)).toBe(2.8);
    // a hosted CI runner: about 1 GB, and it loads
    expect(smallModelGb(7.8 * GB)).toBeGreaterThanOrEqual(0.9);
    expect(smallModelGb(7.8 * GB)! * GB).toBeLessThanOrEqual(largestModelFor(7.8 * GB));
    expect(smallModelGb(2 * GB)).toBeUndefined();
    // Whatever this machine is, the server lets the small model load and not the one bigger than the machine.
    expect(Math.round(SMALL_GB! * GB)).toBeLessThanOrEqual(largestModelFor(totalmem()));
  });

  it("runs the next turn on the right-sized local model once the person chooses local models", async () => {
    // Every subscription resting: the first turn runs on the key, and the app hears of it once.
    expect((await api("POST", "/api/engine-tiers/engines/fakeClaude/rest")).status).toBe(200);
    const bot = await tieredBot("Briefings", "writing");
    expect(texts(await turn(bot.id, "Draft today's briefing."))).toEqual([KEY_REPLY]);
    expect(await threadModel(bot.id, bot.threadId)).toEqual({ instanceId: "fakeKey", model: KEY_MODEL });
    expect((await episode()).turns).toBe(1);

    // The person picks "Use local models (free)".
    const local = await api("POST", "/api/engine-tiers/pay-per-use/local");
    expect(local.status).toBe(200);
    expect(local.body.payPerUse[0].localUntil).toBeGreaterThan(Date.now());

    const messages = await turn(bot.id, "Draft tomorrow's briefing.");
    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toEqual(["hello from fake claude"]);
    // The small general model, on an engine that serves it (the key does
    // not), never the model bigger than the machine, the Ollama Cloud row or the embedding model.
    expect(await threadModel(bot.id, bot.threadId)).toEqual({ instanceId: "fakeClaude", model: "ollama::qwen3:8b" });
    const applied = JSON.parse(readFileSync(claudeDump, "utf8"));
    expect(applied.argv).toEqual(expect.arrayContaining(["--model", "qwen3:8b"]));
    expect(applied.env.ANTHROPIC_BASE_URL).toMatch(new RegExp(`^${ollamaBase}`));
    // A local turn spends nothing: it is not counted as a pay-per-use turn.
    expect((await episode()).turns).toBe(1);
  }, 60_000);

  it("stops engineering work when no fitting coding model or engine with file tools is available", async () => {
    const bot = await tieredBot("Code Review", "engineering");
    const before = await threadModel(bot.id, bot.threadId);
    const response = await api("POST", `/api/bots/${bot.id}/messages`, { text: "Review the pull request." });
    expect(response.status).toBe(409);
    expect(await threadModel(bot.id, bot.threadId)).toEqual(before);
    expect((await getBot(bot.id)).busy).toBeFalsy();
    expect((await episode()).turns).toBe(1);
  }, 60_000);

  it("returns to the subscription when it is back, and the episode ends", async () => {
    await api("DELETE", "/api/engine-tiers/engines/fakeClaude/rest");
    const bot = await tieredBot("Recaps", "writing");
    const messages = await turn(bot.id, "Recap the week.");
    expect(errorChips(messages)).toEqual([]);
    expect(await threadModel(bot.id, bot.threadId)).toMatchObject({ instanceId: "fakeClaude" });
    const ended = await episode();
    expect(ended.endedAt).toBeGreaterThan(0);
    expect(ended.localUntil).toBeLessThanOrEqual(ended.endedAt);
    expect(stream.frames.filter((frame) => frame.kind === "engines.pay_per_use").at(-1).episode).toMatchObject({ id: ended.id, endedAt: ended.endedAt });
    expect(existsSync(join(home, ".hermes"))).toBe(false);
  }, 60_000);
});
