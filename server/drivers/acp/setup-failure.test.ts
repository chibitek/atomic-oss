// A turn that fails before the agent accepts its prompt is reported with
// `setup: true`, not only a failed sign-in: Hermes refusing session/new was
// read as a turn that had run on that engine.
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ensureDirs } from "../../config.ts";
import type { ProviderInstance, RuntimeEvent, SendTurnInput } from "../../contracts.ts";
import { removeTempDir } from "../../testing/cleanup.ts";
import { recordEvents, type EventRecorder } from "../../testing/events.ts";
import { GrokAgentDriver } from "./grok.ts";
import { failureFields } from "./setup-failure.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "testing", "fake-acp-cli.ts");

describe("failureFields", () => {
  it("names a setup failure the harness cannot read, so the flag is carried", () => {
    expect(failureFields(true, undefined, "Internal error: invalid_params (session/new)")).toEqual({ setup: true, failure: "provider_error" });
  });

  it("keeps the driver's own reading, and leaves words the harness can read to it", () => {
    expect(failureFields(true, "auth_failed", "Grok CLI is not signed in")).toEqual({ setup: true, failure: "auth_failed" });
    expect(failureFields(true, undefined, "You've hit your usage limit. It resets at 3pm.")).toEqual({ setup: true });
  });

  it("adds nothing to a failure after the prompt was accepted", () => {
    expect(failureFields(false, undefined, "Internal error: Bad Request")).toEqual({});
    expect(failureFields(false, "stalled", "went fully silent")).toEqual({ failure: "stalled" });
  });
});

describe("ACP failures before the prompt is accepted (fake CLI)", () => {
  let scratch: string;
  let instance: ProviderInstance;
  let recorder: EventRecorder;

  const run = async (environment: Record<string, string>, turn: Partial<SendTurnInput> = {}) => {
    instance = await GrokAgentDriver.create({
      instanceId: "setup-failure-test", displayName: "Setup failure", enabled: true,
      environment, config: { cli: FAKE_CLI, fullAuto: false },
    });
    recorder = recordEvents(instance.adapter);
    await instance.adapter.sendTurn({ threadId: "t-setup-failure", text: "hi", ...turn });
    const done = await recorder.until((e) => e.type === "turn.completed");
    const error = recorder.events.find((e): e is Extract<RuntimeEvent, { type: "runtime.error" }> => e.type === "runtime.error");
    return { done, error };
  };
  const failureFile = (error: unknown) => {
    const path = join(scratch, "failure.json");
    writeFileSync(path, JSON.stringify(error));
    return path;
  };

  beforeEach(() => {
    ensureDirs();
    chmodSync(FAKE_CLI, 0o755);
    scratch = mkdtempSync(join(tmpdir(), "omb-acp-setup-failure-"));
  });

  afterEach(async () => {
    recorder?.stop();
    await instance?.dispose();
    await removeTempDir(scratch);
  });

  it("marks a refused session/new as setup (Hermes' invalid_params)", async () => {
    const { done, error } = await run({
      FAKE_ACP_RPC_FAILURE_METHOD: "session/new",
      FAKE_ACP_RPC_FAILURE_FILE: failureFile({ code: -32603, message: "Internal error", data: { details: "invalid_params" } }),
    });
    expect(done).toMatchObject({ ok: false, stopReason: "rpc_error" });
    expect(error).toMatchObject({ message: "Internal error: invalid_params (session/new)", setup: true, failure: "provider_error" });
  });

  it("marks a refused session/load as setup", async () => {
    const { done, error } = await run(
      { FAKE_ACP_LOAD_ERROR: JSON.stringify({ code: -32602, message: "Invalid params" }) },
      { resumeCursor: "saved-session" },
    );
    expect(done).toMatchObject({ ok: false, stopReason: "rpc_error" });
    expect(error).toMatchObject({ message: expect.stringContaining("session/load"), setup: true, failure: "provider_error" });
  });

  it("marks a child that exits before the prompt as setup", async () => {
    const { done, error } = await run({ FAKE_ACP_MODE: "exit-early" });
    expect(done).toMatchObject({ ok: false, stopReason: "exit_before_result" });
    expect(error).toMatchObject({ message: expect.stringContaining("exited 3 before the prompt result"), setup: true, failure: "provider_error" });
  });

  it("does not mark a failure of the prompt itself", async () => {
    const { done, error } = await run({
      FAKE_ACP_RPC_FAILURE_FILE: failureFile({ code: -32603, message: "Internal error", data: { details: "upstream refused" } }),
    });
    expect(done).toMatchObject({ ok: false, stopReason: "rpc_error" });
    expect(error?.message).toContain("session/prompt");
    expect(error?.setup).toBeUndefined();
    expect(error?.failure).toBeUndefined();
  });

  it("does not mark a turn the person stopped before its session existed", async () => {
    instance = await GrokAgentDriver.create({
      instanceId: "setup-stop-test", displayName: "Setup stop", enabled: true,
      environment: { FAKE_ACP_MODE: "hang-initialize" }, config: { cli: FAKE_CLI, fullAuto: false },
    });
    recorder = recordEvents(instance.adapter);
    await instance.adapter.sendTurn({ threadId: "t-setup-stop", text: "hi" });
    await instance.adapter.interruptTurn("t-setup-stop");
    await recorder.until((e) => e.type === "turn.completed");
    const error = recorder.events.find((e): e is Extract<RuntimeEvent, { type: "runtime.error" }> => e.type === "runtime.error");
    expect(error?.setup).toBeUndefined();
  });
});
