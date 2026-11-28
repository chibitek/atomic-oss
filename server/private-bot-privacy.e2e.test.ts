// The Private Bot is private, through the real server
// (docs/chibitek/team-room-and-personal-bot.md, "Private Bot privacy").
//
// The owner at this computer creates a Private Bot and tells it something.
// Then every read path is checked as an Administrator's session on the same
// workspace (signed in with email, not the owner), as a device the owner
// paired with a code (no account on the session), and as the owner: lists,
// transcripts, search, usage, decisions, the Private Bot's settings, the
// company-document check and team exports. Only the owner and their paired
// device ever see it.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SessionRegistry } from "./sessions.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLI = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 38800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const posixOnly = describe.skipIf(process.platform === "win32");
const ADMIN = "administrator@example.test";
const MEMBER = "member@example.test";
const CAPABILITY_KEY = "private-bot-privacy-e2e-capability-key-0123456789";
const SECRET = "ZEBRA-PRIVATE-7731 my sister's surprise party";

let child: ChildProcess;
let home: string;
let data: string;
let log = "";
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};

const api = async (method: string, path: string, body?: unknown, as?: string): Promise<{ status: number; body: any; text: string }> => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(as ? { authorization: `Bearer ${tokens[as]}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: any = {};
  try { parsed = JSON.parse(text); } catch { parsed = {}; }
  return { status: res.status, body: parsed, text };
};

async function waitFor<T>(check: () => Promise<T | null | false>, ms = 30_000): Promise<T | null> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

posixOnly("the Private Bot is seen by its owner only", () => {
  beforeAll(async () => {
    chmodSync(FAKE_CLI, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-private-bot-"));
    data = join(home, ".atomic-app");
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, "config.json"), JSON.stringify({
      signIn: { admins: [ADMIN], members: [MEMBER] },
      instances: { personalAcp: { driver: "customAcp", displayName: "Personal AI", config: { cli: FAKE_CLI } } },
    }));
    const registry = new SessionRegistry({ file: join(data, "sessions.json"), emailScopes: (email) => (email === ADMIN ? ["admin", "client"] : ["client"]) });
    tokens.administrator = registry.issue({ label: "Administrator's laptop", email: ADMIN, scopes: ["admin", "client"] }).token;
    // Someone else signed in to this workspace from their own device.
    tokens.member = registry.issue({ label: "Teammate's laptop", email: MEMBER, scopes: ["client"] }).token;
    // A device the owner paired with a code: no account on the session.
    tokens.phone = registry.issue({ label: "Owner's iPhone", scopes: ["admin", "client"] }).token;
    registry.close();
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: {
        ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
        HOME: home, USERPROFILE: home, OMB_PORT: String(PORT), OMB_WEBHOOK_PORT: String(PORT + 1),
        OMB_TEST_INTERNAL_CAPABILITY_KEY: CAPABILITY_KEY,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (chunk) => { log += String(chunk); });
    child.stderr?.on("data", (chunk) => { log += String(chunk); });
    const up = await waitFor(async () => (await fetch(`${BASE}/api/bots`).then((res) => res.ok).catch(() => false)), 60_000);
    expect(up, log.slice(-3_000)).toBe(true);

    // The owner, at this computer, marks an AI account Personal, makes a
    // Private Bot and tells it something.
    const ready = await waitFor(async () => {
      const instances = (await api("GET", "/api/instances")).body.instances as any[] | undefined;
      return Boolean(instances?.find((instance) => instance.instanceId === "personalAcp")?.models?.default);
    }, 60_000);
    expect(ready, log.slice(-3_000)).toBe(true);
    const owned = await api("PUT", "/api/engine-owners/personalAcp", { owner: "personal" });
    expect(owned.status, owned.text).toBe(200);
    const created = await api("POST", "/api/personal-bot", { name: "Sunny" });
    expect(created.status, created.text).toBe(201);
    ids.private = created.body.bot.id;
    ids.privateThread = created.body.bot.threadId;
    const sent = await api("POST", `/api/bots/${ids.private}/messages`, { text: SECRET, threadId: ids.privateThread });
    expect(sent.status, sent.text).toBe(202);
    const stored = await waitFor(async () => {
      const { body } = await api("GET", `/api/threads/${ids.privateThread}/messages`);
      return (body.messages ?? []).some((message: any) => message.role === "user" && message.text?.includes("ZEBRA-PRIVATE-7731"));
    });
    expect(stored, log.slice(-3_000)).toBe(true);
  }, 120_000);

  afterAll(async () => {
    if (child) await waitForExit(child, { signal: "SIGTERM" });
    if (home) await removeTempDir(home);
  });

  it("lists it for the owner and their paired device, never for an Administrator", async () => {
    const owner = await api("GET", "/api/bots?messages=5");
    expect(owner.body.bots.map((bot: any) => bot.id)).toContain(ids.private);
    const phone = await api("GET", "/api/bots?messages=5", undefined, "phone");
    expect(phone.body.bots.map((bot: any) => bot.id)).toContain(ids.private);
    const administrator = await api("GET", "/api/bots?messages=5", undefined, "administrator");
    expect(administrator.status).toBe(200);
    expect(administrator.body.bots.map((bot: any) => bot.id)).not.toContain(ids.private);
    for (const hidden of [ids.private, ids.privateThread, "ZEBRA-PRIVATE-7731", "Sunny"]) expect(administrator.text).not.toContain(hidden);
  });

  it("answers an Administrator about its threads exactly as about a thread that does not exist", async () => {
    expect((await api("GET", `/api/threads/${ids.privateThread}/messages`, undefined, "administrator")).status).toBe(404);
    expect((await api("GET", `/api/threads/${ids.privateThread}/export`, undefined, "administrator")).status).toBe(404);
    expect((await api("GET", `/api/bots/${ids.private}`, undefined, "administrator")).status).toBe(404);
    expect((await api("POST", `/api/bots/${ids.private}/messages`, { text: "hello" }, "administrator")).status).toBe(404);
    expect((await api("GET", `/api/threads/${ids.privateThread}/messages`, undefined, "phone")).status).toBe(200);
  });

  it("keeps it out of an Administrator's search, and finds it for the owner", async () => {
    const owner = await api("GET", "/api/search?q=ZEBRA-PRIVATE-7731");
    expect(owner.text).toContain(ids.privateThread);
    const administrator = await api("GET", "/api/search?q=ZEBRA-PRIVATE-7731", undefined, "administrator");
    expect(administrator.status).toBe(200);
    expect(administrator.text).not.toContain(ids.privateThread);
    expect(administrator.text).not.toContain("ZEBRA-PRIVATE-7731");
  });

  it("shows an Administrator company usage and decisions only", async () => {
    const usage = await api("GET", "/api/usage?from=2020-01-01&to=2020-06-01&owner=personal", undefined, "administrator");
    expect(usage.status, usage.text).toBe(200);
    expect(usage.text).not.toContain(ids.private);
    const decisions = await api("GET", "/api/decisions", undefined, "administrator");
    expect(decisions.status).toBe(200);
    expect(decisions.text).not.toContain(ids.privateThread);
  });

  it("lets only the owner see or change the Private Bot's settings", async () => {
    const view = await api("GET", "/api/personal-bot", undefined, "administrator");
    expect(view.status).toBe(200);
    expect(view.body).not.toHaveProperty("botId");
    expect(view.body.ownedByAnother).toBe(true);
    expect((await api("PUT", "/api/personal-bot/settings", { readWorkMemory: false }, "administrator")).status).toBe(403);
    expect((await api("POST", "/api/personal-bot/company-check", { items: [{ name: "x", text: "y" }] }, "administrator")).status).toBe(403);
    const owner = await api("GET", "/api/personal-bot");
    expect(owner.body).toMatchObject({ botId: ids.private, readWorkMemory: true });
  });

  it("never puts it in a team export", async () => {
    const manifest = await api("POST", "/api/teams/export", { name: "Team" });
    expect(manifest.status, manifest.text).toBe(200);
    expect(manifest.text).not.toContain(ids.private);
    const backup = await api("POST", "/api/teams/export", { format: "backup", name: "Team" }, "administrator");
    expect(backup.status, backup.text).toBe(200);
    expect(backup.text).not.toContain("ZEBRA-PRIVATE-7731");
    expect(backup.text).not.toContain(ids.private);
  });

  it("keeps its words out of server.log", () => {
    expect(log).not.toContain("ZEBRA-PRIVATE-7731");
    expect(log).toContain("text=(private)");
  });

  it("answers the company-document check for the owner, on this computer", async () => {
    const asked = await api("POST", "/api/personal-bot/company-check", { items: [{ name: "memo.txt", text: "INTERNAL USE ONLY. Do not distribute." }] });
    expect(asked.status, asked.text).toBe(200);
    expect(asked.body).toMatchObject({ company: true, items: ["memo.txt"], reasons: ["confidential"] });
    const personal = await api("POST", "/api/personal-bot/company-check", { items: [{ name: "list.txt", text: "eggs and milk" }] });
    expect(personal.body).toMatchObject({ company: false });
  });

  describe("Share with Chibi", () => {
    const share = (threadId: string, as?: string, headers: Record<string, string> = {}) =>
      fetch(`${BASE}/api/personal-bot/share-to-chibi`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(as ? { authorization: `Bearer ${tokens[as]}` } : {}), ...headers },
        body: JSON.stringify({ threadId }),
      }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) as any }));
    const chibi = async () => (await api("GET", "/api/bots")).body.bots.find((bot: any) => bot.builtin === "chibi");
    const auditRows = () => {
      const dir = join(data, "admin-activity");
      if (!existsSync(dir)) return [] as any[];
      return readdirSync(dir).flatMap((file) => readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
    };

    it("refuses anyone but the owner, and the Private Bot itself, before anything is copied", async () => {
      const threadsBefore = (await chibi()).tasks.length;
      expect((await share(ids.privateThread, "administrator")).status).toBe(403);
      expect((await share(ids.privateThread, "member")).status).toBe(403);
      const minted = await fetch(`${BASE}/api/testing/internal-capability`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-openmausbot-test-capability": CAPABILITY_KEY },
        body: JSON.stringify({ botId: ids.private, threadId: ids.privateThread }),
      });
      expect(minted.status).toBe(201);
      const botToken = ((await minted.json()) as { token: string }).token;
      expect((await share(ids.privateThread, undefined, { authorization: `Bearer ${botToken}` })).status).toBe(403);
      // A thread that is not the Private Bot's is not shared either.
      expect((await share((await chibi()).threadId)).status).toBe(404);
      expect((await chibi()).tasks.length).toBe(threadsBefore);
      expect(auditRows().filter((row) => row.action === "visibility.share-to-chibi")).toEqual([]);
    });

    it("gives Chibi a new thread with a readable copy, starts no turn and leaves the original as it was", async () => {
      const settled = await waitFor(async () => {
        const bot = (await api("GET", "/api/bots")).body.bots.find((candidate: any) => candidate.id === ids.private);
        return bot && !bot.busy;
      });
      expect(settled, log.slice(-3_000)).toBe(true);
      const original = (await api("GET", `/api/threads/${ids.privateThread}/messages`)).body.messages;
      const shared = await share(ids.privateThread);
      expect(shared.status, JSON.stringify(shared.body)).toBe(201);
      const after = await chibi();
      expect(shared.body.botId).toBe(after.id);
      expect(shared.body.title).toMatch(/^Shared from Sunny: /);
      const task = after.tasks.find((candidate: any) => candidate.threadId === shared.body.threadId);
      expect(task.title).toBe(shared.body.title);
      // The person's main Chibi conversation stays the one they had open.
      expect(after.threadId).not.toBe(shared.body.threadId);

      const copy = (await api("GET", `/api/threads/${shared.body.threadId}/messages`)).body.messages as any[];
      expect(copy).toHaveLength(1);
      expect(copy[0]).toMatchObject({ role: "user", kind: "text", origin: "import" });
      expect(copy[0].text).toMatch(/shared this conversation from their Private Bot, Sunny, on /);
      expect(copy[0].text).toContain("ZEBRA-PRIVATE-7731");
      expect(copy[0].text).toMatch(/\] Sunny:\n/);

      // No Chibi turn: nothing answers in the new thread.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect((await api("GET", `/api/threads/${shared.body.threadId}/messages`)).body.messages).toHaveLength(1);
      expect((await chibi()).tasks.find((candidate: any) => candidate.threadId === shared.body.threadId)?.busy ?? false).toBe(false);

      // The original is untouched and still the owner's alone.
      expect((await api("GET", `/api/threads/${ids.privateThread}/messages`)).body.messages).toEqual(original);
      expect((await api("GET", `/api/threads/${ids.privateThread}/messages`, undefined, "administrator")).status).toBe(404);

      const rows = auditRows().filter((row) => row.action === "visibility.share-to-chibi");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ category: "visibility", target: { kind: "thread", id: shared.body.threadId }, actor: { kind: "loopback" } });
      expect(rows[0].after).toMatchObject({ sharedFrom: "Private Bot", sourceThreadId: ids.privateThread });
      expect(JSON.stringify(rows[0])).not.toContain("ZEBRA-PRIVATE-7731");
    });
  });
});
