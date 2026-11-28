// ACP engines read back the session mode the agent actually applied
// (mode-readback.ts). Runs real turns against the fake ACP agent.
import { chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ensureDirs } from "../../config.ts";
import type { ProviderInstance } from "../../contracts.ts";
import { recordEvents, type EventRecorder } from "../../testing/events.ts";
import { DroidAgentDriver } from "./droid.ts";
import { KimiAgentDriver } from "./kimi.ts";
import { approvalReadbackFor, noteModeReport, noteModeUpdate, reportedMode } from "./mode-readback.ts";
import { vibeReportedMode } from "./vibe.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "testing", "fake-acp-cli.ts");

describe("ACP mode readback (fake agent)", () => {
  let instance: ProviderInstance | undefined;
  let recorder: EventRecorder | undefined;

  const start = async (driver: typeof DroidAgentDriver | typeof KimiAgentDriver, fullAuto: boolean) => {
    instance = await driver.create({ instanceId: "readback", displayName: "Readback", environment: {}, enabled: true, config: { cli: FAKE_CLI, fullAuto } });
    recorder = recordEvents(instance.adapter);
    await instance.adapter.sendTurn({ threadId: `t-readback-${Date.now()}`, text: "go" });
    return recorder.until((event) => event.type === "turn.completed");
  };

  beforeEach(() => {
    ensureDirs();
    chmodSync(FAKE_CLI, 0o755);
  });

  afterEach(async () => {
    delete process.env.FAKE_ACP_REPORTED_MODE;
    delete process.env.FAKE_ACP_ECHO_MODE;
    recorder?.stop();
    await instance?.dispose();
    instance = undefined;
  });

  it("stops a Droid turn when the agent reports a looser mode than it was set to", async () => {
    // ~/.factory/settings.json can pin a mode; the agent's own report is the truth
    process.env.FAKE_ACP_REPORTED_MODE = "auto-high";
    expect(await start(DroidAgentDriver, false)).toMatchObject({ ok: false });
    const error = recorder!.events.find((event) => event.type === "runtime.error");
    expect(error?.message).toMatch(/ran with looser permissions than requested \(asked for "normal", it reported "auto-high"\)/);
    expect(recorder!.events.some((event) => event.type === "content.delta")).toBe(false);
  });

  it("runs a Droid turn when the agent reports the mode it was set to", async () => {
    process.env.FAKE_ACP_ECHO_MODE = "1";
    expect(await start(DroidAgentDriver, false)).toMatchObject({ ok: true });
    expect(recorder!.events.some((event) => event.type === "runtime.error")).toBe(false);
  });

  it("does not stop a Full-access Kimi turn whose agent reports a stricter mode", async () => {
    process.env.FAKE_ACP_REPORTED_MODE = "default";
    expect(await start(KimiAgentDriver, true)).toMatchObject({ ok: true });
  });

  it("runs, unverified, when the agent never reports a mode", async () => {
    expect(await start(DroidAgentDriver, false)).toMatchObject({ ok: true });
  });
});

describe("ACP mode readback helpers", () => {
  it("keeps the mode from session/new and from current_mode_update", () => {
    const session = { sessionId: "s1" };
    noteModeReport(session, { modes: { currentModeId: "plan" } });
    expect(reportedMode(session)).toBe("plan");
    expect(noteModeUpdate(session, { sessionId: "s1", update: { sessionUpdate: "current_mode_update", currentModeId: "auto" } })).toBe(true);
    expect(reportedMode(session)).toBe("auto");
    // another session's update is consumed but not recorded
    expect(noteModeUpdate(session, { sessionId: "s2", update: { sessionUpdate: "current_mode_update", currentModeId: "plan" } })).toBe(true);
    expect(reportedMode(session)).toBe("auto");
    expect(noteModeUpdate(session, { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk" } })).toBe(false);
  });

  it("is unverified for an engine with no readback rules", () => {
    const readback = approvalReadbackFor({}, { cli: "x", fullAuto: false } as never, { threadId: "t", text: "go" } as never, "yolo");
    expect(readback.status).toBe("unverified");
  });

  it("finds Vibe's mode option in a set_config_option reply", () => {
    expect(vibeReportedMode({ configOptions: [{ id: "model", currentValue: "x" }, { id: "mode", currentValue: "ask" }] })).toBe("ask");
    expect(vibeReportedMode({})).toBeNull();
    expect(vibeReportedMode(null)).toBeNull();
  });
});
