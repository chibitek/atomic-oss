import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createIntelligenceClient, IntelligenceError, resolveIntelligenceHelper, type IntelligenceClient } from "./apple-intelligence.ts";

// A stand-in for the Swift helper: same line protocol, scripted replies.
const FAKE_HELPER = String.raw`
const fs = require("node:fs");
const log = process.env.FAKE_LOG;
let buffer = "";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    const request = JSON.parse(line);
    if (log) fs.appendFileSync(log, line + "\n");
    const mode = process.env.FAKE_MODE;
    if (request.op === "availability") {
      if (mode === "off") send({ id: request.id, available: false, reason: "not-enabled", contextSize: 8192 });
      else send({ id: request.id, available: true, contextSize: 8192 });
    } else if (request.op === "respond") {
      if (mode === "error") send({ id: request.id, error: "guardrail-violation" });
      else if (mode === "exit") process.exit(3);
      else if (mode === "hang") {}
      else {
        process.stdout.write("not json\n");
        send({ id: "someone-else", text: "ignored" });
        send({ id: request.id, text: "echo: " + request.prompt });
      }
    } else if (request.op === "stream") {
      const whole = JSON.stringify(request.prompt);
      const out = JSON.stringify({ id: request.id, delta: "Hel" }) + "\n" + JSON.stringify({ id: request.id, delta: "lo" }) + "\n";
      process.stdout.write(out.slice(0, 7));
      setTimeout(() => {
        process.stdout.write(out.slice(7));
        send({ id: request.id, done: true, text: "Hello" });
      }, 10);
    }
  }
});
`;

const dir = mkdtempSync(join(tmpdir(), "atomic-intelligence-test-"));
const script = join(dir, "fake-helper.cjs");
writeFileSync(script, FAKE_HELPER);

let clients: IntelligenceClient[] = [];
const client = (env: Record<string, string> = {}, options: { requestTimeoutMs?: number; now?: () => number } = {}) => {
  Object.assign(process.env, env);
  const created = createIntelligenceClient({ command: process.execPath, args: [script], ...options });
  clients.push(created);
  return created;
};

afterEach(() => {
  for (const created of clients) created.dispose();
  clients = [];
  delete process.env.FAKE_MODE;
  delete process.env.FAKE_LOG;
});

describe("Atomic Intelligence protocol client", () => {
  it("reads availability and reuses it until it goes stale", async () => {
    const log = join(dir, `log-${Date.now()}-a`);
    let clock = 0;
    const helper = client({ FAKE_LOG: log }, { now: () => clock });
    expect(await helper.availability()).toEqual({ available: true, contextSize: 8192 });
    await helper.availability();
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
    clock = 60_000;
    await helper.availability();
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(2);
  });

  it("reports why Apple Intelligence is off", async () => {
    expect(await client({ FAKE_MODE: "off" }).availability()).toEqual({ available: false, reason: "not-enabled", contextSize: 8192 });
  });

  it("matches replies by id and skips lines that are not its own", async () => {
    const log = join(dir, `log-${Date.now()}-b`);
    const helper = client({ FAKE_LOG: log });
    expect(await helper.respond({ instructions: "Be brief.", prompt: "hi", maxTokens: 20 })).toBe("echo: hi");
    expect(JSON.parse(readFileSync(log, "utf8").trim())).toMatchObject({ op: "respond", instructions: "Be brief.", prompt: "hi", maxTokens: 20 });
  });

  it("streams deltas split across chunks, then the whole text", async () => {
    const deltas: string[] = [];
    expect(await client().stream({ instructions: "", prompt: "x" }, (delta) => deltas.push(delta))).toBe("Hello");
    expect(deltas).toEqual(["Hel", "lo"]);
  });

  it("turns a helper error into a readable IntelligenceError", async () => {
    const failure = await client({ FAKE_MODE: "error" }).respond({ instructions: "", prompt: "x" }).catch((error) => error);
    expect(failure).toBeInstanceOf(IntelligenceError);
    expect(failure.code).toBe("guardrail-violation");
    expect(failure.message).toBe("Apple Intelligence declined this request.");
  });

  it("fails a request in flight when the helper exits, and starts a new one next time", async () => {
    const helper = client({ FAKE_MODE: "exit" });
    await expect(helper.respond({ instructions: "", prompt: "x" })).rejects.toMatchObject({ code: "helper-failed" });
    process.env.FAKE_MODE = "";
    expect(await helper.respond({ instructions: "", prompt: "again" })).toBe("echo: again");
  });

  it("cancels on abort and on timeout", async () => {
    const log = join(dir, `log-${Date.now()}-c`);
    const helper = client({ FAKE_MODE: "hang", FAKE_LOG: log }, { requestTimeoutMs: 200 });
    const abort = new AbortController();
    const pending = helper.respond({ instructions: "", prompt: "x" }, abort.signal);
    setTimeout(() => abort.abort(), 30);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await expect(helper.respond({ instructions: "", prompt: "y" })).rejects.toMatchObject({ code: "timeout" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const ops = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line).op);
    expect(ops).toEqual(["respond", "cancel", "respond", "cancel"]);
  });

  it("answers unavailable without a helper, never spawning one", async () => {
    const helper = createIntelligenceClient({ command: null });
    expect(await helper.availability()).toEqual({ available: false, reason: "helper-missing", contextSize: 0 });
    await expect(helper.respond({ instructions: "", prompt: "x" })).rejects.toMatchObject({ code: "helper-missing" });
  });
});

describe("helper location", () => {
  it("exists only on Apple silicon Macs", () => {
    const env = { ATOMIC_INTELLIGENCE_HELPER: process.execPath };
    expect(resolveIntelligenceHelper(env, "linux", "x64", dir)).toBeNull();
    expect(resolveIntelligenceHelper(env, "darwin", "x64", dir)).toBeNull();
    expect(resolveIntelligenceHelper(env, "darwin", "arm64", dir)).toBe(process.execPath);
    expect(resolveIntelligenceHelper({}, "darwin", "arm64", dir)).toBeNull();
  });
});
