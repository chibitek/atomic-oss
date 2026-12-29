#!/usr/bin/env node
// Fake of an ACP (Agent Client Protocol) CLI's stdio surface, for driver tests of acp/core.ts + its harness shims (grok, gemini). Speaks
// JSON-RPC 2.0 over stdin/stdout: answers initialize / authenticate / session/new / session/prompt, and streams session/update
// notifications for a scripted turn. Failure modes mirror how real ACP agents misbehave:
//
//   FAKE_ACP_LOAD_NULL  return null for session/load so the resume cursor is ignored and the driver falls through to session/new
//   FAKE_ACP_REJECT_LIVE_LOAD_FILE  while this file exists, session/load and session/resume answer an error when the requested session is
//                       already live in THIS process — the real-agent shape that forces the driver's one-shot re-spawn fallback. A fresh
//                       process holds no live session, so its load succeeds.
//   FAKE_ACP_MODE   happy (default) | image | empty-reply | reasoning-only | exit-early | fail-after-text | hang | hang-initialize | stall-after-text | stderr-401 | quiet-tool | no-auth | auth-required | permission | question
//                   | select (a choice sent as a permission request, no interaction_ id)
//                   | interleave (message → tool → message → tool → message)
//                   | no-session-config (reject session/set_mode + set_model with -32601, i.e. an agent predating those methods)
//                   | ask-peer (spawn the injected "agents" MCP server from session/new's mcpServers, call list_bots + ask_bot on a peer,
//                     and reply with what the peer said — the comms e2e)
//                   | delegate-peer (same as ask-peer but uses delegate_bot — returns immediately, the peer runs after our turn)
//                   | chief-delegate (delegates only for an ASSIGN_TO_PEER prompt; ordinary follow-ups stay responsive)
//                   | create-peer (a Chief creates a specialist, then delegates work to it through the returned id)
//                   | echo-gated (reply by echoing the full prompt, and when FAKE_ACP_GATE_FILE is set hold the turn open until that file
//                     exists — a deterministic busy window for the steer-queue e2e, with the echo pinning exactly what a drained turn was
//                     sent)
//                   | safe-agent-reads (simulate a native Auto reviewer around the real injected agents MCP; not a real classifier test)
//                   | stall-after-text (stream one message chunk, then go fully silent forever — a wedged agent mid-answer; the driver's
//                     prompt idle guard must fail the turn on its own)
//   FAKE_ACP_MODE_FILE  when this file exists, its trimmed contents choose how each session/prompt ends, read fresh, so one server can
//                   switch a fake engine between turns: usage-limit (the xAI credits error a Grok agent relays, as a JSON-RPC error) |
//                   unauthorized (a 401 "Incorrect API key") | hang (never answer, fully silent) | stderr-401 (log a provider 401 to
//                   stderr, then never answer) | billing-reply (the Hermes shape: its provider's HTTP 402 streamed as the reply, and the
//                   turn ended end_turn) | quota-retry-info (Gemini's RESOURCE_EXHAUSTED as a JSON-RPC error whose only reset is
//                   RetryInfo's retryDelay in the data, FAKE_ACP_RETRY_DELAY or "3600s") | grok-free-usage (what Grok said on 2026-10-02: a
//                   tool call runs, a sentence streams, then the subscription's free usage runs out, worded as a rate limit; text after a
//                   space replaces "Usage resets over a rolling 24-hour window", e.g. "grok-free-usage Usage resets at <ISO>") |
//                   opencode-key-expired (OpenCode on 2026-10-19: JSON-RPC -32603 "Internal error: This API key has expired ...") |
//                   anything else plays the turn as FAKE_ACP_MODE says
//   FAKE_ACP_PROMPT_LOG  append each session/prompt's text to this file, one JSON string per line, so a test can count real turns
//   FAKE_ACP_MCP_TRANSPORTS  comma list of remote MCP transports the agent advertises in initialize (mcpCapabilities), e.g. "http,sse"
//   FAKE_ACP_DUMP   path to write {argv, env} as JSON, so a test can assert argv shape (agent/stdio flags) and env hygiene
//   FAKE_ACP_LAUNCH_COUNT_FILE  read-increment-write a process counter at startup, so a test can tell a reused pooled session (one launch)
//                       from a fresh child per turn (many)
//   FAKE_ACP_RPC_DUMP   rewrite, after every request, this process's full method list as a JSON array — per process, so a pooled child
//                       keeps one dump and a replacement child starts its own
//   FAKE_ACP_RPC_APPEND_FILE  append one {"pid","method"} JSON line per request, so a test can count RPCs across a pooled child and its
//                       replacement together
//   FAKE_ACP_RPC_FAILURE_FILE  read a JSON-RPC error object on session/prompt; once read this process stays poisoned even if the file is
//                       removed. A replacement process can recover.
//   FAKE_ACP_RPC_FAILURE_METHOD  session/new or session/prompt (default).
//   FAKE_ACP_RPC_FAILURE_AFTER_OUTPUT  emit text + a tool result before failing.
//   FAKE_ACP_LOAD_ERROR  JSON-RPC error object returned by session/load.
//   FAKE_ACP_MODELS      comma-separated model ids. Enables the opencode-shaped surface: session/new and session/load return configOptions,
//                        and session/set_config_option switches the model (rejecting an unadvertised one with -32602).
//   FAKE_ACP_MODEL_STICKS  session/set_config_option succeeds but leaves the model where it was, so the confirmation guard in core.ts has
//                        something to catch
//   FAKE_ACP_VARIANTS JSON map of model -> {id?, currentValue?, options} using ACP select values/groups; never contacts a provider.
//   FAKE_ACP_CONFIG_UPDATES JSON array of {after, sessionId?, configOptions, replay?}, emitted after the named RPC response.
//   FAKE_ACP_USAGE_ROOT  put the prompt result's usage at the root instead of under _meta (what opencode 1.18.18 actually does)
// Keep this file dependency-free — it runs as a bare `node` subprocess, and tests copy it out of the repo.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
// FAKE_ACP_REPORTED_MODE: session/new and every current_mode_update report this mode; FAKE_ACP_ECHO_MODE=1 reports the requested one.

const mode = process.env.FAKE_ACP_MODE ?? "happy";
const ONE_PIXEL_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
// opencode-shaped surface: the session carries its own model catalog and the
// model is chosen with session/set_config_option, because `opencode acp` takes
// no -m. Off unless FAKE_ACP_MODELS is set, so every existing mode is byte-
// identical to before.
const models = (process.env.FAKE_ACP_MODELS ?? "").split(",").filter(Boolean);
let currentModel: string | null = models[0] ?? null;
const variantConfigs: Record<string, { id?: string; currentValue?: string; options: any[] }> =
  JSON.parse(process.env.FAKE_ACP_VARIANTS ?? "{}");
let currentVariant = variantConfigs[currentModel ?? ""]?.currentValue;
const variantValues = (entries: any[]): string[] => entries.flatMap((entry) => (
  typeof entry?.value === "string" ? [entry.value] : Array.isArray(entry?.options) ? variantValues(entry.options) : []
));
const modes = (process.env.FAKE_ACP_MODES ?? "").split(",").filter(Boolean);
let currentMode: string | null = modes[0] ?? null;
// task id captured from the last delegate_bot reply, for a later
// check_delegation call. Each turn is a fresh process, so the id is passed
// through a file (same state-passing pattern as FAKE_ACP_GATE_FILE).
const taskIdFile = process.env.FAKE_ACP_TASKID_FILE ?? "";
const logFile = process.env.FAKE_ACP_LOG_FILE ?? "";
const rejectLiveLoadFile = process.env.FAKE_ACP_REJECT_LIVE_LOAD_FILE ?? "";
function fakeLog(line: string): void {
  if (!logFile) return;
  try {
    appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
  } catch {}
}
let chiefDelegatedTaskId = "";
function rememberDelegatedTaskId(id: string): void {
  chiefDelegatedTaskId = id;
  if (taskIdFile) {
    try {
      writeFileSync(taskIdFile, id);
    } catch {}
  }
}
function savedDelegatedTaskId(): string {
  if (chiefDelegatedTaskId) return chiefDelegatedTaskId;
  if (taskIdFile && existsSync(taskIdFile)) {
    try {
      chiefDelegatedTaskId = readFileSync(taskIdFile, "utf8").trim();
    } catch {}
  }
  return chiefDelegatedTaskId;
}
const configOptions = () => {
  const variant = variantConfigs[currentModel ?? ""];
  const options = [
    ...(models.length ? [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: currentModel,
          options: models.map((value) => ({ value, name: value })),
        },
      ] : []),
    ...(variant ? [{
      id: variant.id ?? "effort",
      name: "Effort",
      category: "thought_level",
      type: "select",
      currentValue: currentVariant,
      options: variant.options,
    }] : []),
    ...(modes.length ? [{
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: currentMode,
      options: modes.map((value) => ({ value, name: value })),
    }] : []),
  ];
  return options.length ? options : null;
};
// cursor-shaped surface: the session advertises `models.availableModels` with
// parameterised ids (`default[]`) that differ from the argv `--model` slugs
// (`auto`). Off unless FAKE_ACP_SESSION_MODELS is set, so every existing mode
// stays byte-identical. Format: "id|Name,id|Name" — the name is optional.
const acpModels = (process.env.FAKE_ACP_SESSION_MODELS ?? "")
  .split(",")
  .filter(Boolean)
  .map((entry) => {
    const [modelId, name] = entry.split("|");
    return name ? { modelId, name } : { modelId };
  });
const sessionModels = () =>
  acpModels.length ? { currentModelId: acpModels[0].modelId, availableModels: acpModels } : null;

const argv = process.argv.slice(2);
const dumpEnv = Object.fromEntries(
  [
    "PATH",
    "HOME",
    "USERPROFILE",
    "SystemRoot",
    "FAKE_ACP_MODE",
    "FAKE_ACP_RPC_DUMP",
    "FAKE_ACP_IMAGE_CAPABILITY",
    "FAKE_ACP_DUMP_PROMPT",
    "TEST_POLICY",
    "OPENCODE_API_KEY",
    "OPENCODE_PERMISSION",
    "OPENAI_API_KEY",
    "OPENROUTER_API_KEY",
    "ANTHROPIC_API_KEY",
    "XAI_API_KEY",
    "BOX_TOKEN",
    "OMB_TTS_KEY",
    "OMB_FISH_AUDIO_API_KEY",
    "OMB_CLOUD_READY_TOKEN",
    "OMB_CLOUD_BOOTSTRAP",
    "OMB_LICENSE_KEY",
    "OMB_INSTALLATION_CREDENTIAL",
    "FACTORY_API_KEY",
    "UNSLOTH_STUDIO_AUTH_TOKEN",
    "CURSOR_API_KEY",
    "CURSOR_AUTH_TOKEN",
    "KIMI_MODEL_NAME",
    "KIMI_MODEL_API_KEY",
    "KIMI_MODEL_BASE_URL",
    "KIMI_MODEL_PROVIDER_TYPE",
    "KIMI_MODEL_DISPLAY_NAME",
    "HERMES_YOLO_MODE",
    "TEST_TURN_MODEL", "ATOMIC_ENGINE_ACCOUNTS",
    "MY_AGENT_TOKEN",
    "GEMINI_HOME",
    "AGY_ACP_FORCE_FILE_STORAGE",
    "ANTIGRAVITY_HARNESS_PATH",
  ].flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key]]] as const)),
);
// pid rides along so a test can tell a respawned process (new pid, fresh
// dump) from a pooled one whose dump was never rewritten
const dumpState: Record<string, unknown> = { argv, env: dumpEnv, pid: process.pid };
if (process.env.FAKE_ACP_DUMP) {
  writeFileSync(process.env.FAKE_ACP_DUMP, JSON.stringify(dumpState, null, 2));
}
if (argv.includes("--version")) {
  console.log("fake-acp 1.0.0");
  process.exit(0);
}
// Cursor's driver probes `agent status` / `agent models` on the same binary
// it later spawns for ACP. Answer those without entering the JSON-RPC loop
// so catalog/auth tests do not hang on stdin.
if (argv[0] === "status" || argv[0] === "whoami") {
  const authenticated = process.env.FAKE_ACP_AUTH !== "0";
  console.log(JSON.stringify({ isAuthenticated: authenticated }));
  process.exit(0);
}
if (argv[0] === "models" || argv.includes("--list-models")) {
  if (models.length) {
    const verbose = argv.includes("--verbose");
    console.log(
      models.flatMap((slug) => verbose
        ? [
            slug,
            JSON.stringify({
              id: slug.slice(slug.indexOf("/") + 1),
              providerID: slug.slice(0, slug.indexOf("/")),
              name: slug,
              status: "active",
              limit: { context: 200_000 },
            }, null, 2),
          ]
        : [slug]).join("\n"),
    );
    process.exit(0);
  }
  console.log(
    [
      "Available models",
      "",
      "auto - Auto (default)",
      "composer-2.5 - Composer 2.5 (current)",
      "gpt-5.3-codex - Codex 5.3",
      "cursor-live - Cursor Live",
    ].join("\n"),
  );
  process.exit(0);
}

if (process.env.FAKE_ACP_LAUNCH_COUNT_FILE) {
  // count launched agent processes (catalog/auth probes above exited already): read-increment-write, so a test can assert
  // how many children the driver spawned (a pooled session launches once)
  let launches = 0;
  try {
    launches = Number.parseInt(readFileSync(process.env.FAKE_ACP_LAUNCH_COUNT_FILE, "utf8").trim(), 10) || 0;
  } catch {}
  try {
    writeFileSync(process.env.FAKE_ACP_LAUNCH_COUNT_FILE, String(launches + 1));
  } catch {}
}

const out = (obj: unknown) => process.stdout.write(JSON.stringify(obj) + "\n");
const result = (id: unknown, res: unknown) => out({ jsonrpc: "2.0", id, result: res });
const configUpdates = JSON.parse(process.env.FAKE_ACP_CONFIG_UPDATES ?? "[]") as Array<{
  after: string; sessionId?: string; configOptions: unknown[]; replay?: boolean;
}>;
const emitConfigUpdates = (after: string, sessionId: string) => {
  for (const update of configUpdates.filter((entry) => entry.after === after)) {
    out({
      jsonrpc: "2.0", method: "session/update", params: {
        sessionId: update.sessionId ?? sessionId,
        ...(update.replay ? { _meta: { isReplay: true } } : {}),
        update: { sessionUpdate: "config_option_update", configOptions: update.configOptions },
      },
    });
  }
};
// Send response and subsequent updates in one chunk to exercise wire ordering:
// a promise continuation must not overwrite a newer notification with the ACK.
const resultAndConfigUpdates = (id: unknown, res: unknown, after: string, sessionId: string) => {
  const updates = configUpdates.filter((entry) => entry.after === after).map((update) => ({
    jsonrpc: "2.0", method: "session/update", params: {
      sessionId: update.sessionId ?? sessionId,
      ...(update.replay ? { _meta: { isReplay: true } } : {}),
      update: { sessionUpdate: "config_option_update", configOptions: update.configOptions },
    },
  }));
  process.stdout.write([{ jsonrpc: "2.0", id, result: res }, ...updates].map((message) => JSON.stringify(message)).join("\n") + "\n");
};
const rpcMethods: string[] = [];
const recordMethod = (method: string) => {
  rpcMethods.push(method);
  if (process.env.FAKE_ACP_RPC_DUMP) writeFileSync(process.env.FAKE_ACP_RPC_DUMP, JSON.stringify(rpcMethods));
  if (process.env.FAKE_ACP_RPC_APPEND_FILE) {
    try {
      appendFileSync(process.env.FAKE_ACP_RPC_APPEND_FILE, JSON.stringify({ pid: process.pid, method }) + "\n");
    } catch {}
  }
};

// session/set_mode + session/set_model calls seen this run
const configCalls: Array<{ method: string; params: unknown; rejected?: boolean }> = [];

// pending server→client permission request id → resolver
let pendingPermissionId: number | null = null;
let onPermissionAnswered: ((allowed: boolean) => void) | null = null;

// hang mode: the prompt we are holding open and its keep-alive timer —
// session/cancel resolves it cancelled (the ACP spec's cancel contract)
// and drops the keep-alive
let hangingPromptId: unknown = null;
let hangKeepAlive: ReturnType<typeof setInterval> | null = null;

// ask-peer mode: the "agents" MCP server entry from session/new's mcpServers
type McpEntry = { command: string; args?: string[]; env?: Array<{ name: string; value: string }> };
let agentsMcp: McpEntry | null = null;
// the session this process established, for FAKE_ACP_REJECT_LIVE_LOAD_FILE
let liveSession: string | null = null;
let rpcFailure: unknown = null;
function failRpc(msg: { method: string; id: unknown }): boolean {
  if (msg.method !== (process.env.FAKE_ACP_RPC_FAILURE_METHOD ?? "session/prompt")) return false;
  const failureFile = process.env.FAKE_ACP_RPC_FAILURE_FILE;
  if (failureFile && existsSync(failureFile)) rpcFailure = JSON.parse(readFileSync(failureFile, "utf8"));
  if (!rpcFailure) return false;
  if (msg.method === "session/prompt" && process.env.FAKE_ACP_RPC_FAILURE_AFTER_OUTPUT === "1") playTurn();
  recordMethod(`${msg.method}.error`);
  out({ jsonrpc: "2.0", id: msg.id, error: rpcFailure });
  return true;
}

/** Minimal one-shot MCP stdio client: initialize, call each tool in
 * sequence, return the text of the last result. Dependency-free. */
function driveMcp(entry: McpEntry, calls: Array<{ name: string; args: (prev: string) => object }>, strict = false): Promise<string> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    for (const { name, value } of entry.env ?? []) env[name] = value;
    const child = spawn(entry.command, entry.args ?? [], { env, stdio: ["pipe", "pipe", "inherit"] });
    child.on("error", reject);
    const timer = setTimeout(() => (child.kill(), reject(new Error("mcp timeout"))), 60_000);
    let step = -1; // -1 = initialize in flight
    let last = "";
    const write = (obj: unknown) => child.stdin.write(JSON.stringify(obj) + "\n");
    const next = () => {
      step += 1;
      if (step >= calls.length) {
        clearTimeout(timer);
        child.kill();
        return resolve(last);
      }
      const call = calls[step];
      write({ jsonrpc: "2.0", id: step + 2, method: "tools/call", params: { name: call.name, arguments: call.args(last) } });
    };
    let buf = "";
    child.stdout.on("data", (c) => {
      buf += c;
      let nl;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        let msg: any;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === undefined) continue;
        // Protocol failures (for example a removed tool) are never a successful
        // empty reply. Tool-result denials remain inspectable by the legacy
        // approval fixtures unless that caller explicitly requires success.
        if (msg.error || (strict && msg.result?.isError)) {
          clearTimeout(timer);
          child.kill();
          reject(new Error(`Fixture MCP request failed: ${JSON.stringify(msg.error ?? msg.result)}`));
          return;
        }
        if (step === -1) {
          write({ jsonrpc: "2.0", method: "notifications/initialized" });
          next();
          continue;
        }
        last = String(msg.result?.content?.[0]?.text ?? "");
        next();
      }
    });
    write({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } });
  });
}

function playTurn() {
  out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "hello from fake acp" } } } });
  out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "tc-1", title: "run", rawInput: { path: "/fixture/readme.md", password: "acp-input-secret" } } } });
  out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "completed", rawOutput: { text: "fixture file content", api_key: "acp-output-secret" } } } });
}

/** Scripted text → tool → text → tool → text turn for order-contract tests. */
function playInterleaveTurn() {
  out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "before one" } } } });
  out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "tc-1", title: "run" } } });
  out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "completed" } } });
  out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "before two" } } } });
  out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "tc-2", title: "run" } } });
  out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId: "tc-2", status: "completed" } } });
  out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "after" } } } });
}

/** Scripted reasoning-only turn: thought chunks and nothing else — the shape
 * of a provider that never leaves its thinking stream yet still answers
 * end_turn, which the driver must report as a lost turn, not a success. */
function playReasoningTurn() {
  out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_thought_chunk", content: { text: "considering the request at length" } } } });
  out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_thought_chunk", content: { text: " without ever producing an answer" } } } });
}

let buf = "";
process.stdin.on("data", (c) => {
  buf += c;
  let nl;
  while ((nl = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    handle(msg);
  }
});

// Never outlive the driver. Stdin EOF is how a driver asks an ACP agent to
// exit, and a parent that dies (SIGKILL, crash, a test timeout) closes the
// pipe the same way; the parent check covers a pipe some other process still
// holds. The hang modes keep the event loop alive with a timer, so before
// this a fake whose server died ran on for days on CI runners.
const exitSoon = () => setTimeout(() => process.exit(0), 250).unref();
process.stdin.on("end", exitSoon);
process.stdin.on("close", exitSoon);
const parentPid = process.ppid;
setInterval(() => {
  if (process.ppid !== parentPid) process.exit(0);
}, 500).unref();

function handle(msg: any) {
  // client's response to our permission request
  if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined) && msg.id === pendingPermissionId) {
    pendingPermissionId = null;
    const chosen = msg.result?.outcome?.optionId;
    // which option the client picked, for tests asserting allow_always
    if (process.env.FAKE_ACP_PERMISSION_ANSWER) writeFileSync(process.env.FAKE_ACP_PERMISSION_ANSWER, String(chosen ?? "cancelled"));
    onPermissionAnswered?.(typeof chosen === "string" && chosen.startsWith("allow"));
    return;
  }
  if (!msg.method) return;
  recordMethod(msg.method);

  switch (msg.method) {
    case "initialize": {
      if (mode === "hang-initialize") {
        setInterval(() => {}, 1_000);
        return;
      }
      if (mode === "exit-early") {
        process.stderr.write("fake-acp: simulated crash before result\n");
        process.exit(3);
      }
      const authMethods = mode === "no-auth" ? [] : [{ id: process.env.FAKE_ACP_AUTH_METHOD ?? "cached_token" }];
      const agentName = process.env.FAKE_ACP_AGENT_NAME;
      const acceptsImages = process.env.FAKE_ACP_IMAGE_CAPABILITY === "1";
      // which remote MCP transports this agent advertises, e.g. "http,sse"
      const mcpTransports = (process.env.FAKE_ACP_MCP_TRANSPORTS ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
      result(msg.id, {
        protocolVersion: 1,
        authMethods,
        agentInfo: agentName
          ? { name: agentName, version: process.env.FAKE_ACP_AGENT_VERSION ?? "test" }
          : undefined,
        agentCapabilities: agentName || acceptsImages || mcpTransports.length
          ? {
              ...(agentName ? { loadSession: true, sessionCapabilities: { resume: true }, auth: { logout: true } } : {}),
              ...(acceptsImages ? { promptCapabilities: { image: true } } : {}),
              ...(mcpTransports.length ? { mcpCapabilities: { http: mcpTransports.includes("http"), sse: mcpTransports.includes("sse") } } : {}),
            }
          : undefined,
        _meta: {
          modelState: { currentModelId: "fake-acp-model" },
          ...(process.env.FAKE_ACP_GROK_VERSION ? { grokShell: true, agentVersion: process.env.FAKE_ACP_GROK_VERSION } : {}),
        },
      });
      break;
    }
    case "authenticate":
      result(msg.id, {});
      break;
    case "session/new": {
      if (failRpc(msg)) break;
      if (mode === "auth-required") {
        out({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32000, message: "Authentication required", data: { providerId: "opencode-go" } },
        });
        break;
      }
      const servers: McpEntry[] = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers : [];
      if (process.env.FAKE_ACP_DUMP) {
        dumpState.mcpServers = servers;
        writeFileSync(process.env.FAKE_ACP_DUMP, JSON.stringify(dumpState, null, 2));
      }
      agentsMcp = servers.find((s: any) => s?.name === "agents") ?? null;
      if (process.env.FAKE_ACP_DUMP) {
        writeFileSync(`${process.env.FAKE_ACP_DUMP}.mcp.json`, JSON.stringify(servers, null, 2));
      }
      const opts = configOptions();
      const mdls = sessionModels();
      liveSession = "fake-acp-session";
      resultAndConfigUpdates(msg.id, {
        sessionId: "fake-acp-session",
        ...(opts ? { configOptions: opts } : {}),
        ...(mdls ? { models: mdls } : {}), ...(process.env.FAKE_ACP_REPORTED_MODE ? { modes: { currentModeId: process.env.FAKE_ACP_REPORTED_MODE, availableModes: [] } } : {}),
      }, "session/new", "fake-acp-session");
      break;
    }
    case "session/load": {
      if (process.env.FAKE_ACP_LOAD_ERROR) {
        out({ jsonrpc: "2.0", id: msg.id, error: JSON.parse(process.env.FAKE_ACP_LOAD_ERROR) });
        break;
      }
      if (process.env.FAKE_ACP_LOAD_NULL) {
        result(msg.id, null);
        break;
      }
      if (rejectLiveLoadFile && existsSync(rejectLiveLoadFile) && liveSession === msg.params?.sessionId) {
        out({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32000, message: "session already active in this agent" },
        });
        break;
      }
      if (mode === "safe-agent-reads") {
        agentsMcp = (msg.params?.mcpServers ?? []).find((server: any) => server.name === "agents") ?? null;
      }
      if (process.env.FAKE_ACP_DUMP) {
        writeFileSync(`${process.env.FAKE_ACP_DUMP}.mcp.json`, JSON.stringify(msg.params?.mcpServers ?? []));
      }
      const opts = configOptions();
      const mdls = sessionModels();
      liveSession = typeof msg.params?.sessionId === "string" ? msg.params.sessionId : liveSession;
      resultAndConfigUpdates(msg.id, { ...(opts ? { configOptions: opts } : {}), ...(mdls ? { models: mdls } : {}) }, "session/load", msg.params.sessionId);
      break;
    }
    case "session/resume": {
      if (rejectLiveLoadFile && existsSync(rejectLiveLoadFile) && liveSession === msg.params?.sessionId) {
        out({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32000, message: "session already active in this agent" },
        });
        break;
      }
      if (process.env.FAKE_ACP_DUMP) {
        writeFileSync(`${process.env.FAKE_ACP_DUMP}.mcp.json`, JSON.stringify(msg.params?.mcpServers ?? []));
      }
      const opts = configOptions();
      const mdls = sessionModels();
      liveSession = typeof msg.params?.sessionId === "string" ? msg.params.sessionId : liveSession;
      result(msg.id, { ...(opts ? { configOptions: opts } : {}), ...(mdls ? { models: mdls } : {}) });
      break;
    }
    // per-session settings (droid sets model/autonomy here, not via argv).
    // Recorded next to FAKE_ACP_DUMP so a test can assert what was applied.
    // NOTE: last writer wins — each turn spawns a fresh child, so a two-turn
    // test would only ever see the final turn's calls.
    case "session/set_mode":
    case "session/set_model": {
      if (mode === "no-session-config") {
        // an older agent that predates these methods
        return out({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } });
      }
      // an agent whose catalog retired the id this thread is pinned to
      // (grok 1.0.62 on grok-4.6); "*" refuses every id. The refusal is
      // recorded too, so a test can see the fallback sequence.
      const rejectModel = process.env.FAKE_ACP_REJECT_MODEL;
      if (rejectModel && msg.method === "session/set_model" && (rejectModel === "*" || msg.params?.modelId === rejectModel)) {
        configCalls.push({ method: msg.method, params: msg.params, rejected: true });
        if (process.env.FAKE_ACP_DUMP) writeFileSync(`${process.env.FAKE_ACP_DUMP}.config.json`, JSON.stringify(configCalls, null, 2));
        return out({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "Invalid params: unknown model id" } });
      }
      if (mode === "set-model-invalid-params" && msg.method === "session/set_model") {
        // an agent whose ACP model namespace does not contain the id it was
        // sent — Cursor's answer when handed an argv slug like `auto`.
        return out({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "Invalid params" } });
      }
      const settingId = msg.method === "session/set_mode" ? "modeId" : "modelId";
      if (typeof msg.params?.sessionId !== "string" || typeof msg.params?.[settingId] !== "string") {
        out({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32602, message: `Invalid params: sessionId and ${settingId} must be strings` },
        });
        break;
      }
      configCalls.push({ method: msg.method, params: msg.params });
      if (process.env.FAKE_ACP_DUMP) {
        writeFileSync(`${process.env.FAKE_ACP_DUMP}.config.json`, JSON.stringify(configCalls, null, 2));
      }
      result(msg.id, process.env.FAKE_ACP_ATOMIC_PLAN && msg.method === "session/set_mode" ? { _meta: { atomicPlanVersion: 1, mode: msg.params.modeId } } : {}); const reportedMode = msg.method === "session/set_mode" && (process.env.FAKE_ACP_REPORTED_MODE || (process.env.FAKE_ACP_ECHO_MODE === "1" ? msg.params.modeId : null)); if (reportedMode) out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: reportedMode } } });
      break;
    }
    case "session/set_config_option": {
      const { configId, value } = msg.params ?? {};
      const variant = variantConfigs[currentModel ?? ""];
      if (variant && configId === (variant.id ?? "effort") && variantValues(variant.options).includes(value)) {
        if (!process.env.FAKE_ACP_VARIANT_STICKS) currentVariant = value;
        configCalls.push({ method: msg.method, params: msg.params });
        if (process.env.FAKE_ACP_DUMP) {
          writeFileSync(`${process.env.FAKE_ACP_DUMP}.config.json`, JSON.stringify(configCalls, null, 2));
        }
        resultAndConfigUpdates(msg.id, process.env.FAKE_ACP_EMPTY_VARIANT_ACK ? {} : { configOptions: configOptions() }, "effort", msg.params.sessionId);
        break;
      }
      if (configId === "mode" && modes.includes(value)) {
        currentMode = value;
        configCalls.push({ method: msg.method, params: msg.params });
        if (process.env.FAKE_ACP_DUMP) {
          writeFileSync(`${process.env.FAKE_ACP_DUMP}.config.json`, JSON.stringify(configCalls, null, 2));
        }
        result(msg.id, process.env.FAKE_ACP_EMPTY_MODE_ACK ? {} : { configOptions: configOptions() });
        break;
      }
      // Antigravity refuses a model its sign-in cannot use right here (FAKE_ACP_REJECT_MODEL: ids or "*"; {id} in FAKE_ACP_REJECT_MESSAGE is the refused one)
      const refused = configId === "model" && ["*", String(value)].some((id) => (process.env.FAKE_ACP_REJECT_MODEL ?? "").split(",").includes(id));
      if (configId !== "model" || !models.includes(value) || refused) {
        if (refused) { configCalls.push({ method: msg.method, params: msg.params, rejected: true }); if (process.env.FAKE_ACP_DUMP) writeFileSync(`${process.env.FAKE_ACP_DUMP}.config.json`, JSON.stringify(configCalls, null, 2)); }
        const wording = process.env.FAKE_ACP_REJECT_MESSAGE ?? "Model '{id}' is not available for the current authentication method.";
        out({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: refused ? wording.replace("{id}", String(value)) : `Invalid params: model not found: ${value}`, data: { modelId: value } } });
        break;
      }
      // FAKE_ACP_MODEL_STICKS: answer OK and keep the old model anyway. Nothing
      // in the protocol forbids it, and it is the shape core.ts's confirmation
      // guard exists for — an error is loud, this is silent.
      if (!process.env.FAKE_ACP_MODEL_STICKS) {
        currentModel = value;
        currentVariant = variantConfigs[value]?.currentValue;
      }
      configCalls.push({ method: msg.method, params: msg.params });
      if (process.env.FAKE_ACP_DUMP) {
        writeFileSync(`${process.env.FAKE_ACP_DUMP}.config.json`, JSON.stringify(configCalls, null, 2));
      }
      resultAndConfigUpdates(msg.id, { configOptions: configOptions() }, "model", msg.params.sessionId);
      break;
    }
    case "session/prompt": {
      emitConfigUpdates("session/prompt", msg.params.sessionId);
      if (process.env.FAKE_ACP_DUMP && process.env.FAKE_ACP_VARIANTS) {
        writeFileSync(`${process.env.FAKE_ACP_DUMP}.selection.json`, JSON.stringify({
          sessionId: msg.params.sessionId, model: currentModel, variant: currentVariant,
        }));
      }
      if (process.env.FAKE_ACP_DUMP && process.env.FAKE_ACP_DUMP_PROMPT === "1") {
        writeFileSync(`${process.env.FAKE_ACP_DUMP}.prompt.json`, JSON.stringify(msg.params?.prompt ?? null, null, 2));
      }
      if (process.env.FAKE_ACP_PROMPT_LOG) {
        const blocks = Array.isArray(msg.params?.prompt) ? msg.params.prompt : [];
        appendFileSync(process.env.FAKE_ACP_PROMPT_LOG, `${JSON.stringify(blocks.map((block: any) => block?.text ?? "").join("\n"))}\n`);
      }
      if (failRpc(msg)) return;
      const fileMode = process.env.FAKE_ACP_MODE_FILE && existsSync(process.env.FAKE_ACP_MODE_FILE)
        ? readFileSync(process.env.FAKE_ACP_MODE_FILE, "utf8").trim() : "";
      if (fileMode === "grok-free-usage" || fileMode.startsWith("grok-free-usage ")) {
        const resets = fileMode.slice("grok-free-usage".length).trim() || "Usage resets over a rolling 24-hour window";
        out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "tc-search", title: "web_search", status: "in_progress" } } });
        out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId: "tc-search", status: "completed",
          content: [{ type: "content", content: { type: "text", text: "3 results" } }] } } });
        out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "Found three sources so far" } } } });
        recordMethod("session/prompt.error");
        out({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "Rate limited: API error (status 429 Too Many Requests): " +
          "subscription:free-usage-exhausted: You've used all the included free usage for model grok-4.7 for now. " +
          `${resets} — tokens (actual/limit): 1002819/1000000. Upgrade to a SuperGrok plan for more usage.` } });
        return;
      }
      if (fileMode === "opencode-key-expired") {
        // OpenCode on 2026-10-19: its provider refused an expired key, and
        // OpenCode's ACP answered the prompt with a JSON-RPC internal error
        // carrying the provider's words.
        recordMethod("session/prompt.error");
        out({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "Internal error: This API key has expired. Create a new API key in OpenCode Console and " +
          "replace it in your client or secret store. Signing in again will not renew this key.", data: { service: "session", errorName: "APIError" } } });
        return;
      }
      if (fileMode === "usage-limit") {
        recordMethod("session/prompt.error");
        out({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "Internal error", data: { message:
          "429 Too Many Requests: Your team 6f1c2d3e has either used all available credits or reached its monthly spending limit. " +
          "To continue making API requests, please purchase more credits or raise your spending limit." } } });
        return;
      }
      if (fileMode === "quota-retry-info") {
        recordMethod("session/prompt.error");
        out({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "Internal error", data: { error: {
          code: 429, status: "RESOURCE_EXHAUSTED", message: "Resource has been exhausted (e.g. check quota).",
          details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: process.env.FAKE_ACP_RETRY_DELAY ?? "3600s" }],
        } } } });
        return;
      }
      if (playAcpReplyTurn(fileMode, out)) { result(msg.id, { stopReason: "end_turn" }); return; }
      if (fileMode === "unauthorized") {
        recordMethod("session/prompt.error");
        out({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Authentication required",
          data: { message: "401 Unauthorized: Incorrect API key provided" } } });
        return;
      }
      if (mode === "stderr-key-expired") {
        // What the real OpenCode CLI did live on 2026-10-19 with the expired
        // key: it logged its provider's refusal and kept retrying.
        process.stderr.write("ERROR service=session error=APIError 401: This API key has expired. Create a new API key in OpenCode Console.\n");
        hangingPromptId = msg.id;
        hangKeepAlive = setInterval(() => {}, 1_000);
        return;
      }
      if (fileMode === "stderr-401" || mode === "stderr-401") {
        // The Hermes shape: its provider refuses the key, it logs the 401 to
        // stderr, then retries and falls back inside its own process and
        // never answers the prompt. The driver must read the log and fail
        // the turn as a sign-in failure without waiting for the idle guard.
        process.stderr.write("Loaded env from ~/.hermes/.env\n");
        process.stderr.write("WARNING provider kimi-coding: Error code: 401 - {'error': {'message': 'Invalid Authentication', 'type': 'invalid_authentication_error'}}\n");
        hangingPromptId = msg.id;
        hangKeepAlive = setInterval(() => {}, 1_000);
        return;
      }
      if (mode === "hang" || fileMode === "hang") {
        // never resolve the prompt on our own — lets tests exercise interrupt
        hangingPromptId = msg.id;
        hangKeepAlive = setInterval(() => {}, 1_000);
        return;
      }
      if (mode === "stall-after-text") {
        // Stream a chunk, then go fully silent forever: no updates, no result,
        // no exit. This is the shape of a wedged OpenCode agent that stopped
        // mid-answer — the driver's prompt idle guard must fail the turn on
        // its own, because nothing else will ever arrive.
        out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "half an answer, then silence" } } } });
        hangingPromptId = msg.id;
        hangKeepAlive = setInterval(() => {}, 1_000);
        return;
      }
      if (mode === "quiet-tool") {
        // Start a tool, stay silent while it "runs" (a long build or test
        // suite prints nothing), then finish it and answer. The idle guard
        // must wait for the running tool rather than stop the turn.
        const quietMs = Number(process.env.FAKE_ACP_QUIET_TOOL_MS) || 400;
        out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "tc-quiet", title: "long build", status: "in_progress" } } });
        setTimeout(() => {
          out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId: "tc-quiet", status: "completed", content: [{ type: "content", content: { type: "text", text: "build ok" } }] } } });
          out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "the build finished" } } } });
          out({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
        }, quietMs);
        return;
      }
      if (mode === "fail-after-text") {
        // Stream real text, THEN fail the turn — the shape of a crash
        // mid-answer. This is the one case where the routine-failed/done
        // notification dedup is load-bearing: the reply is non-empty, so
        // nothing else suppresses the generic done.
        out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "half a report, then a crash" } } } });
        recordMethod("session/prompt.error");
        out({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "fake acp: turn failed after streaming" } });
        return;
      }
      const complete = () => {
        recordMethod("session/prompt.result");
        result(
          msg.id,
          // FAKE_ACP_USAGE_ROOT reproduces opencode 1.18.18's shape: usage at
          // the result root with an empty _meta, instead of usage under _meta.
          process.env.FAKE_ACP_USAGE_ROOT
            ? { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5 }, _meta: {} }
            : { stopReason: "end_turn", _meta: { inputTokens: 10, outputTokens: 5 } },
        );
      };
      const promptText = String(msg.params?.prompt?.[0]?.text ?? "");
      // A delegated reply woke this bot (control-plane continuation): the
      // harness revived it to fold the result in. Synthesize instead of
      // driving the mode's usual delegate/ask flow, which would loop or
      // re-ask for approval on a turn the user did not initiate.
      const wokeFromDelegation = promptText.includes("[A delegated task just completed]")
        || promptText.includes("[A delegated task failed]");
      if (wokeFromDelegation) {
        fakeLog("branch: wokeFromDelegation");
        const failed = promptText.includes("[A delegated task failed]");
        const sawResult = promptText.includes("replied to the delegated task");
        out({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            update: {
              sessionUpdate: "agent_message_chunk",
              content: {
                text: failed
                  ? "woke after delegation failure: will tell the user"
                  : sawResult
                    ? "woke after delegation: saw the result"
                    : "woke after delegation: no result",
              },
            },
          },
        });
        complete();
        return;
      }
      if (mode === "chief-delegate" && agentsMcp && promptText.includes("CHECK_STATUS")) {
        fakeLog(`branch: CHECK_STATUS savedTaskId=${JSON.stringify(savedDelegatedTaskId())}`);
        const savedTaskId = savedDelegatedTaskId();
        if (!savedTaskId) {
          out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "status check skipped: no delegated task id" } } } });
          complete();
          return;
        }
        void driveMcp(agentsMcp, [
          {
            name: "check_delegation",
            args: () => ({ task_id: savedTaskId }),
          },
        ])
          .then((reply) => {
            out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: `status: ${reply}` } } } });
            complete();
          })
          .catch((e) => {
            out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: `status error: ${(e as Error).message}` } } } });
            complete();
          });
        return;
      }
      if (mode === "chief-delegate" && promptText.includes("CHIEF_RESULT_CONTEXT")) {
        const sawDelegatedResult =
          promptText.includes("@LongWorker replied to the delegated task")
          && promptText.includes("long delegated task");
        out({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            update: {
              sessionUpdate: "agent_message_chunk",
              content: {
                text: sawDelegatedResult
                  ? "chief saw delegated result: long delegated task"
                  : "chief did not see delegated result",
              },
            },
          },
        });
        complete();
        return;
      }
      if (
        mode === "chief-delegate"
        && agentsMcp
        && promptText.includes("ASSIGN_TO_PEER")
        && !promptText.includes("CHIEF_FOLLOW_UP")
      ) {
        void driveMcp(agentsMcp, [
          { name: "list_bots", args: () => ({}) },
          {
            name: "delegate_bot",
            args: (list) => ({
              bot_id: /id: ([\w-]+)/.exec(list)?.[1] ?? "",
              message: "long delegated task",
              reason: "background assignment",
            }),
          },
        ])
          .then((reply) => {
            rememberDelegatedTaskId(/Task id: ([\w-]+)/.exec(reply)?.[1] ?? "");
            out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: `assigned: ${reply}` } } } });
            complete();
          })
          .catch((e) => {
            const message = e instanceof Error ? e.message : String(e);
            out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: `delegate error: ${message}` } } } });
            complete();
          });
        return;
      }
      if (mode === "ask-peer" && agentsMcp) {
        // the comms e2e: reach a peer bot through the injected agents proxy and
        // reply with what it said (the peer's fake runs plain happy: no agents
        // server at depth 1, so no recursion). "roster only" stops at list_bots.
        void driveMcp(agentsMcp, promptText.includes("roster only") ? [{ name: "list_bots", args: () => ({}) }] : [
          { name: "list_bots", args: () => ({}) },
          {
            name: "ask_bot",
            args: (list) => ({ bot_id: /id: ([\w-]+)/.exec(list)?.[1] ?? "", message: "ping from fake" }),
          },
        ])
          .then((reply) => {
            out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: `peer says: ${reply}` } } } });
            complete();
          })
          .catch((e) => {
            out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: `peer error: ${(e as Error).message}` } } } });
            complete();
          });
        return;
      }
      if (mode === "create-peer" && agentsMcp) {
        void driveMcp(agentsMcp, [
          {
            name: "create_bot",
            args: () => ({
              name: "Pixel",
              role: "Product designer",
              instructions: "Design and review the user experience.",
            }),
          },
          {
            name: "delegate_bot",
            args: (created) => ({
              bot_id: /id: ([\w-]+)/.exec(created)?.[1] ?? "",
              message: "Review the new onboarding flow.",
              reason: "design review",
            }),
          },
        ])
          .then((reply) => {
            out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: `team created: ${reply}` } } } });
            complete();
          })
          .catch((e) => {
            const message = e instanceof Error ? e.message : String(e);
            out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: `create error: ${message}` } } } });
            complete();
          });
        return;
      }
      if (mode === "echo-gated") {
        // echoing the WHOLE prompt (system + turn text) lets a test assert
        // both what a drained turn was sent and what it was NOT sent (e.g.
        // the webhook untrusted-data paragraph a steered turn must not get)
        const finish = () => {
          out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: `echo: ${promptText}` } } } });
          complete();
        };
        const gate = process.env.FAKE_ACP_GATE_FILE;
        // FAKE_ACP_STARTED_FILE: written the moment the prompt arrives, so a
        // test can act "during the turn" (after the harness's pre-turn
        // checkpoint) without racing the busy flag, which flips at claim.
        const started = process.env.FAKE_ACP_STARTED_FILE;
        if (started) writeFileSync(started, String(Date.now()));
        if (gate && !existsSync(gate)) {
          const poll = setInterval(() => {
            if (!existsSync(gate)) return;
            clearInterval(poll);
            finish();
          }, 50);
          return;
        }
        finish();
        return;
      }
      if (mode === "delegate-peer" && agentsMcp) {
        // async peer-handoff e2e: queue the delegation and return
        // immediately; the harness fires the peer's depth-1 turn after our
        // turn settles. We don't need the peer's reply in our text — the
        // comms e2e verifies the channel mirroring on its own.
        void driveMcp(agentsMcp, [
          { name: "list_bots", args: () => ({}) },
          {
            name: "delegate_bot",
            args: (list) => ({
              bot_id: /id: ([\w-]+)/.exec(list)?.[1] ?? "",
              message: "delegated task",
              reason: "followup",
            }),
          },
        ])
          .then((reply) => {
            out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: `delegated: ${reply}` } } } });
            complete();
          })
          .catch((e) => {
            out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: `delegate error: ${(e as Error).message}` } } } });
            complete();
          });
        return;
      }
      if (mode === "image") {
        out({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "image", data: ONE_PIXEL_PNG, mimeType: "image/png" },
            },
          },
        });
      } else if (mode === "interleave") playInterleaveTurn();
      else if (mode === "reasoning-only") playReasoningTurn();
      else if (mode !== "empty-reply") playTurn();
      if (mode === "safe-agent-reads" && agentsMcp) {
        const entry = agentsMcp;
        // Deliberately independent of the app's policy catalog. These are the
        // two exact calls in the reported regression, repeated in one turn.
        void (async () => {
          for (const name of ["list_bots", "session_search", "list_bots"]) {
            const nativeAuto = argv[argv.indexOf("--permission-mode") + 1] === "auto";
            if (!nativeAuto) {
              const allowed = await new Promise<boolean>((resolve) => {
                pendingPermissionId = 9100;
                onPermissionAnswered = resolve;
                out({ jsonrpc: "2.0", id: pendingPermissionId, method: "session/request_permission", params: {
                  toolCall: { toolCallId: `fixture-${name}`, kind: "other", title: `agents__${name}`, rawInput: {} },
                  options: [{ optionId: "allow-once", kind: "allow_once" }, { optionId: "reject", kind: "reject_once" }],
                } });
              });
              if (!allowed) { complete(); return; }
            }
            const text = await driveMcp(entry, [{ name, args: () => name === "session_search" ? { query: "approval fixture" } : {} }], true);
            out({ jsonrpc: "2.0", method: "session/update", params: { update: {
              sessionUpdate: "agent_message_chunk", content: { text: `${name}: ${text}\n` },
            } } });
          }
          complete();
        })().catch((error) => out({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: String(error) } }));
        return;
      }
      if (mode === "permission") {
        // ask the client to approve a tool, then — like a real agent once its
        // card is answered — close the turn with a visible reply instead of
        // ending bare (a bare end_turn is the lost-turn failure, not a success)
        pendingPermissionId = 9001;
        onPermissionAnswered = () => {
          out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "handled the permission decision" } } } });
          complete();
        };
        out({
          jsonrpc: "2.0",
          id: pendingPermissionId,
          method: "session/request_permission",
          params: {
            toolCall: process.env.FAKE_ACP_PERMISSION_TOOL_CALL
              ? JSON.parse(process.env.FAKE_ACP_PERMISSION_TOOL_CALL)
              : { kind: "execute", rawInput: { command: "echo hi" }, title: "echo hi" },
            options: [
              { optionId: "allow-once", kind: "allow_once" },
              // Grok offers a session-wide allow on some requests and omits
              // it on others; the driver must cope with both.
              ...(process.env.FAKE_ACP_ALLOW_ALWAYS ? [{ optionId: "allow-always", kind: "allow_always" }] : []),
              { optionId: "reject", kind: "reject_once" },
            ],
          },
        });
        return;
      }
      // A selection sent over the permission channel with no `interaction_`
      // id: several one-time allow answers, so its shape makes it a question.
      if (mode === "select") {
        pendingPermissionId = 9003;
        onPermissionAnswered = () => {
          out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "answered the selection" } } } });
          complete();
        };
        out({
          jsonrpc: "2.0",
          id: pendingPermissionId,
          method: "session/request_permission",
          params: {
            toolCall: { toolCallId: "call_deploy_target", kind: "other", title: "Where should I deploy?" },
            options: [
              { optionId: "staging-id", kind: "allow_once", name: "Staging" },
              { optionId: "production-id", kind: "allow_once", name: "Production" },
              { optionId: "cancel-id", kind: "reject_once", name: "Cancel" },
            ],
          },
        });
        return;
      }
      if (mode === "question") {
        pendingPermissionId = 9002;
        onPermissionAnswered = () => {
          out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "answered the question" } } } });
          complete();
        };
        out({
          jsonrpc: "2.0",
          id: pendingPermissionId,
          method: "session/request_permission",
          params: {
            toolCall: { toolCallId: "interaction_color", kind: "other", title: "Which color?" },
            options: [
              { optionId: "blue-id", kind: "allow_once", name: "Blue" },
              {
                optionId: "green-id",
                kind: "allow_once",
                name: process.env.FAKE_ACP_PAD_QUESTION_OPTION ? " Green " : "Green",
              },
            ],
          },
        });
        return;
      }
      complete();
      break;
    }
    case "session/cancel":
      // the interrupted prompt resolves as cancelled
      if (hangingPromptId !== null) {
        result(hangingPromptId, { stopReason: "cancelled", _meta: {} });
        if (hangKeepAlive) clearInterval(hangKeepAlive);
        hangingPromptId = null;
        hangKeepAlive = null;
      }
      break;
    default:
      if (msg.id !== undefined) out({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } });
  }
}

// Failure-as-reply turns, inline because tests copy this file out of the repo (fakes-self-contained.test.ts): Hermes/DeepInfra 402 as reply
// text (2026-09-30), one-chunk-reply (2026-10-17), and a quota page as the reply (2026-10-26, 2026-12-16): plain, markdown head, or after a tool.
function playAcpReplyTurn(mode: string, out: (message: unknown) => void): boolean {
  const update = (update: object) => out({ jsonrpc: "2.0", method: "session/update", params: { update } });
  const chunk = (text: string) => update({ sessionUpdate: "agent_message_chunk", content: { text } });
  if (mode === "quota-page-reply" || mode === "quota-page-markdown" || mode === "quota-page-after-tool") {
    const page = (mode === "quota-page-markdown" ? "**Usage Limit Reached**" : "Usage Limit Reached") +
      "\n\nYou have reached your current quota for this period. Your limit will reset in 5 days, 12 hours.";
    if (mode === "quota-page-after-tool") {
      chunk("Let me look that up.");
      update({ sessionUpdate: "tool_call", toolCallId: "tc-quota", title: "web_search", status: "in_progress" });
      update({ sessionUpdate: "tool_call_update", toolCallId: "tc-quota", status: "completed", content: [{ type: "content", content: { type: "text", text: "3 results" } }] });
    }
    for (const text of [page.slice(0, 9), page.slice(9, 50), page.slice(50)]) chunk(text);
    return true;
  }
  const oneChunk = mode.startsWith("one-chunk-reply ");
  if (mode !== "billing-reply" && mode !== "login-expired-reply" && mode !== "checkpoint-reply" && !oneChunk) return false;
  const reply = oneChunk ? mode.slice("one-chunk-reply ".length)
    : mode === "checkpoint-reply" ? "Agent execution error: could not find doneCh for checkpoint"
    : mode === "login-expired-reply" ? "Login expired · Run /login to sign in again, or re-authenticate your Anthropic profile"
    : "Billing or credits exhausted: HTTP 402: You need positive balance to do inference. Please add balance manually or setup top-up\n\n" +
      "Deepinfra reported that billing, credits, or account entitlement is exhausted for XiaomiMiMo/MiMo-V2.6-Pro. Add credits or update billing " +
      "with that provider, then retry. You can switch providers temporarily with /model <model> --provider <provider>.";
  for (const text of oneChunk ? [reply] : [reply.slice(0, 12), reply.slice(12, 60), reply.slice(60)]) chunk(text);
  return true;
}
