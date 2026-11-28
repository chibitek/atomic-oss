// One permission ask the way Claude Code makes it through
// --permission-prompt-tool: start the `ogb` MCP server named in the
// --mcp-config file, call its `approve` tool with the tool name and input,
// print the answer text (JSON: behavior, updatedInput or message) and exit.
// Used by fake-claude-cli.ts (FAKE_CLAUDE_ASK=1), which blocks on it the way
// the real CLI waits for an approval.
//
//   node fake-permission-ask.ts <mcp-config.json> '{"tool_name":"Bash","input":{...}}'
//
// Keep this file dependency-free.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

const [configPath, askJson] = process.argv.slice(2);
const config = JSON.parse(readFileSync(configPath!, "utf8")) as { mcpServers: Record<string, { command: string; args?: string[]; env?: Record<string, string> }> };
const server = config.mcpServers.ogb;
if (!server) {
  process.stdout.write(`${JSON.stringify({ behavior: "deny", message: "no permission server" })}\n`);
  process.exit(0);
}
const child = spawn(server.command, server.args ?? [], { env: { ...process.env, ...server.env }, stdio: ["pipe", "pipe", "inherit"] });
let buffer = "";
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk: string) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf("\n")) !== -1) {
    const message = JSON.parse(buffer.slice(0, newline)) as { id?: number; result?: { content?: Array<{ text?: string }> } };
    buffer = buffer.slice(newline + 1);
    if (message.id === 1) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "approve", arguments: JSON.parse(askJson!) } })}\n`);
    } else if (message.id === 2) {
      process.stdout.write(`${message.result?.content?.[0]?.text ?? "{}"}\n`);
      child.kill();
      process.exit(0);
    }
  }
});
child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fake-claude", version: "1" } } })}\n`);
