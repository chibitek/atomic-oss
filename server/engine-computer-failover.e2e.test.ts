// Failover respects the bot's "Works on" place, through the real server.
// The incident (2026-10-13, Atomic 0.1.134): Chibi, pinned to Kimi and set
// to work on "This computer", lost Kimi to a failed sign-in; silent failover
// moved every turn to the next subscription in Kimi's class, Ollama Cloud,
// which has no computer tools, and every turn then failed at mount with
// "this model engine cannot control this computer". Here a bot pinned to a
// fake Grok (ACP) works on a computer, Grok's agent logs a 401, and Ollama
// Cloud (an API-key fixture that is never called) is the next subscription
// in Grok's class: the turn must skip it for fake Claude, a class above; and
// with Claude resting too, the turn stops with one line naming why each
// engine was passed over. The Local VM runs everywhere through the test
// container hooks; "This computer" runs where the CUA descriptor is honoured.
//
// POSIX-gated like the other CLI e2es (the fakes are shebang scripts).
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const VM_HOOKS = pathToFileURL(join(SERVER_DIR, "testing", "group-local-vm-hooks.mjs")).href;
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const posixOnly = describe.skipIf(process.platform === "win32");

posixOnly("failover and the bot's computer e2e", () => {
  let child: ChildProcess;
  let home: string;
  let dataDir: string;
  let grokModeFile: string;
  let cuaDescriptor: string;
  let stderr = "";
  let grokModel: string;
  let claudeModel: string;

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const getBot = async (id: string) => (await api("GET", "/api/bots")).body.bots.find((bot: any) => bot.id === id);
  const waitFor = async (predicate: () => Promise<boolean> | boolean, what: string, ms = 30_000) => {
    const deadline = Date.now() + ms;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}. stderr: ${stderr.slice(-3000)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  /** Send one message; the stop line of a turn that never starts is the
   * request's own refusal, else the bot settles with something new. */
  const turn = async (botId: string, text: string) => {
    const before = (await getBot(botId)).messages.length;
    const sent = await api("POST", `/api/bots/${botId}/messages`, { text });
    if (sent.status !== 202) return { refused: sent, messages: [] as any[] };
    await waitFor(async () => {
      const bot = await getBot(botId);
      return !bot.busy && bot.messages.length > before + 1;
    }, `the turn "${text}" to settle`);
    return { refused: undefined, messages: (await getBot(botId)).messages.slice(before) as any[] };
  };
  const errorChips = (messages: any[]) => messages.filter((message) => message.kind === "activity" && message.tool?.ok === false);
  const texts = (messages: any[]) => messages.filter((message) => message.role === "bot" && message.kind === "text").map((message) => message.text);
  const events = async (threadId: string) =>
    (await api("GET", `/api/threads/${threadId}/events?limit=500`)).body.entries.filter((entry: any) => entry.kind === "runtime").map((entry: any) => entry.data);
  /** A Writing bot pinned to Grok, working on `computer`. */
  const pinnedBot = async (name: string, computer: "vm" | "local") => {
    const bot = (await api("POST", "/api/bots", { name, modelSelection: { instanceId: "fakeGrok", model: grokModel } })).body.bot;
    const patched = await api("PATCH", `/api/bots/${bot.id}`, { tier: "writing", computer, approvalMode: "ask" });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    expect(patched.body.bot.enginePin).toBe(true);
    return patched.body.bot;
  };

  beforeAll(async () => {
    for (const fake of [FAKE_CLAUDE, FAKE_ACP]) chmodSync(fake, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-engine-computer-"));
    dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    grokModeFile = join(home, "grok-mode");
    cuaDescriptor = join(home, "user-data", "cua-connection.json");
    const vmState = join(home, "vm.json");
    writeFileSync(vmState, "{}");
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: {
        fakeGrok: { driver: "grokAgent", config: { cli: FAKE_ACP, fullAuto: true } },
        fakeClaude: { driver: "claudeAgent", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } },
        // A flat plan through a key, with no computer tools. Nothing listens
        // here: a turn that reached it would fail, not hang.
        ollama: { driver: "ollamaCloud", displayName: "Ollama Cloud", environment: { OLLAMA_API_KEY: "fixture-key" }, config: { url: "http://127.0.0.1:9/v1", tools: false } },
      },
      engineTiers: { ladders: { writing: [{ engine: "grokAgent" }, { engine: "claudeAgent" }] } },
    }));
    mkdirSync(join(home, ".grok"), { recursive: true });
    writeFileSync(join(home, ".grok", "auth.json"), "{}");
    child = spawn(process.execPath, ["--import", VM_HOOKS, join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_MODEL_LEVELS_REFRESH: "0", OMB_TEST_LOCAL_HOSTS: "{}", OMB_TEST_VM_STATE: vmState, OMB_USER_DATA: join(home, "user-data"),
        FAKE_ACP_MODE_FILE: grokModeFile },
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
    const instances = (await api("GET", "/api/instances")).body.instances;
    grokModel = instances.find((instance: any) => instance.instanceId === "fakeGrok").models.default;
    claudeModel = instances.find((instance: any) => instance.instanceId === "fakeClaude").models.default;
    const ollamaModel = instances.find((instance: any) => instance.instanceId === "ollama").models.default;
    // Grok and Ollama Cloud share a class; Claude is a class above, so a
    // failover walks Ollama Cloud first, exactly as Kimi's did.
    writeFileSync(join(dataDir, "model-levels-overrides.json"),
      JSON.stringify({ classes: { [grokModel]: "Reposado", [ollamaModel]: "Reposado", [claudeModel]: "Mezcal" } }));
  }, 30_000);

  beforeEach(async () => {
    rmSync(grokModeFile, { force: true });
    await api("DELETE", "/api/engine-tiers/engines/fakeGrok/rest");
    await api("DELETE", "/api/engine-tiers/engines/fakeClaude/rest");
    await api("DELETE", "/api/engine-tiers/engines/ollama/rest");
  });

  afterAll(async () => {
    child?.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) return resolve();
      child.on("close", () => resolve());
      setTimeout(() => (child.kill("SIGKILL"), resolve()), 5_000).unref?.();
    });
    rmSync(home, { recursive: true, force: true });
  });

  const runsPastOllama = async (computer: "vm" | "local", name: string) => {
    const bot = await pinnedBot(name, computer);
    // Grok's agent logs its provider's 401: a failed sign-in, mid-turn.
    writeFileSync(grokModeFile, "stderr-401");
    const first = await turn(bot.id, "Tidy the desktop.");
    expect(first.refused).toBeUndefined();
    expect(errorChips(first.messages).map((chip: any) => chip.tool.name)).toEqual([]);
    expect(texts(first.messages)).toContain("hello from fake claude");
    expect((await events(bot.threadId)).find((event: any) => event.type === "turn.engine_failover"))
      .toMatchObject({ reason: "auth_failed", from: { instanceId: "fakeGrok" }, to: { instanceId: "fakeClaude" } });

    // The next turn starts with Grok resting: the pinned engine's stand-in
    // is chosen up front, past Ollama Cloud again, and the pin stays.
    const next = await turn(bot.id, "And the downloads folder.");
    expect(next.refused).toBeUndefined();
    expect(errorChips(next.messages)).toEqual([]);
    expect(texts(next.messages)).toContain("hello from fake claude");
    expect((await getBot(bot.id)).modelSelection).toMatchObject({ instanceId: "fakeGrok" });

    // Nothing free can work there: one line saying why each engine was passed over.
    expect((await api("POST", "/api/engine-tiers/engines/fakeClaude/rest")).status).toBe(200);
    const stopped = await turn(bot.id, "One more folder.");
    const line = stopped.refused?.body?.error ?? errorChips(stopped.messages)[0]?.tool.name;
    const place = computer === "vm" ? "the Local VM" : "this computer";
    expect(line).toContain(`No engine that can work on ${place} is free, so this turn stopped:`);
    expect(line).toContain("needs sign-in");
    expect(line).toContain(`Ollama Cloud can't control ${place}`);
    expect(line).not.toMatch(/cannot control this computer|cannot use the Local VM/);
  };

  it("skips a subscription that cannot use the Local VM, and stops with a clear line when none can", async () => {
    await runsPastOllama("vm", "VM worker");
  }, 90_000);

  // The CUA descriptor is read on macOS (and Windows); Linux validates its runtime.
  it.skipIf(process.platform !== "darwin")("does the same for This computer (the incident)", async () => {
    mkdirSync(dirname(cuaDescriptor), { recursive: true });
    writeFileSync(cuaDescriptor, JSON.stringify({ mode: "embedded", socketPath: "/fixture/cua.sock", mcpCommand: "/fixture/cua-driver", mcpArgs: ["mcp"], mcpEnv: {} }));
    try {
      await runsPastOllama("local", "Desk worker");
    } finally {
      rmSync(cuaDescriptor, { force: true });
    }
  }, 90_000);
});
