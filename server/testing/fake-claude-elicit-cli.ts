#!/usr/bin/env node
import { fakeClaudeMcpControl } from "./fake-claude-mcp-control.ts";
// TEST ONLY. The claude CLI's stream-json surface when an MCP server asks
// the person to confirm something (elicitation/create), as Claude Code
// 2.1.270 forwards it: a control_request on stdout,
//
//   {"type":"control_request","request_id":"…","request":{"subtype":"elicitation",
//    "mcp_server_name":"addigy","message":"…","requested_schema":{…}}}
//
// then it waits for the control_response on stdin. Each turn plays that once,
// appends the response to FAKE_CLAUDE_ELICIT_DUMP and replies with its action.
// FAKE_CLAUDE_ELICIT_SCHEMA overrides the schema (JSON). Every other command
// (version and auth probes) is the ordinary fake (fake-claude-cli.ts).
import { appendFileSync } from "node:fs";

import { out } from "./fake-model-evidence.ts";

const argv = process.argv.slice(2);
const argAfter = (flag: string) => {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
};

if (!argv.includes("--input-format")) {
  await import("./fake-claude-cli.ts");
} else {
  const sessionId = argAfter("--resume") ?? argAfter("--session-id") ?? "fake-session";
  const model = argAfter("--model") ?? "claude-fake";
  const permissionMode = argAfter("--permission-mode") ?? "default";
  let waiting: string | null = null;
  let turns = 0;
  let ended = false;
  const finishIfDone = () => {
    if (ended && !waiting) process.exit(0);
  };
  const playTurn = () => {
    out({ type: "system", subtype: "init", session_id: sessionId, model, permissionMode });
    waiting = `elicit-${process.pid}-${++turns}`;
    out({
      type: "control_request",
      request_id: waiting,
      request: {
        subtype: "elicitation",
        mcp_server_name: "addigy",
        message: "Delete policy p1? This cannot be undone.",
        requested_schema: JSON.parse(process.env.FAKE_CLAUDE_ELICIT_SCHEMA ?? '{"type":"object","properties":{}}'),
      },
    });
  };
  const answered = (frame: { response?: { request_id?: unknown; response?: { action?: unknown } } }) => {
    if (!waiting || frame.response?.request_id !== waiting) return;
    waiting = null;
    if (process.env.FAKE_CLAUDE_ELICIT_DUMP) appendFileSync(process.env.FAKE_CLAUDE_ELICIT_DUMP, `${JSON.stringify(frame)}\n`);
    out({ type: "assistant", message: { content: [{ type: "text", text: `elicitation answered: ${String(frame.response?.response?.action)}` }] } });
    out({ type: "result", is_error: false, stop_reason: "end_turn", total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 5 } });
    finishIfDone();
  };
  let buffer = "";
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      let frame: { type?: unknown };
      try {
        frame = JSON.parse(line);
      } catch {
        continue;
      }
      if (fakeClaudeMcpControl(frame)) continue;
      if (frame.type === "control_response") answered(frame as never);
      else if (frame.type === "user" && !waiting) playTurn();
    }
  });
  process.stdin.on("end", () => {
    ended = true;
    finishIfDone();
  });
}
