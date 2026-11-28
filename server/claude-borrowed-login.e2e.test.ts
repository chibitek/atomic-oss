// The 2026-10-24 Chibi incident through the real server. Erick's default
// Claude account hit its session limit; the next subscriptions in the class
// were two more Claude accounts ("Personal", "GMAIL") with their own
// folders and no login of their own. Claude Code still answered their
// `auth status` with `loggedIn: true, authMethod: "oauth_token"`, borrowed
// from the machine's expired Anthropic profile, so Settings showed them
// signed in and every failover landed on one of them: "Login expired · Run
// /login ... re-authenticate your Anthropic profile", turn after turn.
//
// Now: such an account is signed out (Settings, the engine list), and a
// turn that fails over from the limited default never reaches it; it goes
// to the next engine that is really signed in.
//
// Fakes: Claude (fake CLI) twice, the named account answering with the
// borrowed-token status and the signed-out frames if it were ever sent a
// turn, and Grok (the fake ACP agent) as the next subscription. POSIX-gated
// like the other CLI e2es.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const posixOnly = describe.skipIf(process.platform === "win32");

interface Message { role: string; kind: string; text?: string }
interface Bot { id: string; busy?: boolean; messages: Message[] }
interface Instance { instanceId: string; models: { default: string }; snapshot: { state: string; authenticated?: boolean } }
interface Body { bot: Bot; bots: Bot[]; instances: Instance[] }

posixOnly("a named Claude account on a borrowed login (e2e)", () => {
  let child: ChildProcess;
  let home: string;
  let stderr = "";
  let personalDump: string;
  let grokPrompts: string;

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as Body };
  };
  const getBot = async (id: string): Promise<Bot> => (await api("GET", "/api/bots")).body.bots.find((bot) => bot.id === id)!;
  const waitFor = async (predicate: () => Promise<boolean> | boolean, what: string, ms = 45_000) => {
    const deadline = Date.now() + ms;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}. stderr: ${stderr.slice(-3000)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  beforeAll(async () => {
    for (const fake of [FAKE_CLAUDE, FAKE_ACP]) chmodSync(fake, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-borrowed-login-"));
    const dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    personalDump = join(home, "personal-dump.json");
    grokPrompts = join(home, "grok-prompts.ndjson");
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: {
        fakeClaude: { driver: "claudeAgent", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" },
          environment: { FAKE_CLAUDE_MODE: "usage-limit" } },
        fakePersonal: { driver: "claudeAgent", displayName: "Personal",
          config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions", configDir: join(dataDir, "providers", "fakePersonal") },
          environment: { FAKE_CLAUDE_AUTH: "anthropic-profile", FAKE_CLAUDE_MODE: "not-logged-in", FAKE_CLAUDE_DUMP: personalDump } },
        fakeGrok: { driver: "grokAgent", config: { cli: FAKE_ACP, fullAuto: true }, environment: { FAKE_ACP_PROMPT_LOG: grokPrompts } },
      },
      // The class ladder names Claude first, as Chibi's did.
      engineTiers: { ladders: { research: [{ engine: "claudeAgent", modelClass: "Plata" }, { engine: "grokAgent", modelClass: "Plata" }] } },
    }));
    mkdirSync(join(home, ".grok"), { recursive: true });
    writeFileSync(join(home, ".grok", "auth.json"), "{}");
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_MODEL_LEVELS_REFRESH: "0" },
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
    const model = (id: string) => instances.find((instance) => instance.instanceId === id)!.models.default;
    writeFileSync(join(dataDir, "model-levels-overrides.json"), JSON.stringify({ classes: {
      [model("fakeClaude")]: "Plata", [model("fakeGrok")]: "Plata" } }));
  }, 60_000);

  afterAll(async () => {
    child?.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) return resolve();
      child.on("close", () => resolve());
      setTimeout(() => (child.kill("SIGKILL"), resolve()), 5_000).unref?.();
    });
    rmSync(home, { recursive: true, force: true });
  });

  it("shows the account signed out", async () => {
    const instances = (await api("GET", "/api/instances")).body.instances;
    const personal = instances.find((instance) => instance.instanceId === "fakePersonal");
    expect(personal?.snapshot).toMatchObject({ state: "available", authenticated: false });
    expect(instances.find((instance) => instance.instanceId === "fakeClaude")!.snapshot.authenticated).toBe(true);
  });

  it("fails over from the limited default past it, to the next signed-in engine", async () => {
    const instances = (await api("GET", "/api/instances")).body.instances;
    const claudeModel = instances.find((instance) => instance.instanceId === "fakeClaude")!.models.default;
    const created = (await api("POST", "/api/bots", { name: "Chief", modelSelection: { instanceId: "fakeClaude", model: claudeModel } })).body.bot;
    expect((await api("PATCH", `/api/bots/${created.id}`, { tier: "research" })).status).toBe(200);
    const before = (await getBot(created.id)).messages.length;
    const sent = await api("POST", `/api/bots/${created.id}/messages`, { text: "hi" });
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    await waitFor(async () => {
      const bot = await getBot(created.id);
      return !bot.busy && bot.messages.slice(before).some((message) => message.role === "bot" && message.kind === "text");
    }, "the turn to settle");
    const replies = (await getBot(created.id)).messages.slice(before)
      .filter((message) => message.role === "bot" && message.kind === "text").map((message) => message.text).join("\n");
    expect(replies).not.toMatch(/login expired|not logged in|\/login/i);
    expect(existsSync(personalDump)).toBe(false);
    expect(existsSync(grokPrompts) ? readFileSync(grokPrompts, "utf8") : "").toContain("hi");
  });
});
