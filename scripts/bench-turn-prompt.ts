// Measure what the harness hands an engine on each turn of an orchestrator
// conversation, and how much of it churns between turns.
//
//   node --experimental-strip-types scripts/bench-turn-prompt.ts claude|acp|codex [--turns 6]
//
// Launches an isolated server (temporary HOME and data dir, repository fake
// engines only, never the user's data or a real model), gives the built-in
// Chief a realistic team (12 teammates with descriptions, a 20 KB MEMORY.md),
// then drives a scripted conversation in which a teammate starts and stops
// working and memory changes, exactly the churn an orchestrator sees. After
// every turn it reads the fake engine's dump and prints one JSON line:
//
// - claude: bytes of the --append-system-prompt file, whether it differed from
//   the previous turn (a provider prompt-cache break for the whole history),
//   the bytes of the user message, and whether the CLI was relaunched.
// - acp:    bytes of the session/prompt text (all of it stays in the agent's
//   history, so the running sum is what the harness added to the context).
// - codex:  bytes of developerInstructions, and of any thread/inject_items
//   developer copy appended into native history.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { verificationServerEnvironment } from "./control-omb.ts";
import { freePortBlock } from "../server/testing/ports.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const engine = process.argv[2] ?? "claude";
if (!["claude", "acp", "codex"].includes(engine)) throw new Error("engine must be claude, acp or codex");
const turnsArg = process.argv.indexOf("--turns");
const TURNS = turnsArg > 0 ? Number(process.argv[turnsArg + 1]) : 6;
const testing = (file: string) => join(ROOT, "server", "testing", file);
const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

const port = await freePortBlock([0, 1]);
const url = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "atomic-bench-"));
mkdirSync(join(dataDir, "tmp"), { recursive: true });
const dumps = { claude: join(dataDir, "claude.json"), acp: join(dataDir, "acp.json"), codex: join(dataDir, "codex.json") };
writeFileSync(join(dataDir, "config.json"), JSON.stringify({
  instances: {
    claude: { driver: "claudeAgent", displayName: "Fake Claude", config: { cli: testing("fake-claude-cli.ts") }, environment: { FAKE_CLAUDE_DUMP: dumps.claude } },
    slow: { driver: "claudeAgent", displayName: "Fake slow", config: { cli: testing("fake-claude-cli.ts") }, environment: { FAKE_CLAUDE_MODE: "hang" } },
    acp: { driver: "customAcp", displayName: "Fake ACP", config: { cli: testing("fake-acp-cli.ts") }, environment: { FAKE_ACP_DUMP: dumps.acp, FAKE_ACP_DUMP_PROMPT: "1", FAKE_ACP_RPC_DUMP: `${dumps.acp}.rpc.json`, FAKE_ACP_LAUNCH_COUNT_FILE: `${dumps.acp}.launches` } },
    codex: { driver: "codex", displayName: "Fake Codex", config: { cli: testing("fake-codex-app-server.ts") }, environment: { FAKE_CODEX_DUMP: dumps.codex, FAKE_CODEX_MODE: "resume" } },
  },
}, null, 2));
const env = verificationServerEnvironment(process.env, dataDir, port);
const child = spawn(process.execPath, ["--experimental-strip-types", join(ROOT, "server", "index.ts")], {
  cwd: ROOT, env: { ...env, ...(process.env.BENCH_SERVER_ENV && JSON.parse(process.env.BENCH_SERVER_ENV)) }, stdio: ["ignore", "ignore", "inherit"],
});
const exited = new Promise((resolve) => child.once("exit", resolve));
async function finish(code: number): Promise<never> {
  try { child.kill("SIGTERM"); } catch {}
  await exited;
  if (!process.env.BENCH_KEEP) rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.exit(code);
}

async function api(path: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(url + path, { ...init, headers: { "content-type": "application/json", ...init.headers } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; ; i++) {
  try { await api("/api/bots"); break; } catch { if (i > 200) throw new Error("server did not start"); await sleep(100); }
}
const bots = async () => (await api("/api/bots?messages=0")).bots as any[];
const chief = (await bots()).find((b) => b.chiefOfStaff);
if (!chief) throw new Error("no built-in Chief");
const models = await api("/api/instances");
const modelFor = (id: string) => models.instances.find((i: any) => i.instanceId === id)?.models?.default;

// A realistic team: one-paragraph roles like a real fleet's.
const ROLES = ["Engineering", "Research", "Executive Assistant", "Marketing", "Finance", "Support", "Security", "Design", "Sales", "Operations", "Legal", "Data"];
const teammates: string[] = [];
for (const [i, name] of ROLES.entries()) {
  const created = await api("/api/bots", { method: "POST", body: JSON.stringify({
    name, title: `${name} lead`,
    description: `#### One job\n\n- ${name} specialist for the company. Owns ${name.toLowerCase()} requests end to end, reports results with evidence, and escalates decisions it cannot make. Follows the shared operating rules and never acts outside its scope.`,
    modelSelection: { instanceId: i === 0 ? "slow" : "claude", model: modelFor(i === 0 ? "slow" : "claude") },
  }) });
  teammates.push(created.bot.id);
}
await api(`/api/bots/${chief.id}`, { method: "PATCH", body: JSON.stringify({ modelSelection: { instanceId: engine, model: modelFor(engine) } }) });
const memoryFile = join(dataDir, "workspaces", chief.id, "MEMORY.md");
mkdirSync(join(dataDir, "workspaces", chief.id), { recursive: true });
writeFileSync(memoryFile, Array.from({ length: 150 }, (_, i) => `- Fact ${i}: the owner prefers concise updates about project ${i} and wants decisions logged in the tracker.`).join("\n") + "\n");

async function waitIdle(botId: string, timeoutMs = 30_000) {
  const start = Date.now();
  await sleep(150);
  while (Date.now() - start < timeoutMs) {
    const bot = (await bots()).find((b) => b.id === botId);
    if (!bot.busy) return;
    await sleep(50);
  }
  throw new Error("turn did not settle");
}
const read = (path: string) => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;

let previousSystem: string | null = null;
let previousPid: number | null = null;
let harnessBytes = 0;
const script: Array<{ text: string; before?: () => Promise<void> }> = [
  { text: "hello" },
  { text: "what is on the team today?" },
  { text: "status?", before: async () => { // a teammate starts working
    await api(`/api/bots/${teammates[0]}/messages`, { method: "POST", body: JSON.stringify({ text: "long task" }) });
    await sleep(500);
  } },
  { text: "and now?", before: async () => { // it stops; memory gains a line
    await api(`/api/bots/${teammates[0]}/interrupt`, { method: "POST", body: "{}" });
    await sleep(300);
    appendFileSync(memoryFile, "- Fact new: the owner moved the weekly review to Friday.\n");
  } },
  { text: "thanks" },
  { text: "one more" },
];
for (let t = 0; t < Math.min(TURNS, script.length); t++) {
  const step = script[t];
  await step.before?.();
  const started = Date.now();
  await api(`/api/bots/${chief.id}/messages`, { method: "POST", body: JSON.stringify({ text: step.text }) });
  await waitIdle(chief.id);
  const row: Record<string, unknown> = { engine, turn: t + 1, postToIdleMs: Date.now() - started };
  if (engine === "claude") {
    const dump = read(dumps.claude);
    const system: string = dump?.systemPrompt ?? "";
    row.relaunched = dump?.pid !== previousPid;
    row.systemBytes = Buffer.byteLength(system);
    row.systemChanged = previousSystem !== null && system !== previousSystem;
    row.systemSha = sha(system);
    const content = dump?.prompt?.message?.content;
    const userText = typeof content === "string" ? content : Array.isArray(content) ? content.map((c: any) => c.text ?? "").join("") : "";
    row.userMessageBytes = Buffer.byteLength(userText);
    // a changed system prompt re-bills the whole cached history; the user
    // message is appended to it
    harnessBytes += Buffer.byteLength(userText) + (row.systemChanged || t === 0 ? Buffer.byteLength(system) : 0);
    row.uncachedHarnessBytesSoFar = harnessBytes;
    previousSystem = system; previousPid = dump?.pid ?? null;
  } else if (engine === "acp") {
    const prompt = read(`${dumps.acp}.prompt.json`) as Array<{ text?: string }> | null;
    const text = (prompt ?? []).map((p) => p.text ?? "").join("");
    row.promptBytes = Buffer.byteLength(text);
    const methods = (read(`${dumps.acp}.rpc.json`) ?? []) as string[];
    row.agentLaunches = Number(existsSync(`${dumps.acp}.launches`) ? readFileSync(`${dumps.acp}.launches`, "utf8") : 0);
    row.sessionLoadsSoFar = methods.filter((m) => m === "session/load").length;
    harnessBytes += Buffer.byteLength(text);
    row.historyBytesAddedSoFar = harnessBytes;
  } else {
    const dump = read(dumps.codex);
    const calls = (dump?.calls ?? []) as Array<{ method: string; params: any }>;
    const thread = calls.find((c) => c.method === "thread/start" || c.method === "thread/resume");
    const injected = calls.filter((c) => c.method === "thread/inject_items");
    const injectedBytes = injected.reduce((n, c) => n + Buffer.byteLength(JSON.stringify(c.params.items)), 0);
    const input = calls.find((c) => c.method === "turn/start")?.params?.input ?? [];
    const inputBytes = Buffer.byteLength(input.map((i: any) => i.text ?? "").join(""));
    row.method = thread?.method;
    row.developerInstructionsBytes = Buffer.byteLength(thread?.params?.developerInstructions ?? "");
    row.injectedHistoryBytes = injectedBytes;
    row.userInputBytes = inputBytes;
    harnessBytes += injectedBytes + inputBytes + (thread?.method === "thread/start" ? Buffer.byteLength(thread?.params?.developerInstructions ?? "") : 0);
    row.historyBytesAddedSoFar = harnessBytes;
  }
  console.log(JSON.stringify(row));
}
await finish(0);
