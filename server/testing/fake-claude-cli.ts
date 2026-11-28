#!/usr/bin/env node
import { out } from "./fake-model-evidence.ts";
// Fake of the claude CLI's stream-json surface, for driver tests.
// Reads the prompt from stdin (one stream-json line), then plays a
// scripted session. Failure modes are toggled by env var, mirroring how
// the real thing misbehaves:
//
//   FAKE_CLAUDE_MODE   happy (default) | exit-early | hang | malformed |
//                      dead-session (fails only when --resume is passed)
//                      | resume-dies-after-init (a --resume launch emits
//                        init, then exits without result or output)
//                      | stream (partial-message text deltas before the
//                        whole-message frame, plus subagent noise to drop)
//                      | not-logged-in (the frames a signed-out CLI really
//                        sends, captured from 2.1.263)
//                      | api-error (non-auth failure with no model output)
//                      | usage-limit, usage-limit-after-text, usage-limit-stated
//                      | unauthorized, login-expired-result
//   FAKE_CLAUDE_MODE_FILE when this file exists, its trimmed contents are
//                      the mode for each new turn, read fresh, so one
//                      server can switch a fake engine between turns.
//   FAKE_CLAUDE_DUMP writes the invocation and private MCP config for assertions.
//   FAKE_CLAUDE_TEXT_FILE path whose contents are the one-shot text mode's
//                      reply, read fresh each run so a suite sharing one
//                      server can vary it per test. A missing file, or a body
//                      of exactly __FAIL__, makes the call fail outright —
//                      the shape a caller's fallback path has to survive.
//   FAKE_CLAUDE_TEXT_DUMP like FAKE_CLAUDE_DUMP, but for one-shot text runs,
//                      so they never overwrite a turn's dump mid-test.
//   FAKE_CLAUDE_TEXT_HANG when set, the one-shot text mode never replies —
//                      the caller's abort signal is the only way it ends,
//                      which is exactly what its tests need to prove.
//   FAKE_CLAUDE_REPLIES JSON array of strings (or string arrays for multiple
//                      assistant items) used in order across turns. This makes
//                      bounded multi-turn orchestration deterministic.
//   FAKE_CLAUDE_REPLY_STATE Optional counter file shared by fresh CLI
//                      processes so scripted replies keep their order.
//   FAKE_CLAUDE_TOOL_CALLS JSON array of {name, input?, ok?}: the tool calls
//                      each turn makes, in order and before its reply text —
//                      one tool_use (fresh id, that name and input) followed
//                      by its tool_result (is_error unless ok, default true).
//                      Unset, a turn makes the single default Bash call.
//   FAKE_CLAUDE_HOOKS  1: honour the `hooks` block of the --settings file the
//                      way the real CLI does — after each tool_result run
//                      every PostToolUse command with the event JSON on
//                      stdin (synchronously, inheriting this env), and once
//                      at the end run the Stop commands.
//   FAKE_CLAUDE_ASK    1: before each scripted tool call, run the matching
//                      PreToolUse hooks (applying their updatedInput), then,
//                      when launched with --permission-prompt-tool, ask the
//                      `ogb` server from --mcp-config the way the real CLI
//                      does, wait for the answer, and run the tool with the
//                      answer's updatedInput (or not at all on a deny).
//   FAKE_CLAUDE_ASK_PLAN path to a JSON array of {promptIncludes, calls}: a
//                      room-plan turn whose prompt contains promptIncludes
//                      first makes those tool calls, each asked the way
//                      FAKE_CLAUDE_ASK asks. Each rule fires once (tracked in
//                      `${path}.used.json`), so a resumed turn does not ask again.
//   FAKE_CLAUDE_EXEC   1: really run scripted Bash calls with /bin/sh in the
//                      turn's cwd and return their output.
//   FAKE_CLAUDE_TOOL_LOG path: append one JSON line per scripted tool call —
//                      what the model asked, what the permission ask saw,
//                      the answer, and what ran.
//   FAKE_CLAUDE_COMPACT 1: on this process's second and later turns, play a
//                      compaction the way the CLI does — run the PreCompact
//                      hooks (trigger auto), then the SessionStart hooks with
//                      source "compact", and treat whatever SessionStart's
//                      stdout said as context by echoing it into the reply.
//   FAKE_CLAUDE_TURN_STATE path of a counter file shared by fresh CLI
//                      processes, so FAKE_CLAUDE_COMPACT's "second turn"
//                      survives a respawn between turns.
//   FAKE_CLAUDE_CONTEXT_TOKENS report this latest-prompt size in a scripted
//                      room-plan reply, for automatic compaction fixtures.
//   FAKE_CLAUDE_AUTH   in (default) | out | unsupported | malformed | inherited-api-key
//                      | anthropic-profile (borrowed oauth_token), what `auth status` reports; FAKE_CLAUDE_EMAIL adds the account email there, so two fakes can be two distinct logins (sameRoute)
//   FAKE_CLAUDE_AUTO_UNAVAILABLE_MODELS comma-separated --model values for
//                      which `--permission-mode auto` starts in "default",
//                      the way the real CLI (2.1.266) does for Haiku 4.5 and
//                      Sonnet 4.5: init reports the mode it actually runs in.
//   FAKE_CLAUDE_STEER_AFTER_RESULT 1: a message that arrives mid-turn is NOT
//                      folded in. The real CLI does this when the message
//                      lands during the turn's last model call: it emits the
//                      turn's `result`, then plays the message as a turn of
//                      its own (init, reply, result) in the same process.
//   FAKE_CLAUDE_MODE=connect-policy answers "connect my X" the way
//                      Atomic's connect rule says when the system prompt
//                      carries it: marketplace_search and open_marketplace
//                      through the real agents proxy, then a short reply;
//                      a build plan when the rule is missing.
//   FAKE_CLAUDE_MCP_LIST "Name|url|state" lines (state connected or auth):
//                      the claude.ai connectors `claude mcp list` prints;
//                      state local prints one of the machine's own servers.
//   FAKE_CLAUDE_STEER_TOOL JSON {name, arguments}: that turn calls this tool on
//                      the mounted `agents` MCP server, through the real proxy
//                      and the token it was launched with, and replies with
//                      the tool's answer.
//
// Keep this file dependency-free — it runs as a bare `node` subprocess.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { runRoomHandoffAgent } from "./room-handoff-agent.ts";

const envMode = process.env.FAKE_CLAUDE_MODE ?? "happy";
const modeFromFile = () => {
  const file = process.env.FAKE_CLAUDE_MODE_FILE;
  try {
    return file && existsSync(file) ? readFileSync(file, "utf8").trim() || envMode : envMode;
  } catch {
    return envMode;
  }
};
let mode = modeFromFile();
const scriptedReplies = (() => {
  try {
    const parsed = JSON.parse(process.env.FAKE_CLAUDE_REPLIES ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is string | string[] =>
      typeof value === "string" || (Array.isArray(value) && value.every((part) => typeof part === "string"))
    );
  } catch {
    return [];
  }
})();
type ScriptedToolCall = { name: string; id?: string; input: Record<string, unknown>; ok: boolean; output?: unknown };
// null = unset (or unparseable): keep the single default Bash call.
const scriptedToolCalls: ScriptedToolCall[] | null = (() => {
  const raw = process.env.FAKE_CLAUDE_TOOL_CALLS;
  if (raw === undefined) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed
      .filter((call): call is { name: string; id?: unknown; input?: unknown; ok?: unknown; output?: unknown } => typeof call?.name === "string")
      .map((call) => ({
        name: call.name,
        ...(typeof call.id === "string" ? { id: call.id } : {}),
        input: call.input && typeof call.input === "object" && !Array.isArray(call.input) ? call.input as Record<string, unknown> : {},
        ok: call.ok !== false,
        output: call.output,
      }));
  } catch {
    return null;
  }
})();
let toolUseCount = 0;
let scriptedReplyIndex = 0;
const nextScriptedReply = (): string[] => {
  const stateFile = process.env.FAKE_CLAUDE_REPLY_STATE;
  let index = scriptedReplyIndex;
  if (stateFile) {
    try {
      index = Number(readFileSync(stateFile, "utf8")) || 0;
    } catch {}
    writeFileSync(stateFile, String(index + 1));
  } else {
    scriptedReplyIndex += 1;
  }
  const reply = scriptedReplies[index] ?? "hello from fake claude";
  return Array.isArray(reply) ? reply : [reply];
};

const argv = process.argv.slice(2);
const settingsHooks: Record<string, Array<{ hooks?: Array<{ type?: string; command?: string; timeout?: number }> }>> = (() => {
  if (process.env.FAKE_CLAUDE_HOOKS !== "1") return {};
  const i = argv.indexOf("--settings");
  if (i === -1) return {};
  try {
    const parsed = JSON.parse(readFileSync(argv[i + 1]!, "utf8"));
    return parsed && typeof parsed.hooks === "object" ? parsed.hooks : {};
  } catch {
    return {};
  }
})();
/** Run every command hook registered for `event`, like the real CLI: JSON on
 * stdin, wait for exit (bounded), ignore its output except to a dump. */
function runHooks(event: string, payload: Record<string, unknown>): string {
  let stdout = "";
  for (const entry of settingsHooks[event] ?? []) {
    for (const hook of entry.hooks ?? []) {
      if (hook.type !== "command" || !hook.command) continue;
      const result = spawnSync(hook.command, {
        shell: true,
        input: JSON.stringify({ hook_event_name: event, session_id: "fake-session", cwd: process.cwd(), ...payload }),
        env: process.env,
        timeout: ((hook.timeout ?? 5) + 1) * 1000,
        stdio: ["pipe", "pipe", "pipe"],
        encoding: "utf8",
      });
      stdout += result.stdout ?? "";
    }
  }
  return stdout;
}
/** PreToolUse hooks for `name`, the way the CLI applies them: each matching
 * command gets the event on stdin; an updatedInput it prints replaces the
 * input for everything after it. */
function preToolUse(name: string, input: Record<string, unknown>): Record<string, unknown> {
  let current = input;
  for (const entry of (settingsHooks.PreToolUse ?? []) as Array<{ matcher?: string; hooks?: Array<{ type?: string; command?: string; timeout?: number }> }>) {
    if (entry.matcher && entry.matcher !== name) continue;
    for (const hook of entry.hooks ?? []) {
      if (hook.type !== "command" || !hook.command) continue;
      const result = spawnSync(hook.command, {
        shell: true,
        input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "fake-session", cwd: process.cwd(), tool_name: name, tool_input: current }),
        env: process.env,
        timeout: ((hook.timeout ?? 5) + 1) * 1000,
        encoding: "utf8",
      });
      try {
        const updated = JSON.parse(result.stdout || "{}")?.hookSpecificOutput?.updatedInput;
        if (updated && typeof updated === "object" && !Array.isArray(updated)) current = updated;
      } catch {}
    }
  }
  return current;
}

/** Ask through --permission-prompt-tool; null when the CLI would not ask. */
function askPermission(name: string, input: Record<string, unknown>): { behavior: string; updatedInput?: Record<string, unknown>; message?: string } | null {
  const config = argAfter("--mcp-config");
  if (process.env.FAKE_CLAUDE_ASK !== "1" || argAfter("--permission-prompt-tool") === null || !config) return null;
  const result = spawnSync(process.execPath, [new URL("./fake-permission-ask.ts", import.meta.url).pathname, config, JSON.stringify({ tool_name: name, input })], {
    env: process.env,
    encoding: "utf8",
    timeout: 15 * 60_000,
  });
  try {
    return JSON.parse(String(result.stdout).trim().split("\n").pop() || "{}");
  } catch {
    return { behavior: "deny", message: "permission ask failed" };
  }
}

/** FAKE_CLAUDE_ASK_PLAN: the asked tool calls a room-plan turn makes first. */
function askPlannedCalls(said: string): void {
  const path = process.env.FAKE_CLAUDE_ASK_PLAN;
  if (!path || !existsSync(path)) return;
  const usedPath = `${path}.used.json`;
  const used: number[] = existsSync(usedPath) ? JSON.parse(readFileSync(usedPath, "utf8")) : [];
  const rules = JSON.parse(readFileSync(path, "utf8")) as Array<{ promptIncludes: string; calls: Array<{ name: string; input: Record<string, unknown> }> }>;
  const index = rules.findIndex((rule, at) => !used.includes(at) && said.includes(rule.promptIncludes));
  if (index < 0) return;
  writeFileSync(usedPath, JSON.stringify([...used, index]));
  for (const call of rules[index]!.calls) {
    const id = `tu-${process.pid}-${++toolUseCount}`;
    out({ type: "assistant", message: { content: [{ type: "tool_use", id, name: call.name, input: call.input }] } });
    const answer = askPermission(call.name, call.input);
    const allowed = !answer || answer.behavior === "allow";
    const output = allowed ? "ok" : answer?.message ?? "denied";
    if (process.env.FAKE_CLAUDE_TOOL_LOG) {
      appendFileSync(process.env.FAKE_CLAUDE_TOOL_LOG, `${JSON.stringify({ name: call.name, requested: call.input, answer, ran: allowed ? call.input : null })}\n`);
    }
    out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: !allowed, content: output }] } });
  }
}

function runTool(name: string, input: Record<string, unknown>, scripted: unknown): unknown {
  if (process.env.FAKE_CLAUDE_EXEC !== "1" || name !== "Bash" || typeof input.command !== "string") return scripted;
  // the fixture's PATH holds only node; a shell command needs the system's tools too
  const env = { ...process.env, PATH: `${process.env.PATH ?? ""}:/usr/bin:/bin:/usr/sbin:/sbin` };
  const result = spawnSync("/bin/sh", ["-c", input.command], { cwd: process.cwd(), encoding: "utf8", env, timeout: 60_000 });
  return `${result.stdout ?? ""}${result.stderr ?? ""}`;
}

let turnsPlayed = 0;
const argAfter = (flag: string): string | null => {
  const i = argv.indexOf(flag);
  return i === -1 ? null : (argv[i + 1] ?? null);
};


// Snapshot probes: both answer on argv alone and exit without reading stdin.
if (argv[0] === "--version") {
  // FAKE_CLAUDE_VERSION lets a test stand in for an older CLI: the driver
  // withholds flags that version predates (CLAUDE_FLAG_FLOORS).
  process.stdout.write(`${process.env.FAKE_CLAUDE_VERSION ?? "2.1.232"} (Claude Code)\n`);
  process.exit(0);
}

if (argv[0] === "update") {
  if (process.env.FAKE_CLAUDE_UPDATE === "fail") {
    process.stderr.write("fake-claude: simulated update failure\n");
    process.exit(1);
  }
  process.stdout.write("Claude Code is up to date.\n");
  process.exit(0);
}

// `claude mcp list`: the person's claude.ai connectors the way the real CLI
// prints them, from FAKE_CLAUDE_MCP_LIST (one "Name|url|state" per line,
// state connected or auth), so the Marketplace's Claude-account list can be
// checked without a real account.
if (argv[0] === "mcp" && argv[1] === "list") {
  const rows = (process.env.FAKE_CLAUDE_MCP_LIST ?? "").split("\n").filter(Boolean).map((row) => {
    const [name, url, state] = row.split("|");
    // "local": one of this machine's own Claude Code servers, not the account's.
    if (state === "local") return `${name}: ${url} - \u2714 Connected`;
    return `claude.ai ${name}: ${url} - ${state === "auth" ? "! Needs authentication" : "\u2714 Connected"}`;
  });
  process.stdout.write(["Checking MCP server health\u2026", "", ...rows, ""].join("\n"), () => process.exit(0));
} else if (argv[0] === "auth" && argv[1] === "login" && process.env.FAKE_CLAUDE_AUTH_FILE) {
  process.stdout.write("https://claude.com/cai/oauth/authorize?code=true&state=fixture\nPaste code here > ");
  for await (const chunk of process.stdin) {
    if (String(chunk).trim() !== "GOODCODE#fixture") process.exit(1);
    writeFileSync(process.env.FAKE_CLAUDE_AUTH_FILE, "in");
    if (process.env.FAKE_CLAUDE_MODE_FILE) writeFileSync(process.env.FAKE_CLAUDE_MODE_FILE, "happy");
    process.exit(0);
  }
} else if (argv[0] === "auth" && argv[1] === "status") {
  const auth = process.env.FAKE_CLAUDE_AUTH_FILE && existsSync(process.env.FAKE_CLAUDE_AUTH_FILE)
    ? readFileSync(process.env.FAKE_CLAUDE_AUTH_FILE, "utf8").trim() : process.env.FAKE_CLAUDE_AUTH ?? "in";
  if (auth === "unsupported") {
    process.stderr.write("error: unknown command 'auth'\n");
    process.exit(1);
  }
  if (auth === "malformed") {
    process.stdout.write("not json\n");
    process.exit(0);
  }
  const loggedIn = auth === "in" || auth === "anthropic-profile" || (auth === "inherited-api-key" && Boolean(process.env.ANTHROPIC_API_KEY));
  process.stdout.write(JSON.stringify({ loggedIn, authMethod: auth === "anthropic-profile" ? "oauth_token" : loggedIn ? "claude.ai" : "none",
    ...(loggedIn && process.env.FAKE_CLAUDE_EMAIL ? { email: process.env.FAKE_CLAUDE_EMAIL } : {}), apiProvider: "firstParty" }) + "\n",
    () => process.exit(auth === "out" ? 1 : 0),
  );
}

// One-shot helper mode used by generateText/reviewPermission. The prompt is
// deliberately read from stdin so sensitive review text never appears in
// argv or process listings.
if (argAfter("--output-format") === "text") {
  const prompt = await new Promise<string>((resolve) => {
    let input = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { input += chunk; });
    process.stdin.on("end", () => resolve(input));
  });
  const oneShotDump = process.env.FAKE_CLAUDE_TEXT_DUMP ?? process.env.FAKE_CLAUDE_DUMP;
  if (oneShotDump) {
    writeFileSync(
      oneShotDump,
      JSON.stringify({ pid: process.pid, argv, env: process.env, prompt, mcpConfig: null }, null, 2),
    );
  }
  if (process.env.FAKE_CLAUDE_TEXT_HANG) {
    // a repeating timer keeps the loop alive without settling the
    // top-level await, which Node would otherwise treat as fatal
    await new Promise(() => setInterval(() => {}, 1 << 30));
  }
  if (process.env.FAKE_CLAUDE_TEXT_FILE) {
    const file = process.env.FAKE_CLAUDE_TEXT_FILE;
    const reply = existsSync(file) ? readFileSync(file, "utf8") : "__FAIL__";
    if (reply.trim() === "__FAIL__") {
      process.stderr.write("fake one-shot text failed\n");
      process.exit(1);
    }
    process.stdout.write(reply);
    process.exit(0);
  }
  process.stdout.write("fake generated text\n");
  process.exit(0);
}

// Line-driven, like the real CLI under --input-format stream-json: each user
// message starts a turn; a message that arrives WHILE a turn is playing is
// folded into it (the real CLI delivers it before the next model call — the
// harness calls that a steer); the process stays alive with stdin open and
// exits only when stdin ends. `slow` leaves a gap between the tool result
// and the reply so a test can steer into it.
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
const sessionId = argAfter("--resume") ?? argAfter("--session-id") ?? "fake-session";
const model = argAfter("--model") ?? "claude-fake";
// The mode init reports: what was asked for, unless auto is unavailable for
// this model, in which case the real CLI silently runs Manual ("default").
const requestedPermissionMode = argAfter("--permission-mode") ?? "default";
const autoUnavailableFor = (process.env.FAKE_CLAUDE_AUTO_UNAVAILABLE_MODELS ?? "").split(",").filter(Boolean);
const permissionMode =
  requestedPermissionMode === "auto" && autoUnavailableFor.includes(model) ? "default" : requestedPermissionMode;
let dumped = false;
let turnRunning = false;
let steered: string[] = [];
const steerAfterResult = process.env.FAKE_CLAUDE_STEER_AFTER_RESULT === "1";
const queuedSteers: JsonValue[] = [];
// The CLI reads --mcp-config once, at launch, and keeps those servers (and
// the tokens in their env) for the life of the process. The driver deletes
// the file when the first turn settles, so read it now.
type McpServerLaunch = { command: string; args?: string[]; env?: Record<string, string> };
const launchMcpServers: Record<string, McpServerLaunch> = (() => {
  const configPath = argAfter("--mcp-config");
  if (!configPath) return {};
  try {
    return JSON.parse(readFileSync(configPath, "utf8")).mcpServers ?? {};
  } catch {
    return {};
  }
})();

/** One tools/call on a mounted stdio MCP server, the way the CLI makes it. */
const callMountedTool = (server: string, name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> => {
  const launch = launchMcpServers[server];
  if (!launch) return Promise.resolve({ text: `no ${server} server mounted`, isError: true });
  const child = spawn(launch.command, launch.args ?? [], { env: { ...process.env, ...launch.env }, stdio: ["pipe", "pipe", "ignore"] });
  return new Promise((resolve) => {
    let out = "";
    const finish = (value: { text: string; isError: boolean }) => {
      child.kill();
      resolve(value);
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      out += chunk;
      for (const line of out.split("\n")) {
        if (!line.trim()) continue;
        let msg: { id?: number; result?: { content?: Array<{ text?: string }>; isError?: boolean }; error?: { message?: string } };
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id !== 2) continue;
        if (msg.error) return finish({ text: msg.error.message ?? "error", isError: true });
        return finish({ text: msg.result?.content?.map((part) => part.text ?? "").join("") ?? "", isError: msg.result?.isError === true });
      }
    });
    child.on("error", (error) => finish({ text: error.message, isError: true }));
    const rpc = (id: number, method: string, params: unknown) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    rpc(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fake-claude", version: "1" } });
    rpc(2, "tools/call", { name, arguments: args });
  });
};
let stdinEnded = false;
let steerGateArmed = false;

// Ownership-race fixture: after accepting the first prompt, stop consuming
// stdin until the test creates this file. A large second write then leaves
// adapter.steer() genuinely pending while the first turn settles and another
// HTTP request deletes or switches the bot.
const armSteerGate = () => {
  const gate = process.env.FAKE_CLAUDE_STEER_GATE;
  if (!gate || steerGateArmed) return;
  steerGateArmed = true;
  process.stdin.pause();
  const poll = setInterval(() => {
    if (!existsSync(gate)) return;
    clearInterval(poll);
    process.stdin.resume();
  }, 10);
};

const promptText = (prompt: JsonValue): string => {
  const m = prompt && typeof prompt === "object" && !Array.isArray(prompt) ? (prompt as { message?: { content?: unknown } }).message : undefined;
  return typeof m?.content === "string" ? m.content : "";
};

const finishIfDone = () => {
  if (stdinEnded && !turnRunning) process.exit(0);
};

const playTurn = (prompt: JsonValue) => {
  mode = modeFromFile();
  turnRunning = true;
  steered = [];
  // Every prompt this process receives, one JSON object per line. FAKE_CLAUDE_DUMP
  // records only the first, which cannot show what a REUSED session was sent on
  // its second and later turns.
  if (process.env.FAKE_CLAUDE_PROMPTS) appendFileSync(process.env.FAKE_CLAUDE_PROMPTS, `${JSON.stringify(prompt)}\n`);
  if (!dumped && process.env.FAKE_CLAUDE_DUMP) {
    dumped = true;
    const configPath = argAfter("--mcp-config");
    let mcpConfig: unknown = null;
    if (configPath) {
      try {
        mcpConfig = JSON.parse(readFileSync(configPath, "utf8"));
      } catch {
        /* leave null — the test will see it */
      }
    }
    const systemPromptPath = argAfter("--append-system-prompt-file");
    const settingsPath = argAfter("--settings");
    const settings = settingsPath ? JSON.parse(readFileSync(settingsPath, "utf8")) : null;
    const settingsMode = settingsPath ? statSync(settingsPath).mode & 0o777 : null;
    let systemPrompt: string | null = null;
    if (systemPromptPath) {
      try {
        systemPrompt = readFileSync(systemPromptPath, "utf8");
      } catch {
        /* leave null — the test will see it */
      }
    }
    writeFileSync(
      process.env.FAKE_CLAUDE_DUMP,
      JSON.stringify({ pid: process.pid, cwd: process.cwd(), argv, env: process.env, prompt, systemPrompt, mcpConfig, settings, settingsMode }, null, 2),
    );
  }

  // A resumed session the CLI no longer has: it exits before any `init`
  // frame, so the prompt on stdin is never read. A FRESH launch (--session-id)
  // works normally, which is what makes recovery observable.
  if (mode === "dead-session" && argv.includes("--resume")) {
    process.stderr.write(`fake-claude: No conversation found with session ID: ${argAfter("--resume")}\n`);
    process.exit(1);
  }

  if (mode === "exit-early") {
    process.stderr.write("fake-claude: simulated crash before result\n");
    process.exit(3);
  }
  // transient-failure script for retry tests. FAKE_CLAUDE_TRANSIENTS is how
  // many launches fail transiently (503-shaped stderr, exit 5); the count of
  // launches so far lives in a state FILE because child processes cannot
  // mutate the parent's environment. When the quota is exhausted (or
  // FAKE_CLAUDE_STATE is unset) the turn completes normally.
  // FAKE_CLAUDE_PARTIAL_FAILS makes the FIRST launch emit a text delta
  // before failing — the partial-output guard must forbid retrying it.
  if (process.env.FAKE_CLAUDE_TRANSIENTS && process.env.FAKE_CLAUDE_STATE) {
    let launched = 0;
    try {
      launched = Number(readFileSync(process.env.FAKE_CLAUDE_STATE, "utf8")) || 0;
    } catch {}
    const quota = Number(process.env.FAKE_CLAUDE_TRANSIENTS) || 0;
    writeFileSync(process.env.FAKE_CLAUDE_STATE, String(launched + 1));
    out({ type: "system", subtype: "init", session_id: sessionId, model, permissionMode });
    if (launched < quota) {
      if (process.env.FAKE_CLAUDE_PARTIAL_FAILS) {
        out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "half an answer" } } });
      }
      process.stderr.write("claude: API error (503): service temporarily unavailable\n");
      process.exit(5);
    }
  }

  // the real CLI re-announces init on every turn of a live process
  out({ type: "system", subtype: "init", session_id: sessionId, model, permissionMode });

  // The CLI accepted the resumed session — it read the prompt — and then
  // died with nothing to show. The prompt may already have run tools, so
  // the driver must NOT send it again.
  if (mode === "resume-dies-after-init" && argv.includes("--resume")) {
    process.stderr.write("fake-claude: simulated crash after accepting the resumed session\n");
    process.exit(3);
  }

  if (mode === "api-error") {
    const text = "API Error: 529 Overloaded. This is a server-side issue, usually temporary.";
    out({ type: "assistant", message: { model: "<synthetic>", content: [{ type: "text", text }] }, error: "unknown", is_api_error_message: true });
    out({ type: "result", is_error: true, stop_reason: "stop_sequence", terminal_reason: "api_error", result: text });
    turnRunning = false;
    finishIfDone();
    return;
  }

  // Claude Code losing an OAuth renewal race to another of its processes on
  // the same login (seen on Windows, 2026-10-14). The first
  // FAKE_CLAUDE_REFRESH_CONFLICTS launches (default: every launch) answer
  // with the CLI's synthetic api-error frame and a failed result whose
  // stop_reason is the synthetic message's "stop_sequence", then stay alive
  // like the real CLI; launches past the quota answer normally. Launches are
  // counted in FAKE_CLAUDE_STATE.
  if (mode === "refresh-conflict") {
    let launched = 0;
    const state = process.env.FAKE_CLAUDE_STATE;
    if (state) {
      try { launched = Number(readFileSync(state, "utf8")) || 0; } catch {}
      writeFileSync(state, String(launched + 1));
    }
    const quota = process.env.FAKE_CLAUDE_REFRESH_CONFLICTS === undefined ? Infinity : Number(process.env.FAKE_CLAUDE_REFRESH_CONFLICTS) || 0;
    if (launched < quota) {
      const text = "Failed to refresh OAuth token: another Claude Code process is refreshing it or exited mid-refresh. This is usually transient; retry in a minute, and if it persists close other Claude Code processes or sign in again";
      out({ type: "assistant", message: { model: "<synthetic>", content: [{ type: "text", text }] }, error: "unknown", is_api_error_message: true });
      out({ type: "result", subtype: "success", is_error: true, stop_reason: "stop_sequence", terminal_reason: "api_error", result: text });
      turnRunning = false;
      finishIfDone();
      return;
    }
    out({ type: "assistant", message: { content: [{ type: "text", text: "renewed and answered" }] } });
    out({ type: "result", is_error: false, stop_reason: "end_turn", total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 5 } });
    turnRunning = false;
    finishIfDone();
    return;
  }

  if (mode === "usage-limit" || mode === "usage-limit-after-text" || mode === "usage-limit-stated" || mode === "unauthorized") {
    if (mode === "usage-limit-after-text") {
      out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Here is the first half of the answer" } } });
    }
    const resetAt = Math.floor(Date.now() / 1000) + 90 * 60;
    const text = mode === "unauthorized" ? "Invalid API key \u00b7 Please run /login"
      : mode === "usage-limit-stated" ? readFileSync(process.env.FAKE_CLAUDE_LIMIT_TEXT_FILE ?? "", "utf8").trim()
      : `Claude AI usage limit reached|${resetAt}`;
    out({
      type: "assistant",
      message: { model: "<synthetic>", content: [{ type: "text", text }] },
      error: mode === "unauthorized" ? "authentication_failed" : "rate_limit",
      is_api_error_message: true,
    });
    out({ type: "result", is_error: true, stop_reason: "stop_sequence", terminal_reason: "api_error", result: text });
    turnRunning = false;
    finishIfDone();
    return;
  }

  if (process.env.FAKE_CLAUDE_ROOM_PLAN) {
    askPlannedCalls(promptText(prompt));
    const progress = (text: string) => out({ type: "assistant", message: { content: [{ type: "text", text }] } });
    void runRoomHandoffAgent(argv, process.env.FAKE_CLAUDE_ROOM_PLAN, prompt, undefined, progress).then(text => {
      const contextTokens = Number(process.env.FAKE_CLAUDE_CONTEXT_TOKENS);
      const usage = Number.isSafeInteger(contextTokens) && contextTokens > 0 ? { input_tokens: contextTokens, output_tokens: 5 } : undefined;
      out({ type: "assistant", message: { content: [{ type: "text", text }], ...(usage ? { usage } : {}) } });
      out({ type: "result", is_error: false, stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } });
    }).catch(error => {
      out({ type: "result", is_error: true, result: String(error), stop_reason: "error" });
    }).finally(() => { turnRunning = false; finishIfDone(); });
    return;
  }

  // A stand-in for a model asked to "connect my X". With Atomic's connect
  // rule in its system prompt it does what the rule says, through the real
  // agents proxy: marketplace_search, then open_marketplace with the best
  // server_id, then one or two plain sentences. Without the rule it answers
  // the way the 2026-10-02 field failure did, with a build plan, so a test
  // that loses the rule fails on the reply.
  if (mode === "connect-policy") {
    const said = promptText(prompt).replace(/^(?:<system-reminder>[\s\S]*?<\/system-reminder>\s*)+/, "").trim();
    const systemPath = argAfter("--append-system-prompt-file");
    let system = "";
    try { system = systemPath ? readFileSync(systemPath, "utf8") : ""; } catch {}
    const service = (/connect(?: to)?(?: my)? (.+?)(?: so\b| to\b|[?.!]|$)/i.exec(said)?.[1] ?? said).trim();
    const reply = (text: string) => {
      out({ type: "assistant", message: { content: [{ type: "text", text }] } });
      out({ type: "result", is_error: false, stop_reason: "end_turn", total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 5 } });
      turnRunning = false;
      finishIfDone();
    };
    if (!system.includes("marketplace_search")) {
      reply(`Build a thin read-only ${service} layer yourself: create a developer app, get production keys, set up OAuth consents and a refresh-token cron.`);
      return;
    }
    const agentsTool = async (name: string, input: Record<string, unknown>) => {
      const id = `tu-${process.pid}-${++toolUseCount}`;
      out({ type: "assistant", message: { content: [{ type: "tool_use", id, name: `mcp__agents__${name}`, input }] } });
      const result = await callMountedTool("agents", name, input);
      out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: result.isError, content: [{ type: "text", text: result.text }] }] } });
      return result;
    };
    void (async () => {
      const found = await agentsTool("marketplace_search", { query: service });
      const serverId = /\(server_id ([^)\s]+)\)/.exec(found.text)?.[1];
      const none = found.isError || found.text.includes("Nothing in the Marketplace matches");
      await agentsTool("open_marketplace", { query: service, ...(serverId ? { server_id: serverId } : {}) });
      reply(none
        ? `${service} isn't available in the Marketplace yet. Want to send it to Chibitek as an idea? The button below does it.`
        : `${service} is in the Marketplace. Use the button below to connect it, then ask me again.`);
    })();
    return;
  }

  if (mode === "hang") {
    // stay alive until killed — lets tests exercise interrupt + the
    // permission broker while a turn is officially in flight
    setInterval(() => {}, 1_000);
    return;
  }

  if (mode === "malformed") {
    process.stdout.write("this is not json\n{broken\n");
  }

  // Auth can arrive only in the result or as a synthetic assistant frame.
  if (["login-expired-result", "invalid-auth-result", "network-error-result"].includes(mode)) {
    out({ type: "result", is_error: true, subtype: "error_during_execution",
      errors: [mode === "network-error-result" ? "API Error: Connection error."
        : mode === "invalid-auth-result" ? "Invalid API key · Please run /login"
        : "Login expired · Run /login to sign in again, or re-authenticate your Anthropic profile"] });
    turnRunning = false;
    finishIfDone();
    return;
  }

  if (mode === "not-logged-in") {
    out({
      type: "assistant",
      message: { model: "<synthetic>", content: [{ type: "text", text: "Not logged in \u00b7 Please run /login" }] },
      error: "authentication_failed",
      is_api_error_message: true,
    });
    out({
      type: "result",
      is_error: true,
      stop_reason: "stop_sequence",
      terminal_reason: "api_error",
      result: "Not logged in \u00b7 Please run /login",
    });
    turnRunning = false;
    finishIfDone();
    return;
  }

  if (mode === "stream") {
    const delta = (d: unknown) => out({ type: "stream_event", event: { type: "content_block_delta", delta: d } });
    delta({ type: "thinking_delta", thinking: "hmm" });
    delta({ type: "text_delta", text: "hello from " });
    delta({ type: "text_delta", text: "fake claude" });
    // subagent narration — the driver must drop this, not render it
    out({
      type: "stream_event",
      parent_tool_use_id: "task-1",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "SUBAGENT NOISE" } },
    });
  }

  let replyParts = nextScriptedReply();
  const defaultToolId = `tu-${process.pid}-${++toolUseCount}`;
  // FAKE_CLAUDE_TURN_STATE: a counter file so "second turn" survives a
  // respawn between turns (the harness may relaunch the CLI legitimately)
  if (process.env.FAKE_CLAUDE_TURN_STATE) {
    let n = 0;
    try { n = Number(readFileSync(process.env.FAKE_CLAUDE_TURN_STATE, "utf8")) || 0; } catch {}
    turnsPlayed = n;
    writeFileSync(process.env.FAKE_CLAUDE_TURN_STATE, String(n + 1));
  }
  turnsPlayed += 1;
  if (process.env.FAKE_CLAUDE_COMPACT === "1" && turnsPlayed >= 2) {
    runHooks("PreCompact", { trigger: "auto" });
    const context = runHooks("SessionStart", { source: "compact" });
    if (context.trim()) replyParts = [`${context.trim()}\n\n${replyParts[0] ?? ""}`, ...replyParts.slice(1)];
  }
  const usage = { input_tokens: 10, cache_read_input_tokens: 2, output_tokens: 5 };
  if (scriptedToolCalls) {
    // scripted calls come first, each settled before the reply text
    for (const call of scriptedToolCalls) {
      const id = call.id ?? `tu-${process.pid}-${++toolUseCount}`;
      out({ type: "assistant", message: { content: [{ type: "tool_use", id, name: call.name, input: call.input }], usage } });
      const hooked = process.env.FAKE_CLAUDE_ASK === "1" ? preToolUse(call.name, call.input) : call.input;
      const answer = askPermission(call.name, hooked);
      const allowed = !answer || answer.behavior === "allow";
      const ran = allowed ? (answer?.updatedInput ?? hooked) : null;
      const output = ran ? runTool(call.name, ran, call.output) : answer?.message ?? "denied";
      if (process.env.FAKE_CLAUDE_TOOL_LOG) {
        appendFileSync(process.env.FAKE_CLAUDE_TOOL_LOG, `${JSON.stringify({ name: call.name, requested: call.input, asked: answer ? hooked : null, answer, ran, output })}\n`);
      }
      out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: !call.ok || !allowed, content: output }] } });
      runHooks("PostToolUse", { tool_name: call.name, tool_input: ran ?? call.input, tool_response: output, tool_use_id: id });
    }
    for (const text of replyParts) out({ type: "assistant", message: { content: [{ type: "text", text }], usage } });
  } else {
    replyParts.forEach((text, index) => {
      const content: Array<
        { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
      > = [{ type: "text", text }];
      if (index === replyParts.length - 1) content.push({ type: "tool_use", id: defaultToolId, name: "Bash", input: { command: "echo hi" } });
      out({ type: "assistant", message: { content, usage } });
    });
    out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: defaultToolId, is_error: false, content: [{ type: "text", text: "hi" }] }] } });
    runHooks("PostToolUse", { tool_name: "Bash", tool_input: { command: "echo hi" }, tool_response: "hi", tool_use_id: defaultToolId });
  }

  const finish = () => {
    runHooks("Stop", { stop_hook_active: false });
    out({ type: "result", is_error: false, stop_reason: "end_turn", total_cost_usd: 0.01, usage: { input_tokens: 10, cache_read_input_tokens: 2, output_tokens: 5 } });
    turnRunning = false;
    const next = queuedSteers.shift();
    if (next !== undefined) {
      playQueuedSteer(next);
      return;
    }
    finishIfDone();
  };
  if (mode === "background-result") {
    // Claude can emit a synthetic result when a background task finishes.
    // It does not complete the user turn currently waiting on permission.
    out({ type: "result", origin: { kind: "task-notification" }, is_error: false, total_cost_usd: 99 });
    out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "parent still working" } } });
    const poll = setInterval(() => {
      if (!process.env.FAKE_CLAUDE_FINISH_GATE || !existsSync(process.env.FAKE_CLAUDE_FINISH_GATE)) return;
      clearInterval(poll);
      finish();
    }, 10);
    return;
  }
  if (mode === "slow") {
    // a gap a test can steer into; the closing reply carries anything that
    // was folded in, the way the real CLI includes a mid-turn message in
    // the same turn's next model call
    const finishSlowTurn = () => {
      const tail = steered.length ? ` + steered: ${steered.join(" | ")}` : "";
      // Like a model, answer what was said: out-of-band <system-reminder>
      // notes the harness put in front of the message are not echoed.
      const said = promptText(prompt).replace(/^(?:<system-reminder>[\s\S]*?<\/system-reminder>\s*)+/, "");
      out({ type: "assistant", message: { content: [{ type: "text", text: `reply to: ${said}${tail}` }] } });
      finish();
    };
    const finishGate = process.env.FAKE_CLAUDE_SLOW_FINISH_GATE;
    if (finishGate) {
      const poll = setInterval(() => {
        if (!existsSync(finishGate)) return;
        clearInterval(poll);
        // The steer is already in our stdin pipe when the gate appears — the
        // server flushes it before answering the request that lets the test
        // drop the gate. But this is a timer, and timers run BEFORE the poll
        // phase that reads the pipe, so finishing here can close the turn
        // with the steer unread; it would then open a second turn. Hand off
        // to the check phase, which runs after the read.
        setImmediate(finishSlowTurn);
      }, 10);
    } else {
      setTimeout(finishSlowTurn, 800);
    }
  } else {
    finish();
  }
};

// The unfolded message's own turn, played after the previous `result`.
const playQueuedSteer = (prompt: JsonValue) => {
  turnRunning = true;
  out({ type: "system", subtype: "init", session_id: sessionId, model, permissionMode });
  const said = promptText(prompt);
  const done = (text: string) => {
    out({ type: "assistant", message: { content: [{ type: "text", text }] } });
    out({ type: "result", is_error: false, stop_reason: "end_turn", total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 5 } });
    turnRunning = false;
    const next = queuedSteers.shift();
    if (next !== undefined) playQueuedSteer(next);
    else finishIfDone();
  };
  let tool: { name?: unknown; arguments?: unknown } | null = null;
  try { tool = JSON.parse(process.env.FAKE_CLAUDE_STEER_TOOL ?? "null"); } catch {}
  if (!tool || typeof tool.name !== "string") return done(`reply to steer: ${said}`);
  const id = `tu-${process.pid}-${++toolUseCount}`;
  const input = tool.arguments && typeof tool.arguments === "object" ? tool.arguments as Record<string, unknown> : {};
  out({ type: "assistant", message: { content: [{ type: "tool_use", id, name: `mcp__agents__${tool.name}`, input }] } });
  void callMountedTool("agents", tool.name, input).then(({ text, isError }) => {
    out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content: [{ type: "text", text }] }] } });
    done(`reply to steer: ${said} (${tool!.name}: ${isError ? "failed" : "ok"}: ${text})`);
  });
};

let buf = "";
process.stdin.on("data", (c) => {
  buf += c;
  let nl;
  while ((nl = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    let prompt: JsonValue = null;
    try {
      prompt = JSON.parse(line);
    } catch {
      continue;
    }
    if (turnRunning) {
      if (steerAfterResult) queuedSteers.push(prompt);
      else steered.push(promptText(prompt));
      if (process.env.FAKE_CLAUDE_STEER_RECEIVED) writeFileSync(process.env.FAKE_CLAUDE_STEER_RECEIVED, "received");
    } else {
      playTurn(prompt);
      armSteerGate();
    }
  }
});
process.stdin.on("end", () => {
  stdinEnded = true;
  finishIfDone();
});
