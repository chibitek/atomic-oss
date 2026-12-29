// Real harness + its isolated fake-engine launcher. A message typed while a
// Claude bot is finishing its answer can miss the running model call; the
// CLI then answers it as a turn of its own on the same process, with the
// tools (and tokens) it was launched with. That answer's tool calls must
// still be authorized.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { launchVerificationServer, runControlOmb, type VerificationServer } from "../scripts/control-omb.ts";
import { handleToolCall, request } from "../scripts/mcp-server.ts";

describe("a steer the CLI answers after its result", () => {
  let session: VerificationServer;
  let evidence: Array<Record<string, unknown>>;
  let gate: string;
  let received: string;

  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${session.info.url}${path}`, {
      method, headers: { "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const result = { status: response.status, body: await response.json() as any };
    if (method !== "GET") evidence.push({ method, path, body, status: result.status });
    return result;
  };
  const tool = async (name: string, args: Record<string, unknown>) => {
    const result: any = await handleToolCall(name, args, (path, options) => request(path, options, session.info.url));
    evidence.push({ tool: name, args, result });
    return result;
  };
  const control = async (args: string[]) => {
    const result = await runControlOmb([...args, "--url", session.info.url]);
    evidence.push({ command: args, result });
    return result as any;
  };

  beforeEach(async () => {
    session = await launchVerificationServer();
    evidence = [{ fixture: session.info }];
    gate = join(session.info.dataDir, "finish.gate");
    received = join(session.info.dataDir, "steer-received");
    const wrapper = join(session.info.dataDir, "late-steer-claude.mjs");
    const fake = pathToFileURL(join(process.cwd(), "server/testing/fake-claude-cli.ts")).href;
    writeFileSync(wrapper, [
      "#!/usr/bin/env node",
      'process.env.FAKE_CLAUDE_MODE = "slow";',
      `process.env.FAKE_CLAUDE_SLOW_FINISH_GATE = ${JSON.stringify(gate)};`,
      `process.env.FAKE_CLAUDE_STEER_RECEIVED = ${JSON.stringify(received)};`,
      'process.env.FAKE_CLAUDE_STEER_AFTER_RESULT = "1";',
      `process.env.FAKE_CLAUDE_STEER_TOOL = ${JSON.stringify(JSON.stringify({ name: "memory_update", arguments: { action: "append", text: "Use the work mailbox for Outlook tasks." } }))};`,
      `await import(${JSON.stringify(fake)});`,
    ].join("\n"), { mode: 0o700 });
    expect((await api("PATCH", "/api/instances/claude", { cli: wrapper })).status).toBe(200);
  }, 30_000);

  afterEach(async () => {
    if (!session) return;
    const evidencePath = `${session.info.logPath}.json`;
    writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
    console.info(JSON.stringify({ ...session.info, evidencePath }));
    await session.close();
  });

  it("keeps memory_update authorized when the steer is answered after the first result", async () => {
    const bot = (await tool("create_bot", { name: "Mailbox fixture" })).bot;
    writeFileSync(gate, "open");
    await control(["send", "--bot", bot.id, "--text", "Warm up"]);
    expect((await control(["wait", "--bot", bot.id, "--timeout", "20"])).status).toBe("settled");
    // The owner changed the bot's settings mid-conversation in the report.
    expect((await api("PATCH", `/api/bots/${bot.id}`, { mcpServers: [] })).status).toBe(200);
    rmSync(gate);

    await control(["send", "--bot", bot.id, "--text", "Try again"]);
    await expect.poll(async () => (await tool("list_bots", {})).bots.find((b: any) => b.id === bot.id)?.busy, { timeout: 10_000 }).toBe(true);
    const steer = await api("POST", `/api/bots/${bot.id}/messages`, { text: "Use the work mailbox for Outlook tasks.", threadId: bot.threadId, followUp: "steer" });
    expect(steer.body).toMatchObject({ steered: true });
    await expect.poll(() => existsSync(received), { timeout: 10_000 }).toBe(true);
    writeFileSync(gate, "finish");
    expect((await control(["wait", "--bot", bot.id, "--timeout", "20"])).status).toBe("settled");

    const messages = (await control(["messages", "--bot", bot.id, "--limit", "20"])).messages as any[];
    evidence.push({ transcript: messages });
    const reply = messages.find((message) => typeof message.text === "string" && message.text.startsWith("reply to steer:"));
    expect(reply?.text).toContain("memory_update: ok");
    expect(JSON.stringify(messages)).not.toMatch(/unauthorized/i);
    const memory = (await api("GET", `/api/bots/${bot.id}/memory`)).body.text as string;
    expect(memory).toContain("Use the work mailbox for Outlook tasks.");
  }, 60_000);

  it("tells the model why a refused tool call failed instead of a bare unauthorized", async () => {
    const response = await fetch(`${session.info.url}/api/internal/memory`, {
      method: "POST",
      headers: { authorization: "Bearer 00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff", "content-type": "application/json" },
      body: JSON.stringify({ action: "append", text: "never saved" }),
    });
    const body = await response.json() as { error: string };
    evidence.push({ refused: { status: response.status, body } });
    expect(response.status).toBe(401);
    expect(body.error).not.toBe("unauthorized");
    expect(body.error).toContain("tool access has expired");
    expect(body.error).toContain("next turn");
  }, 30_000);
});
