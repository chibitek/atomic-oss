// An install made before Atomic Engine led every bot, started twice: first
// without Atomic Engine, then with it. The second start puts its bots on
// Atomic Engine (Auto) and Engineering back on Plata (bot-engine-defaults.ts),
// and an Engineering turn tells the engine the class that tier asks for.
//
// POSIX-gated like the other CLI e2es (the fakes are shebang scripts).
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BOT_ENGINE_DEFAULTS_FILE } from "./bot-engine-defaults.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
interface Reply {
  bots: Array<{ id: string; name: string; busy?: boolean; enginePin?: boolean; messages: unknown[] }>;
  instances: Array<{ instanceId: string; models: { default: string } }>;
  tiers: Array<{ tier: string; ladder: unknown[] }>;
}
const AUTO = { instanceId: "atomic-engine", model: "atomic/auto" };

describe.skipIf(process.platform === "win32")("every bot on Atomic Engine (Auto), across a restart", () => {
  let child: ChildProcess | undefined;
  let home: string;
  let dataDir: string;
  let stderr = "";

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${BASE}${path}`, { method, headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json().catch(() => null)) as Reply };
  };
  const botNamed = async (name: string) => (await api("GET", "/api/bots")).body.bots.find((bot) => bot.name === name)!;
  const waitFor = async (ready: () => Promise<boolean>, what: string) => {
    const deadline = Date.now() + 20_000;
    while (!(await ready().catch(() => false))) {
      if (Date.now() > deadline || (child && child.exitCode !== null)) throw new Error(`no ${what}. stderr:\n${stderr.slice(-3000)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const start = async () => {
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_MODEL_LEVELS_REFRESH: "0", FAKE_ACP_DUMP: join(home, "engine-dump") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr!.on("data", (chunk) => (stderr += chunk));
    await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, "server");
  };
  const stop = async () => {
    const running = child;
    if (!running || running.exitCode !== null) return;
    const closed = new Promise<void>((resolve) => running.on("close", () => resolve()));
    running.kill("SIGTERM");
    const force = setTimeout(() => running.kill("SIGKILL"), 5_000);
    await closed;
    clearTimeout(force);
  };
  const config = () => JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));

  beforeAll(() => {
    for (const fake of [FAKE_CLAUDE, FAKE_ACP]) chmodSync(fake, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-bot-engine-defaults-"));
    dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: { fakeClaude: { driver: "claudeAgent", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } } },
      engineTiers: { classes: { engineering: "Mezcal" }, ladders: { engineering: [{ engine: "claudeAgent", modelClass: "Mezcal" }] } },
    }));
  });
  afterAll(async () => {
    await stop();
    rmSync(home, { recursive: true, force: true });
  });

  it("moves the bots once Atomic Engine is there, and its turn asks for the tier's class", async () => {
    await start();
    const model = (await api("GET", "/api/instances")).body.instances.find((instance) => instance.instanceId === "fakeClaude")!.models.default;
    const pinned = { instanceId: "fakeClaude", model };
    expect((await api("POST", "/api/bots", { name: "Vision Engineering", modelSelection: pinned })).status).toBeLessThan(300);
    await api("PATCH", `/api/bots/${(await botNamed("Vision Engineering")).id}`, { tier: "writing" });
    expect(await botNamed("Vision Engineering")).toMatchObject({ tier: "writing", enginePin: true, modelSelection: pinned });
    expect(existsSync(join(dataDir, BOT_ENGINE_DEFAULTS_FILE))).toBe(false);
    await stop();

    const saved = config();
    saved.instances["atomic-engine"] = { driver: "customAcp", config: { cli: FAKE_ACP, fullAuto: true } };
    writeFileSync(join(dataDir, "config.json"), JSON.stringify(saved));
    await start();
    const moved = await botNamed("Vision Engineering");
    expect(moved).toMatchObject({ tier: "engineering", modelSelection: AUTO });
    expect(moved.enginePin).toBeUndefined();
    expect(config().engineTiers).toEqual({ ladders: {} });
    expect(JSON.parse(readFileSync(join(dataDir, BOT_ENGINE_DEFAULTS_FILE), "utf8")).previous.engineTiers.classes).toEqual({ engineering: "Mezcal" });
    const engineering = (await api("GET", "/api/engine-tiers")).body.tiers.find((tier) => tier.tier === "engineering")!;
    expect(engineering).toMatchObject({ modelClass: "Plata", custom: false });
    expect(engineering.ladder[0]).toMatchObject({ engine: AUTO.instanceId, model: AUTO.model });

    // The class reaches the engine: the account list its process starts with
    // names each account's model in the class the turn asks for.
    const claudeModel = async (text: string) => {
      const before = (await botNamed("Vision Engineering")).messages.length;
      expect((await api("POST", `/api/bots/${moved.id}/messages`, { text })).status).toBe(202);
      await waitFor(async () => {
        const bot = await botNamed("Vision Engineering");
        return !bot.busy && bot.messages.length > before + 1;
      }, "reply");
      const env = JSON.parse(readFileSync(join(home, "engine-dump"), "utf8")).env;
      return JSON.parse(env.ATOMIC_ENGINE_ACCOUNTS).accounts.find((account: { id: string }) => account.id === "fakeClaude");
    };
    expect(await claudeModel("Fix the build.")).toMatchObject({ modelClass: "Plata" });
    expect((await api("PUT", "/api/engine-tiers/classes/engineering", { modelClass: "Mezcal" })).status).toBe(200);
    expect(await claudeModel("Now the hard one.")).toMatchObject({ modelClass: "Mezcal" });
  }, 90_000);
});
