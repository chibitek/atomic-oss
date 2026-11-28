import { chmodSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import type { ProviderInstance } from "../contracts.ts";
import { recordEvents, type EventRecorder } from "../testing/events.ts";
import { ClaudeDriver } from "./claude.ts";

let instance: ProviderInstance | undefined;
let recorder: EventRecorder | undefined;
afterEach(async () => {
  recorder?.stop();
  await instance?.dispose();
});

it.each(["login-expired-result", "invalid-auth-result", "network-error-result"])("classifies result-only %s without treating network errors as auth", async (mode) => {
  const cli = fileURLToPath(new URL("../testing/fake-claude-cli.ts", import.meta.url));
  chmodSync(cli, 0o755);
  instance = await ClaudeDriver.create({ instanceId: "sample-claude", displayName: "Sample Claude", enabled: true,
    environment: { FAKE_CLAUDE_MODE: mode }, config: { cli, permissionMode: "acceptEdits" } });
  recorder = recordEvents(instance.adapter);
  await instance.adapter.sendTurn({ threadId: `result-${mode}`, text: "Summarize the project." });
  await recorder.until(event => event.type === "turn.completed");
  const auth = recorder.events.filter(event => event.type === "runtime.error" && event.failure === "auth_failed");
  expect(auth).toHaveLength(mode === "network-error-result" ? 0 : 1);
  expect(recorder.events.find(event => event.type === "turn.completed")).toMatchObject({ ok: false,
    ...(mode === "network-error-result" ? {} : { stopReason: "auth_required" }) });
  expect(recorder.events.some(event => event.type === "content.delta" || event.type === "item.completed")).toBe(false);
});
