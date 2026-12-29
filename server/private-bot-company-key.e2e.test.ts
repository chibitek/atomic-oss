// A Private Bot on a company pay-per-use connection, through the real server
// and a loopback model endpoint: it asks before the first paid request and
// spends nothing until the person says yes.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { removeTempDir } from "./testing/cleanup.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;

/** The parts of the API's answers this test reads. */
interface ApiBody {
  error?: string;
  bot?: { id: string };
  bots?: { id: string; messages: { role: string; text?: string }[] }[];
  instances?: { instanceId: string; models?: { default?: string } }[];
}

describe("Private Bot on a company pay-per-use key", () => {
  let child: ChildProcess;
  let upstream: Server;
  let home: string;
  let botId = "";
  let stderr = "";
  let paidRequests = 0;

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${BASE}${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as ApiBody };
  };
  const send = (text: string) => api("POST", `/api/bots/${botId}/messages`, { text });
  const replies = async () => {
    const bot = (await api("GET", "/api/bots")).body.bots?.find((entry) => entry.id === botId);
    return (bot?.messages ?? []).filter((message) => message.role === "bot" && message.text === "Synthetic answer.").length;
  };
  const answer = (action: "keep-going" | "pause") => api("POST", `/api/personal-bot/pay-per-use/${action}`, {});

  beforeAll(async () => {
    upstream = createServer((request, response) => {
      request.resume();
      if (request.url?.includes("models")) {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ object: "list", data: [{ id: "synthetic-model" }] }));
        return;
      }
      paidRequests += 1;
      response.setHeader("content-type", "text/event-stream");
      response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Synthetic answer." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`;
    home = mkdtempSync(join(tmpdir(), "omb-private-company-key-"));
    mkdirSync(join(home, ".atomic-app"), { recursive: true });
    writeFileSync(join(home, ".atomic-app", "config.json"), JSON.stringify({ instances: {
      pod: { driver: "openai-compat", displayName: "Sample pod", config: { url, model: "synthetic-model" }, environment: { OPENAI_COMPAT_API_KEY: "synthetic" } },
    } }));
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."), stdio: ["ignore", "ignore", "pipe"],
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT), OMB_MODEL_LEVELS_REFRESH: "0" },
    });
    child.stderr!.on("data", (chunk) => (stderr += chunk));
    await vi.waitFor(async () => {
      if (child.exitCode !== null) throw new Error(`server exited. stderr:\n${stderr}`);
      const instances = await api("GET", "/api/instances").catch(() => undefined);
      expect(instances?.body.instances?.find((entry) => entry.instanceId === "pod")?.models?.default).toBe("synthetic-model");
    }, { timeout: 45_000, interval: 200 });
    botId = (await api("POST", "/api/personal-bot", { name: "Sample Private Bot" })).body.bot!.id;
    expect((await api("PATCH", `/api/bots/${botId}/model`, { instanceId: "pod", model: "synthetic-model" })).status).toBe(200);
  }, 60_000);

  afterAll(async () => {
    if (child && child.exitCode === null) {
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), 5_000);
      await closed;
      clearTimeout(force);
    }
    upstream?.closeAllConnections();
    upstream?.close();
    if (home) await removeTempDir(home);
  });

  it("asks first, spends nothing until the yes, then answers, and a pause stops it again", async () => {
    paidRequests = 0;
    const asked = await send("Hello.");
    expect(asked.status).toBe(409);
    expect(asked.body.error).toMatch(/choose Use company key/);
    expect(paidRequests).toBe(0);

    expect((await answer("keep-going")).status).toBe(200);
    expect((await send("Hello again.")).status).toBe(202);
    await expect.poll(replies, { timeout: 15_000 }).toBe(1);
    expect(paidRequests).toBeGreaterThan(0);

    expect((await answer("pause")).status).toBe(200);
    const spent = paidRequests;
    const paused = await send("One more.");
    expect(paused.status).toBe(409);
    expect(paused.body.error).toMatch(/^Pay-per-use is off until/);
    expect(paidRequests).toBe(spent);
  }, 45_000);

  it("does not let a yes to a personal key cover the company's", async () => {
    expect((await api("DELETE", "/api/personal-bot/pay-per-use/pause")).status).toBe(200);
    await api("PUT", "/api/engine-owners/pod", { owner: "personal" });
    expect((await send("On my own key.")).status).toBe(409);
    expect((await answer("keep-going")).status).toBe(200);
    await api("PUT", "/api/engine-owners/pod", { owner: "company" });
    const spent = paidRequests;
    const asked = await send("Back on the company key.");
    expect(asked.status).toBe(409);
    expect(asked.body.error).toMatch(/choose Use company key/);
    expect(paidRequests).toBe(spent);
  }, 45_000);
});
