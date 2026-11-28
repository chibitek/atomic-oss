// Atomic Engineering, 2026-10-31. Run: pnpm exec vitest run server/drivers/claude-plan.test.ts
import { spawnSync } from "node:child_process";
import { connect } from "node:net";
import { mkdtempSync, readFileSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { ClaudeDriver, createPermissionBroker } from "./claude.ts";
import { SPAWNED_PROXIES } from "../proxy-paths.ts";
import { recordEvents } from "../testing/events.ts";

it.each([['Write', 2], ['Edit', 2], ['Bash', 2], ['mcp__server__write', 2], ['Read', 0], ['Glob', 0], ['Grep', 0]])("Claude Plan pre-tool guard handles %s", (tool, status) => {
  const result = spawnSync(process.execPath, [SPAWNED_PROXIES.planHook], { encoding: "utf8",
    input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: { command: "touch should-not-exist" } }) });
  expect(result.status).toBe(status);
  if (status === 2) expect(result.stderr).toContain("Plan mode blocked");
  else expect(result.stdout).toBe("");
});

it("Claude permission callback refuses a write even with a remembered allow, but permits a read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "atomic-plan-"));
  const broker = await createPermissionBroker({ socketPaths: [join(dir, "broker.sock")], plan: true,
    sessionAllows: { has: () => true, add: () => {} }, onAsk: () => { throw new Error("Plan must not offer individual action approval"); }, onResolve: () => {} });
  const socket = connect(join(dir, "broker.sock"));
  try {
    await new Promise<void>((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
    for (const [tool, behavior] of [["Edit", "deny"], ["Bash", "deny"], ["Read", "allow"]]) {
      const reply = new Promise<string>(resolve => socket.once("data", data => resolve(data.toString())));
      socket.write(JSON.stringify({ t: "ask", id: tool, kind: "permission", tool, input: {} }) + "\n");
      expect(JSON.parse(await reply).behavior).toBe(behavior);
    }
  } finally { socket.destroy(); broker.close(); rmSync(dir, { recursive: true, force: true }); }
});

it("Claude Plan reads retain the normal permission prompt and can be refused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "atomic-plan-read-"));
  let asked!: () => void;
  const prompt = new Promise<void>(resolve => { asked = resolve; });
  const broker = await createPermissionBroker({ socketPaths: [join(dir, "broker.sock")], plan: true,
    onAsk: () => asked(), onResolve: () => {} });
  const socket = connect(join(dir, "broker.sock"));
  try {
    await new Promise<void>((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
    const reply = new Promise<string>(resolve => socket.once("data", data => resolve(data.toString())));
    socket.write(JSON.stringify({ t: "ask", id: "outside-read", kind: "permission", tool: "Read", input: { file_path: "/outside/workspace" } }) + "\n");
    await prompt;
    broker.answer("outside-read", "deny");
    expect(JSON.parse(await reply).behavior).toBe("deny");
  } finally { socket.destroy(); broker.close(); rmSync(dir, { recursive: true, force: true }); }
});

it("Claude driver installs the guard for Plan and drops it on an approved Ask turn", async () => {
  const dir = mkdtempSync(join(tmpdir(), "atomic-plan-driver-")), dump = join(dir, "dump.json");
  const cli = fileURLToPath(new URL("../testing/fake-claude-cli.ts", import.meta.url)); chmodSync(cli, 0o755);
  const instance = await ClaudeDriver.create({ instanceId: "plan-check", displayName: "Sample Claude", enabled: true,
    environment: { FAKE_CLAUDE_DUMP: dump }, config: { cli, permissionMode: "acceptEdits" } });
  const events = recordEvents(instance.adapter);
  try {
    await instance.adapter.sendTurn({ threadId: "plan-guard-check", text: "Inspect", approvalMode: "plan", cwd: dir });
    await events.until(event => event.type === "turn.completed");
    const plan = JSON.parse(readFileSync(dump, "utf8"));
    expect(plan.argv).toContain("Read,Glob,Grep");
    expect(plan.settings.hooks.PreToolUse[0].hooks[0].command).toContain("plan-hook");
    expect(Object.keys(plan.mcpConfig.mcpServers)).toEqual(["ogb"]);
    events.events.splice(0);
    await instance.adapter.sendTurn({ threadId: "plan-guard-check", text: "Proceed with the approved plan", approvalMode: "ask", cwd: dir });
    await events.until(event => event.type === "turn.completed");
    const ask = JSON.parse(readFileSync(dump, "utf8"));
    expect(ask.pid).not.toBe(plan.pid);
    expect(ask.argv).not.toContain("Read,Glob,Grep");
    expect(ask.settings?.hooks?.PreToolUse).toBeUndefined();
  } finally { events.stop(); await instance.dispose(); rmSync(dir, { recursive: true, force: true }); }
}, 20000);
