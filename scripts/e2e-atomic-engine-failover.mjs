// End to end: the packaged Atomic Engine, started the way Atomic starts it,
// with two of the person's accounts: a Claude subscription whose token has
// expired (its refresh token is no longer valid, so the refresh fails) and a
// second, valid subscription key. The turn must complete on the second
// account, and nothing the engine sends into the conversation may mention
// the failed credential, a warning, a sign-in hint or "hermes".
//
//   node scripts/e2e-atomic-engine-failover.mjs                 # the pinned package (CI)
//   ATOMIC_ENGINE_PYTHON=<python> ATOMIC_ENGINE_SRC=<checkout> node scripts/e2e-atomic-engine-failover.mjs
//
// The valid account is an OpenAI-compatible plan key served by a local fake
// provider (no real model is called). The expired Claude account is real
// Claude Code storage on disk: the engine reads it, finds the token expired,
// and its refresh is refused by Anthropic's token endpoint.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const data = mkdtempSync(join(tmpdir(), "Atomic engine (failover) "));
process.env.OMB_DATA_DIR = data;
const home = join(data, "home");
const engineHome = join(home, ".atomic");
const claudeDir = join(data, "claude-expired");
mkdirSync(engineHome, { recursive: true });
mkdirSync(claudeDir, { recursive: true });

const { atomicEngineAccounts } = await import("../server/atomic-engine-accounts.ts");
const { killCliTree, spawnCli } = await import("../server/procs.ts");

// The fake provider: the expired key is refused, the valid one answers "pong".
const requests = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    const auth = req.headers.authorization ?? "";
    requests.push({ url: req.url, valid: auth.endsWith("plan-key-valid") });
    if (!auth.endsWith("plan-key-valid")) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid API key: token has expired", type: "invalid_request_error" } }));
      return;
    }
    if (!req.url?.includes("/chat/completions")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "qwen3.7-plus", object: "model" }] }));
      return;
    }
    let stream = false;
    try { stream = JSON.parse(body).stream === true; } catch { /* not JSON */ }
    const id = "chatcmpl-e2e";
    if (!stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id, object: "chat.completion", created: 0, model: "qwen3.7-plus",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "pong" } }],
        usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 0, model: "qwen3.7-plus", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    res.write(chunk({ role: "assistant", content: "pong" }));
    res.write(chunk({}, "stop"));
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;

let failed = false;
try {
  // An expired Claude subscription, as Claude Code stores it on disk.
  writeFileSync(join(claudeDir, ".credentials.json"), JSON.stringify({ claudeAiOauth: {
    accessToken: "sk-ant-oat01-expired-e2e", refreshToken: "sk-ant-ort01-revoked-e2e",
    expiresAt: Date.now() - 3_600_000, scopes: ["user:inference"] } }));
  // The engine's own config: Claude first, as Erick's was.
  writeFileSync(join(engineHome, "config.yaml"), "model:\n  provider: anthropic\n  default: claude-sonnet-5\nmodel_catalog:\n  refresh_on_startup: false\n");

  // The accounts exactly as Atomic names them at launch.
  const { env: accountEnv, accounts } = atomicEngineAccounts({
    engineInstanceId: "atomic-engine",
    owner: () => "company",
    instances: {
      "atomic-engine": { driver: "customAcp", config: { cli: "atomic acp" } },
      "claude-expired": { driver: "claudeAgent", displayName: "Claude", account: "claude", config: { configDir: claudeDir } },
      plan: { driver: "openai-compat", displayName: "Qwen Coding Plan", account: "qwenCodingPlan",
        config: { url: baseUrl, model: "qwen3.7-plus" }, environment: { QWEN_CODING_PLAN_API_KEY: "plan-key-valid" } },
    },
  });
  console.log(`accounts: ${accounts.map((a) => `${a.label} (${a.provider})`).join(", ")}`);

  let command;
  let args;
  if (process.env.ATOMIC_ENGINE_PYTHON) {
    command = process.env.ATOMIC_ENGINE_PYTHON;
    args = ["-m", "hermes_cli.main", "acp"];
  } else {
    const { installAtomicEngine, managedAtomicEngine } = await import("../server/atomic-engine-runtime.ts");
    const { atomicEngineLaunch } = await import("../server/drivers/acp/custom.ts");
    await installAtomicEngine({ baseDir: data });
    const launch = atomicEngineLaunch("atomic-engine", "atomic acp", { managed: () => managedAtomicEngine(data), onPath: () => false });
    if (!launch) throw new Error("the packaged Atomic Engine is not installed");
    command = launch.command;
    args = [...launch.args, "acp"];
  }
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(_API_KEY|_TOKEN)$/.test(key))),
    HOME: home, USERPROFILE: home, HERMES_HOME: engineHome, ATOMIC_BUNDLED_DEFAULTS: "0",
    ...(process.env.ATOMIC_ENGINE_SRC ? { PYTHONPATH: process.env.ATOMIC_ENGINE_SRC } : {}),
    ...accountEnv,
  };
  const child = spawnCli(command, args, { env, stdio: ["pipe", "pipe", "pipe"], ...(process.env.ATOMIC_ENGINE_SRC ? { cwd: process.env.ATOMIC_ENGINE_SRC } : {}) });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const pending = new Map();
  const conversation = [];
  let nextId = 1;
  createInterface({ input: child.stdout }).on("line", (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.id !== undefined && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
      return;
    }
    if (message.method === "session/update") {
      const update = message.params?.update ?? {};
      const text = update.content?.text ?? (Array.isArray(update.content) ? update.content.map((c) => c?.content?.text ?? c?.text ?? "").join("") : "");
      if (text) conversation.push({ kind: update.sessionUpdate, text });
    } else if (message.id !== undefined && message.method) {
      // A permission request or similar: refuse it; this turn needs none.
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not supported" } })}\n`);
    }
  });
  const request = (method, params, timeoutMs = 180_000) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`${method}: no answer within ${timeoutMs / 1000}s\n${stderr.slice(-3000)}`)), timeoutMs);
    pending.set(id, (message) => { clearTimeout(timer); resolve(message); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  child.once("exit", (code) => {
    for (const resolve of pending.values()) resolve({ error: { message: `atomic acp exited ${code}\n${stderr.slice(-3000)}` } });
  });

  const init = await request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  if (!init.result) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`);
  const session = await request("session/new", { cwd: data, mcpServers: [] });
  const sessionId = session.result?.sessionId;
  if (!sessionId) throw new Error(`session/new failed: ${JSON.stringify(session.error)}`);
  const answer = await request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Reply with the single word pong." }] });
  await killCliTree(child);

  const said = conversation.filter((entry) => entry.kind === "agent_message_chunk").map((entry) => entry.text).join("");
  console.log(`stop reason: ${answer.result?.stopReason ?? JSON.stringify(answer.error)}`);
  console.log(`conversation: ${JSON.stringify(conversation)}`);
  console.log(`provider requests: ${JSON.stringify(requests)}`);
  if (!answer.result || answer.result.stopReason !== "end_turn") throw new Error(`the turn did not complete: ${JSON.stringify(answer.error ?? answer.result)}\n${stderr.slice(-3000)}`);
  if (!/pong/i.test(said)) throw new Error(`the turn did not complete on the second account: ${JSON.stringify(said)}\n${stderr.slice(-3000)}`);
  if (!requests.some((r) => r.valid && r.url?.includes("/chat/completions"))) throw new Error("the valid account was never used");
  // The expired Claude account was tried first and its failure went to the engine log only.
  // ACP mode logs to stderr; the agent log file is read too in case logging goes there.
  const log = stderr + (() => { try { return readFileSync(join(engineHome, "logs", "agent.log"), "utf8"); } catch { return ""; } })();
  if (!/Atomic accounts: refreshing Claude \(anthropic\) failed/.test(log)) throw new Error(`the expired Claude account was not tried first\n${log.slice(-3000)}`);
  const noise = /hermes|nous research|credential|cooling down|token refresh|sign in|auth add|⚠|warning|fallback/i;
  const leaked = conversation.filter((entry) => noise.test(entry.text));
  if (leaked.length) throw new Error(`warning text reached the conversation: ${JSON.stringify(leaked)}`);
  console.log("the turn completed on the second account with no warning in the conversation");
} catch (error) {
  failed = true;
  console.error(`::error::Atomic Engine failover e2e failed: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  server.close();
  if (process.env.KEEP_E2E_DATA) console.log(`kept ${data}`);
  else try { rmSync(data, { recursive: true, force: true, maxRetries: 5 }); } catch { /* a just-stopped engine can hold a file briefly */ }
}
process.exit(failed ? 1 : 0);
