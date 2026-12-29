#!/usr/bin/env node
// Atomic Engineering, 2026-12-16. A minimal ACP agent for one question: what
// does the client answer when the agent asks it to read a file
// (fs/read_text_file, which engines show as client_view_file)?
//
// FAKE_ACP_FS_READ    absolute path the agent asks the client to read
// FAKE_ACP_FS_RESULT  file that receives the client's answer as JSON
//
// Speaks JSON-RPC 2.0 over stdin/stdout: initialize, session/new, then on
// session/prompt it sends the read request, records the answer, and ends the
// turn. Run: node server/testing/fake-acp-fs-cli.ts
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

type Frame = { id?: number | string; method?: string; params?: { sessionId?: string }; result?: { content?: string }; error?: { message?: string } };

const READ_ID = 9200;
let promptId: number | string | undefined;
const out = (frame: unknown) => process.stdout.write(JSON.stringify(frame) + "\n");

createInterface({ input: process.stdin }).on("line", (line) => {
  let msg: Frame;
  try {
    msg = JSON.parse(line) as Frame;
  } catch {
    return;
  }
  if (msg.id === READ_ID && promptId !== undefined) {
    const answer = msg.error ? { error: msg.error.message } : { content: msg.result?.content };
    if (process.env.FAKE_ACP_FS_RESULT) writeFileSync(process.env.FAKE_ACP_FS_RESULT, JSON.stringify(answer));
    out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-fs-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "read answered" } } } });
    out({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
    promptId = undefined;
    return;
  }
  switch (msg.method) {
    case "initialize":
      out({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, authMethods: [] } });
      break;
    case "session/new":
      out({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "fake-fs-session" } });
      break;
    case "session/prompt":
      promptId = msg.id;
      out({ jsonrpc: "2.0", id: READ_ID, method: "fs/read_text_file", params: { sessionId: msg.params?.sessionId, path: process.env.FAKE_ACP_FS_READ } });
      break;
    default:
      if (msg.id !== undefined) out({ jsonrpc: "2.0", id: msg.id, result: {} });
  }
});
process.stdin.on("end", () => setTimeout(() => process.exit(0), 100).unref());
