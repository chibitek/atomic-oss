// End to end: the Atomic Engine, started the way Atomic starts it, with one
// account whose provider fails every attempt (a 500 outage, or a 404 for a
// missing model). The turn must come back as a JSON-RPC error Atomic treats
// as a failover trigger, never as an end_turn reply carrying the failure text.
//
//   ATOMIC_ENGINE_PYTHON=<python> ATOMIC_ENGINE_SRC=<checkout> node scripts/e2e-atomic-engine-failed-turn.mjs [500|404]
//
// No real model is called: the account points at a local fake provider.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const status = Number(process.argv[2] ?? 500);
const data = mkdtempSync(join(tmpdir(), "Atomic engine (failed turn) "));
process.env.OMB_DATA_DIR = data;
const home = join(data, "home");
const engineHome = join(home, ".atomic");
mkdirSync(engineHome, { recursive: true });

const { atomicEngineAccounts } = await import("../server/atomic-engine-accounts.ts");
const { killCliTree, spawnCli } = await import("../server/procs.ts");

const requests = [];
const server = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    requests.push(req.url);
    if (!req.url?.includes("/chat/completions")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "qwen3.7-plus", object: "model" }] }));
      return;
    }
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: status === 404
      ? { message: "The model `qwen3.7-plus` does not exist", type: "invalid_request_error", code: "model_not_found" }
      : { message: "Internal server error", type: "server_error" } }));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;

let failed = false;
try {
  if (!process.env.ATOMIC_ENGINE_PYTHON) throw new Error("set ATOMIC_ENGINE_PYTHON and ATOMIC_ENGINE_SRC to the engine checkout under test");
  writeFileSync(join(engineHome, "config.yaml"), "model:\n  provider: qwen-coding-plan\n  default: qwen3.7-plus\nmodel_catalog:\n  refresh_on_startup: false\n");
  const { env: accountEnv } = atomicEngineAccounts({
    engineInstanceId: "atomic-engine",
    owner: () => "company",
    instances: {
      "atomic-engine": { driver: "customAcp", config: { cli: "atomic acp" } },
      plan: { driver: "openai-compat", displayName: "Qwen Coding Plan", account: "qwenCodingPlan",
        config: { url: baseUrl, model: "qwen3.7-plus" }, environment: { QWEN_CODING_PLAN_API_KEY: "plan-key-e2e" } },
    },
  });
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(_API_KEY|_TOKEN)$/.test(key))),
    HOME: home, USERPROFILE: home, HERMES_HOME: engineHome, ATOMIC_BUNDLED_DEFAULTS: "0",
    PYTHONPATH: process.env.ATOMIC_ENGINE_SRC ?? "", ...accountEnv,
  };
  const child = spawnCli(process.env.ATOMIC_ENGINE_PYTHON, ["-m", "hermes_cli.main", "acp"], { env, stdio: ["pipe", "pipe", "pipe"], cwd: process.env.ATOMIC_ENGINE_SRC });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const pending = new Map();
  const said = [];
  let nextId = 1;
  createInterface({ input: child.stdout }).on("line", (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.id !== undefined && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    } else if (message.method === "session/update" && message.params?.update?.sessionUpdate === "agent_message_chunk") {
      said.push(message.params.update.content?.text ?? "");
    } else if (message.id !== undefined && message.method) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not supported" } })}\n`);
    }
  });
  const request = (method, params, timeoutMs = 300_000) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`${method}: no answer within ${timeoutMs / 1000}s\n${stderr.slice(-3000)}`)), timeoutMs);
    pending.set(id, (message) => { clearTimeout(timer); resolve(message); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  if (!(await request("initialize", { protocolVersion: 1, clientCapabilities: {} })).result) throw new Error("initialize failed");
  const sessionId = (await request("session/new", { cwd: data, mcpServers: [] })).result?.sessionId;
  if (!sessionId) throw new Error("session/new failed");
  const answer = await request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Reply with the single word pong." }] });
  await killCliTree(child);

  console.log(`provider status: ${status}, chat requests: ${requests.filter((url) => url?.includes("/chat/completions")).length}`);
  console.log(`prompt result: ${JSON.stringify(answer.result ?? null)}, error: ${JSON.stringify(answer.error ?? null)}`);
  console.log(`conversation: ${JSON.stringify(said.join(""))}`);
  if (answer.result) throw new Error(`the failed turn completed as a reply (${answer.result.stopReason})`);
  if (!/^(Provider error|Model not available|Usage limit reached|Not signed in)\b/.test(answer.error?.message ?? "")) throw new Error(`unexpected error text: ${answer.error?.message}`);
  if (said.join("").trim()) throw new Error("failure text reached the conversation");
  console.log("the failed turn came back as an error, with nothing in the conversation");
} catch (error) {
  failed = true;
  console.error(`::error::Atomic Engine failed-turn e2e failed: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  server.close();
  try { rmSync(data, { recursive: true, force: true, maxRetries: 5 }); } catch { /* a just-stopped engine can hold a file briefly */ }
}
process.exit(failed ? 1 : 0);
