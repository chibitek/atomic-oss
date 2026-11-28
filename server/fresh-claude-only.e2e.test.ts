// A fresh install where the only engine is Claude Code, installed and signed
// in from the setup wizard after Atomic first started: the product's own
// default fleet (Atomic Engine, `atomic acp`, among it, never installed on
// Windows), nothing else on PATH. Chatting with Chibi must answer through
// Claude, never with "`atomic acp` isn't installed".
//
// POSIX-gated like the other CLI e2es (the fake Claude is a shebang script);
// the routing it proves is the same on Windows.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const posixOnly = describe.skipIf(process.platform === "win32");

posixOnly("fresh install with only Claude Code", () => {
  let child: ChildProcess;
  let home: string;
  let bin: string;
  let stderr = "";

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const bots = async () => (await api("GET", "/api/bots")).body.bots as any[];
  const waitFor = async (predicate: () => Promise<boolean> | boolean, what: string, ms = 45_000) => {
    const deadline = Date.now() + ms;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}. stderr: ${stderr.slice(-3000)}`);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  };

  beforeAll(async () => {
    chmodSync(FAKE_CLAUDE, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-fresh-claude-"));
    bin = join(home, "bin");
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(home, ".atomic-app"), { recursive: true });
    // No `instances`: the product's default fleet, Atomic Engine included.
    writeFileSync(join(home, ".atomic-app", "config.json"), "{}\n");
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: {
        // Only this folder, node and the system: no claude yet, no `atomic`,
        // and none of the CLIs installed on the machine running the test.
        PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
        OMB_HOST_PATH_SCAN: "off",
        HOME: home,
        USERPROFILE: home,
        OMB_PORT: String(PORT),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr!.on("data", (chunk) => (stderr += chunk));
    child.stdout!.on("data", (chunk) => (stderr += chunk));
    await waitFor(async () => {
      if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}. output:\n${stderr}`);
      try {
        return (await fetch(`${BASE}/api/health`)).ok;
      } catch {
        return false;
      }
    }, "the server", 30_000);
  }, 40_000);

  afterAll(async () => {
    child?.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) return resolve();
      child.on("close", () => resolve());
      setTimeout(() => (child.kill("SIGKILL"), resolve()), 5_000).unref?.();
    });
    rmSync(home, { recursive: true, force: true });
  });

  it("answers Chibi through Claude once the wizard has installed it, never through the missing Atomic Engine", async () => {
    // First start: nothing is installed, and Atomic Engine is unavailable.
    const before = (await api("GET", "/api/instances")).body.instances as any[];
    expect(before.find((instance) => instance.instanceId === "atomic-engine")?.snapshot.state).toBe("unavailable");

    // The wizard installs Claude Code and signs in (the fake reports signed in).
    symlinkSync(FAKE_CLAUDE, join(bin, "claude"));
    await waitFor(async () => {
      const instances = (await api("GET", "/api/instances")).body.instances as any[];
      return instances.some((instance) => instance.driverKind === "claudeAgent" && instance.snapshot.state === "available");
    }, "Claude to be found");

    const chibi = (await bots()).find((bot) => bot.builtin === "chibi");
    expect(chibi).toBeTruthy();
    const countBefore = chibi.messages.length;
    const sent = await api("POST", `/api/bots/${chibi.id}/messages`, { text: "Hello Chibi" });
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    // the person's message, then whatever the turn produced
    await waitFor(async () => {
      const bot = (await bots()).find((entry) => entry.id === chibi.id);
      return !bot.busy && bot.messages.length >= countBefore + 2;
    }, "Chibi's turn to finish");
    const bot = (await bots()).find((entry) => entry.id === chibi.id);
    const transcript = bot.messages.map((message: any) => `${message.role}/${message.kind}: ${message.text ?? ""}`).join("\n");
    expect(transcript).not.toMatch(/atomic acp/);
    expect(transcript).not.toMatch(/isn't installed/);
    const thread = bot.tasks.find((task: any) => task.threadId === bot.threadId);
    expect(thread.modelSelection.instanceId, transcript).toBe("claude");
    expect(bot.messages.some((message: any) => message.role === "bot" && message.kind === "text" && !(message.text ?? "").startsWith("Hi, I'm")), transcript).toBe(true);
  }, 90_000);

  it("fails over silently when a bot is pinned to an engine that is not installed", async () => {
    // A Chibi that was put on Atomic Engine (an earlier install, an imported
    // team, a person's pick) on a PC where `atomic` was never installed.
    const chibi = (await bots()).find((bot) => bot.builtin === "chibi");
    const pinned = await api("PATCH", `/api/bots/${chibi.id}`, { modelSelection: { instanceId: "atomic-engine", model: "agent-default" } });
    expect(pinned.status, JSON.stringify(pinned.body)).toBe(200);
    expect(pinned.body.bot.enginePin).toBe(true);
    const fresh = await api("POST", `/api/bots/${chibi.id}/tasks`, {});
    const threadId = fresh.body?.task?.threadId ?? fresh.body?.threadId ?? (await bots()).find((bot) => bot.id === chibi.id).threadId;
    const countBefore = (await bots()).find((bot) => bot.id === chibi.id).messages.length;
    const sent = await api("POST", `/api/bots/${chibi.id}/messages`, { text: "Hello again", threadId });
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    await waitFor(async () => {
      const bot = (await bots()).find((entry) => entry.id === chibi.id);
      return !bot.busy && bot.messages.length >= countBefore + 2;
    }, "Chibi's turn to finish");
    const bot = (await bots()).find((entry) => entry.id === chibi.id);
    const transcript = bot.messages.slice(countBefore).map((message: any) => `${message.role}/${message.kind}: ${message.text ?? ""}`).join("\n");
    expect(transcript).not.toMatch(/atomic acp|isn't installed/);
    expect(bot.messages.slice(countBefore).some((message: any) => message.role === "bot" && message.kind === "text"), transcript).toBe(true);
    // The pin stays: Atomic Engine runs again once it is installed.
    expect(bot.modelSelection.instanceId).toBe("atomic-engine");
  }, 90_000);
});
