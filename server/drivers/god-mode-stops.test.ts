import { chmodSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { removeTempDir } from "../testing/cleanup.ts";
import { recordEvents } from "../testing/events.ts";
import { CodexDriver } from "./codex.ts";
import { acpStop, claudeStop, codexStop, museStop } from "./god-mode-stops.ts";

describe("GOD MODE's stops, per engine", () => {
  // The agent asks for each action under Full, and Atomic answers. What the
  // driver found goes with the request: the harness holds a stop for the
  // person (auto-approve.test.ts) and approves the rest at once.
  const app = "/Users/user/repos/app";
  it.each([
    ["a payment", { kind: "execute", rawInput: { command: "stripe charges create --amount 1" } }, "money"],
    ["a delete outside the project", { kind: "delete", locations: [{ path: "/Users/user/Documents/a.txt" }] }, "delete-user-data"],
    ["a delete that names no file", { kind: "delete", title: "Delete" }, "delete-user-data"],
    ["a connected app's delete", { kind: "other", title: "mochii__delete_task", rawInput: { id: "1" } }, "delete-user-data"],
    ["a delete inside the project", { kind: "execute", rawInput: { command: `rm -rf ${app}/dist` } }, null],
    ["a production deploy", { kind: "execute", rawInput: { command: "vercel --prod" } }, null],
    ["an edit that mentions a delete", { kind: "edit", title: "DROP TABLE users", rawInput: { path: "a.sql" } }, null],
  ])("says what GOD MODE stops for: %s", (_name, toolCall, stop) => {
    expect(acpStop(toolCall, app)).toBe(stop);
  });

  it("reads Codex, Muse Code and Claude requests in their own shapes", () => {
    expect(codexStop("shell", `/bin/zsh -lc 'rm -rf ${app}/dist'`, app)).toBeNull();
    expect(codexStop("shell", "/bin/zsh -lc 'rm -rf ~/Documents'", app)).toBe("delete-user-data");
    expect(codexStop("edit", "DROP TABLE users", app)).toBeNull();
    expect(museStop(undefined, { command: "stripe charges create" }, app)).toBe("money");
    expect(museStop("mcp__mochii__delete_task", {}, app)).toBe("delete-user-data");
    expect(museStop(undefined, { command: "vercel --prod" }, app)).toBeNull();
    expect(claudeStop({ kind: "permission", tool: "Bash", input: { command: "rm -rf ~/x" } }, app)).toEqual({ stop: "delete-user-data" });
    expect(claudeStop({ kind: "question", tool: "ask_user", input: {} }, app)).toEqual({});
  });

  it("holds a payment for the person in a Codex Full access turn", async () => {
    const cli = fileURLToPath(new URL("../testing/fake-codex-app-server.ts", import.meta.url));
    chmodSync(cli, 0o755);
    const scratch = mkdtempSync(join(tmpdir(), "omb-codex-stop-"));
    const dump = join(scratch, "calls.json");
    const instance = await CodexDriver.create({
      instanceId: "codex-stop", displayName: "Codex", enabled: true, config: CodexDriver.decodeConfig({ cli }),
      environment: { HOME: scratch, CODEX_HOME: scratch, FAKE_CODEX_MODE: "approval", FAKE_CODEX_DUMP: dump,
        FAKE_CODEX_APPROVAL_COMMAND: "/bin/zsh -lc 'stripe charges create --amount 1'" },
    });
    const recorder = recordEvents(instance.adapter);
    try {
      await instance.adapter.sendTurn({ threadId: "t-full-stop", text: "charge it", approvalMode: "full" });
      const opened = await recorder.until((event) => event.type === "request.opened");
      expect(opened).toMatchObject({ requestType: "permission", stop: "money" });
      await instance.adapter.respondToRequest("t-full-stop", opened.requestId!, { behavior: "deny" });
      await recorder.until((event) => event.type === "turn.completed");
      expect(JSON.parse(readFileSync(dump, "utf8")).decision).toEqual({ decision: "denied" });
    } finally {
      recorder.stop();
      await instance.dispose();
      await removeTempDir(scratch);
    }
  });
});
