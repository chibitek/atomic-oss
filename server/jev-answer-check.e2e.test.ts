// Answer checks with Jev through the real server (docs/chibitek/engine-tiers.md,
// "Answer checks with Jev"): off by default (a failover turn asks nobody);
// once on, a turn silent failover moved is checked against a fake Jev on
// loopback, with the request and reply scrubbed; a high score keeps the
// reply, a low one reruns the turn once on the next rung of the same class;
// a Jev that fails is skipped and the turn still stands; every check is in
// the inspector log and the usage ledger, never counted as a turn. The real
// TypeSafe API is never called. Fake Claude and two fake Grok (ACP) engines
// in a disposable home.
//
// POSIX-gated like the other CLI e2es (the fakes are shebang scripts).
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const CAPABILITY_KEY = "jev-answer-check-e2e-capability-key-0123456789";
const FAKE_KEY = "ts-e2e-fake-key-not-real-0123456789";
const posixOnly = describe.skipIf(process.platform === "win32");

posixOnly("jev answer check e2e", () => {
  let child: ChildProcess;
  let jev: Server;
  let home: string;
  let dataDir: string;
  let claudeModeFile: string;
  let stderr = "";
  /** What the fake Jev answers next: a probability, or an HTTP status. */
  let jevAnswer: { noul: number } | { status: number } = { noul: 0.9 };
  const jevRequests: Array<{ authorization?: string; path?: string; body: any }> = [];

  const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
  };
  const getBot = async (id: string) => (await api("GET", "/api/bots")).body.bots.find((bot: any) => bot.id === id);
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
  const writingBot = async (name: string) => {
    const bot = (await api("POST", "/api/bots", { name })).body.bot;
    const patched = await api("PATCH", `/api/bots/${bot.id}`, { tier: "writing", enginePin: false });
    expect(patched.status).toBe(200);
    return patched.body.bot;
  };
  const texts = (messages: any[]) => messages.filter((message) => message.role === "bot" && message.kind === "text").map((message) => message.text);
  const events = async (threadId: string) =>
    (await api("GET", `/api/threads/${threadId}/events?limit=500`)).body.entries.filter((entry: any) => entry.kind === "runtime").map((entry: any) => entry.data);
  const checks = async (threadId: string) => (await events(threadId)).filter((event: any) => event.type === "turn.answer_check");
  const ledger = () => {
    const dir = join(dataDir, "usage");
    if (!existsSync(dir)) return [];
    return readdirSync(dir).flatMap((file) => readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
  };

  beforeAll(async () => {
    for (const fake of [FAKE_CLAUDE, FAKE_ACP]) chmodSync(fake, 0o755);
    jev = createServer((req, res) => {
      let data = "";
      req.on("data", (chunk) => (data += chunk));
      req.on("end", () => {
        const body = JSON.parse(data || "{}");
        jevRequests.push({ authorization: req.headers.authorization, path: req.url, body });
        if ("status" in jevAnswer) {
          res.writeHead(jevAnswer.status, { "content-type": "application/json" }).end(JSON.stringify({ error: "overloaded" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          model: "jev-1.13.0",
          answers: { addresses: { type: "noul", noul: jevAnswer.noul } },
          usage: { input_tokens: 310, output_tokens: 20 },
        }));
      });
    });
    await new Promise<void>((ready) => jev.listen(0, "127.0.0.1", ready));
    const jevUrl = `http://127.0.0.1:${(jev.address() as AddressInfo).port}`;

    home = mkdtempSync(join(tmpdir(), "omb-jev-check-"));
    dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    claudeModeFile = join(home, "claude-mode");
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: {
        fakeClaude: { driver: "claudeAgent", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } },
        fakeGrok: { driver: "grokAgent", config: { cli: FAKE_ACP, fullAuto: true } },
        fakeGrokTwo: { driver: "grokAgent", config: { cli: FAKE_ACP, fullAuto: true } },
      },
      engineTiers: { ladders: { writing: [{ engine: "claudeAgent" }, { engine: "grokAgent" }] } },
    }));
    mkdirSync(join(home, ".grok"), { recursive: true });
    writeFileSync(join(home, ".grok", "auth.json"), "{}");
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_TEST_INTERNAL_CAPABILITY_KEY: CAPABILITY_KEY, OMB_MODEL_LEVELS_REFRESH: "0",
        FAKE_CLAUDE_MODE_FILE: claudeModeFile, TYPESAFE_API_KEY: FAKE_KEY, OMB_TEST_JEV_BASE_URL: jevUrl },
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
  }, 30_000);

  beforeEach(async () => {
    rmSync(claudeModeFile, { force: true });
    jevRequests.length = 0;
    jevAnswer = { noul: 0.9 };
    for (const id of ["fakeClaude", "fakeGrok", "fakeGrokTwo"]) await api("DELETE", `/api/engine-tiers/engines/${id}/rest`);
  });

  afterAll(async () => {
    child?.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) return resolve();
      child.on("close", () => resolve());
      setTimeout(() => (child.kill("SIGKILL"), resolve()), 5_000).unref?.();
    });
    await new Promise((done) => jev?.close(done));
    rmSync(home, { recursive: true, force: true });
  });

  it("is off by default: a failover turn asks Jev nothing", async () => {
    expect((await api("GET", "/api/jev/answer-checks")).body).toMatchObject({ enabled: false, threshold: 0.35, keySet: true });
    const bot = await writingBot("Default off");
    writeFileSync(claudeModeFile, "usage-limit");
    const messages = await turn(bot.id, "Draft the memo.");
    expect(texts(messages)).toContain("hello from fake acp");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(jevRequests).toEqual([]);
    expect(await checks(bot.threadId)).toEqual([]);
  }, 60_000);

  it("refuses a bot's capability token and never returns the key", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Token holder" })).body.bot;
    const minted = await fetch(`${BASE}/api/testing/internal-capability`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-openmausbot-test-capability": CAPABILITY_KEY },
      body: JSON.stringify({ botId: bot.id, threadId: bot.threadId }),
    });
    const { token } = await minted.json() as { token: string };
    const refused = await api("PUT", "/api/jev/answer-checks", { enabled: true }, { authorization: `Bearer ${token}` });
    expect(refused.status).toBe(403);
    const view = await api("GET", "/api/jev/answer-checks");
    expect(view.text).not.toContain(FAKE_KEY);
    expect(view.body.enabled).toBe(false);
  });

  it("keeps a reply Jev scores well, sending only the scrubbed text, and books the check", async () => {
    expect((await api("PUT", "/api/jev/answer-checks", { enabled: true })).status).toBe(200);
    const bot = await writingBot("Well answered");
    writeFileSync(claudeModeFile, "usage-limit");
    const messages = await turn(bot.id, "Send the notes to jane@example.com and call +1 305 555 0142.");
    expect(texts(messages)).toEqual(["hello from fake acp"]);
    await waitFor(async () => (await checks(bot.threadId)).length === 1, "the answer check");
    expect((await checks(bot.threadId))[0]).toMatchObject({ decision: "keep", probability: 0.9, threshold: 0.35, model: "jev-1.13.0" });

    expect(jevRequests).toHaveLength(1);
    expect(jevRequests[0]!.path).toBe("/v1/systemone");
    expect(jevRequests[0]!.authorization).toBe(`Bearer ${FAKE_KEY}`);
    expect(jevRequests[0]!.body.model).toBe("jev-latest");
    expect(jevRequests[0]!.body.questions.addresses).toMatchObject({ type: "noul", instructions: "This reply addresses the person's request" });
    const sent = JSON.stringify(jevRequests[0]!.body.state);
    expect(sent).toContain("hello from fake acp");
    expect(sent).not.toContain("jane@example.com");
    expect(sent).not.toContain("555");
    expect(stderr).not.toContain(FAKE_KEY);

    await waitFor(() => ledger().some((row: any) => row.threadId === bot.threadId && row.source === "jev"), "the Jev ledger row");
    expect(ledger().find((row: any) => row.threadId === bot.threadId && row.source === "jev"))
      .toMatchObject({ driverKind: "jev", model: "jev-1.13.0", input: 310, output: 0 });
    const summary = await api("GET", "/api/usage?groupBy=engine");
    if (summary.status === 200) expect(summary.body.groups.find((group: any) => group.key === "engine:jev")?.turns ?? 0).toBe(0);
  }, 60_000);

  it("reruns a low-scoring reply once on the next rung of the same class", async () => {
    expect((await api("PUT", "/api/jev/answer-checks", { enabled: true })).status).toBe(200);
    jevAnswer = { noul: 0.05 };
    const bot = await writingBot("Poorly answered");
    writeFileSync(claudeModeFile, "usage-limit");
    await turn(bot.id, "Draft the agenda.");
    await waitFor(async () => (await checks(bot.threadId)).length >= 1, "the answer check");
    const first = (await checks(bot.threadId))[0];
    expect(first).toMatchObject({ decision: "rerun", probability: 0.05, rerunTo: { instanceId: "fakeGrokTwo" } });
    // The rerun's reply lands, and is not checked a second time by Jev.
    await waitFor(async () => texts((await getBot(bot.id)).messages).filter((text: string) => text === "hello from fake acp").length >= 2 &&
      !(await getBot(bot.id)).busy, "the rerun's reply");
    await waitFor(async () => (await checks(bot.threadId)).length === 2, "the rerun's record");
    expect((await checks(bot.threadId))[1]).toMatchObject({ decision: "skipped", reason: "rechecked" });
    expect(jevRequests).toHaveLength(1);
  }, 60_000);

  it("skips when Jev fails, and the turn still stands", async () => {
    expect((await api("PUT", "/api/jev/answer-checks", { enabled: true })).status).toBe(200);
    jevAnswer = { status: 529 };
    const bot = await writingBot("Jev down");
    writeFileSync(claudeModeFile, "usage-limit");
    const messages = await turn(bot.id, "Draft the summary.");
    expect(texts(messages)).toEqual(["hello from fake acp"]);
    expect(messages.filter((message) => message.kind === "activity" && message.tool?.ok === false)).toEqual([]);
    await waitFor(async () => (await checks(bot.threadId)).length === 1, "the skipped check");
    expect((await checks(bot.threadId))[0]).toMatchObject({ decision: "skipped", reason: "error", costUsd: 0 });
    expect((await getBot(bot.id)).busy).toBe(false);
  }, 60_000);
});
