import { expect, it } from "vitest";
import { namedApprovalParams } from "./codex-approval-presets.ts";
import { ownBotApprovalMode, legacyGodModeCovers, dispatchWorkMode } from "../bot-work-modes.ts";

it("Plan explicitly denies escalation and chooses the read-only sandbox for every turn", () => {
  expect(namedApprovalParams("plan")).toEqual({
    thread: { approvalPolicy: "never", approvalsReviewer: "user", sandbox: "read-only" },
    turn: { approvalPolicy: "never", approvalsReviewer: "user", sandboxPolicy: { type: "readOnly" } },
  });
  expect(ownBotApprovalMode({ approvalMode: "plan" }, "codex", false)).toBe("plan");
  expect(ownBotApprovalMode({ approvalMode: "plan" }, "piAgent", false)).toBe("plan");
  expect(() => dispatchWorkMode("plan", "piAgent")).toThrow("cannot enforce Plan");
  expect(dispatchWorkMode("plan", "codex")).toBe("plan");
  expect(legacyGodModeCovers({ threadId: "one", approvalMode: "plan" }, true, false)).toBe(false);
  expect(legacyGodModeCovers({ threadId: "one" }, true, true)).toBe(false);
  expect(legacyGodModeCovers({ threadId: "one" }, true, false)).toBe(true);
});

import { chmodSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CodexDriver } from "./codex.ts";
import { recordEvents } from "../testing/events.ts";

it("starts a real app-server fixture without MCP mounts and denies requested escalation in Plan", async () => {
  const home = mkdtempSync(join(tmpdir(), "atomic-codex-plan-"));
  const cli = fileURLToPath(new URL("../testing/fake-codex-app-server.ts", import.meta.url));
  chmodSync(cli, 0o755);
  mkdirSync(join(home, ".codex"));
  writeFileSync(join(home, ".codex", "config.toml"), '[mcp_servers.agents]\ncommand="node"\n[mcp_servers.saved]\ncommand="node"\n');
  const dump = join(home, "calls.json");
  const instance = await CodexDriver.create({ instanceId: "plan-fixture", displayName: "Sample engine", enabled: true,
    environment: { HOME: home, CODEX_HOME: join(home, ".codex"), FAKE_CODEX_MODE: "ask", FAKE_CODEX_DUMP: dump }, config: { cli, fullAuto: false } });
  const recorder = recordEvents(instance.adapter);
  try {
    await instance.adapter.sendTurn({ threadId: "plan-fixture", text: "inspect", approvalMode: "plan", cwd: home, mcpFromUserConfig: true,
      integrations: { custom: { sample: { command: "node", args: ["never-start.js"], env: {} } } } });
    await recorder.until(event => event.type === "turn.completed");
    const data = JSON.parse(readFileSync(dump, "utf8")) as { argv: string[]; decision: string; calls: Array<{ method: string; params: Record<string, unknown> }> };
    expect(data.argv).toContain("mcp_servers.saved.enabled=false");
    expect(data.argv).toContain("mcp_servers.agents.enabled=false");
    expect(data.argv.join(" ")).not.toContain("never-start.js");
    expect(data.calls.find(call => call.method === "turn/start")?.params.sandboxPolicy).toEqual({ type: "readOnly" });
    expect(recorder.events.some(event => event.type === "request.opened")).toBe(false);
  } finally { recorder.stop(); await instance.dispose(); rmSync(home, { recursive: true, force: true }); }
}, 20000);
