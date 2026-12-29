// An ACP engine that will not run the model a thread is pinned to over
// session/set_config_option (Antigravity on a Google sign-in that cannot use
// gemini-3.8-flash-high: "Model '<id>' is not available for the current
// authentication method."): the turn runs on the nearest model the engine
// offers, says so once, and fails clearly only when none lands. Run against
// the scripted fake ACP CLI (FAKE_ACP_REJECT_MODEL / FAKE_ACP_REJECT_MESSAGE).
import { chmodSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ensureDirs } from "../../config.ts";
import type { ProviderInstance } from "../../contracts.ts";
import { recordEvents, type EventRecorder } from "../../testing/events.ts";
import { antigravityModelRejectionMessage } from "../antigravity.ts";
import { catalogFromAntigravityConfigOptions } from "../antigravity-acp.ts";
import { createAcpDriver, type AcpSupport } from "./core.ts";
import { lowerEffortSiblings, modelFallbackCandidates, offeredModelIds } from "./model-fallback.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "testing", "fake-acp-cli.ts");
const CATALOG = { default: "g-high", options: [{ id: "g-high", label: "High" }, { id: "g-medium", label: "Medium" }, { id: "g-low", label: "Low" }] };

const SUPPORT: AcpSupport = {
  driverKind: "pinFallbackTest",
  displayName: "Pin Fallback Test",
  models: CATALOG,
  defaultCli: "fake-pin-fallback",
  nativeSource: "test.acp",
  loginNote: "never reached",
  selectModel: { configId: "model" },
  spawnArgs: () => [],
  pickAuthMethod: () => null,
  authFailure: "continue",
  isAuthenticated: () => true,
  describeModelRejection: (requested, engineMessage) => `Test sign-in cannot use ${requested}. (${engineMessage})`,
};
const PinFallbackDriver = createAcpDriver(SUPPORT);
const NarrowingDriver = createAcpDriver({
  ...SUPPORT,
  driverKind: "narrowingTest",
  modelsFromSession: (configOptions) => catalogFromAntigravityConfigOptions(configOptions, "g-high"),
});

describe("modelFallbackCandidates, lowerEffortSiblings and offeredModelIds", () => {
  it("puts the same model one effort down first, then the engine's own model, at most three more", () => {
    const catalog = { default: "g-high", options: [...CATALOG.options, { id: "other", label: "O" }] };
    expect(modelFallbackCandidates("g-high", catalog, [], "other")).toEqual(["g-medium", "g-low", "other"]);
    expect(modelFallbackCandidates("g-medium", catalog, [], "other")).toEqual(["g-low", "other", "g-high"]);
    expect(modelFallbackCandidates("g-low", catalog, [], "other")).toEqual(["other", "g-high", "g-medium"]);
    // an effort the engine never named is not invented
    expect(modelFallbackCandidates("g-high", { default: "other", options: [{ id: "g-high", label: "H" }, { id: "other", label: "O" }] }, [], "other")).toEqual(["other"]);
  });

  it("lists the lower efforts of an effort-suffixed id, nearest first", () => {
    expect(lowerEffortSiblings("gemini-3.8-flash-high")).toEqual(["gemini-3.8-flash-medium", "gemini-3.8-flash-low"]);
    expect(lowerEffortSiblings("gemini-3.8-flash-medium")).toEqual(["gemini-3.8-flash-low"]);
    expect(lowerEffortSiblings("gemini-3.8-flash-low")).toEqual([]);
    expect(lowerEffortSiblings("m-xhigh")).toEqual(["m-high", "m-medium", "m-low"]);
    expect(lowerEffortSiblings("grok-4.7")).toEqual([]);
    expect(lowerEffortSiblings("highlander")).toEqual([]);
  });

  it("flattens the model option's choices, grouped or not, and ignores other options", () => {
    const result = { configOptions: [
      { id: "mode", type: "select", options: [{ value: "default" }] },
      { id: "model", type: "select", currentValue: "a", options: [{ value: "a" }, { group: "g", options: [{ value: "b" }, { value: "a" }] }] },
    ] };
    expect(offeredModelIds(result, "model")).toEqual(["a", "b"]);
    expect(offeredModelIds(null, "model")).toEqual([]);
  });
});

describe("a pinned model the sign-in cannot use (session/set_config_option)", () => {
  let instance: ProviderInstance;
  let recorder: EventRecorder;
  let scratch: string;

  const create = async (driver = PinFallbackDriver) => {
    instance = await driver.create({ instanceId: "pin-fallback-test", displayName: "Pin Fallback Test", environment: {}, enabled: true, config: { cli: FAKE_CLI, fullAuto: false } });
    recorder = recordEvents(instance.adapter);
  };
  const run = async (threadId: string, model: string) => {
    const { turnId } = await instance.adapter.sendTurn({ threadId, text: "hi", model });
    const done = await recorder.until((e) => e.type === "turn.completed" && e.turnId === turnId);
    return { turnId, done };
  };
  const pinned = (dump: string): string[] => JSON.parse(readFileSync(`${dump}.config.json`, "utf8"))
    .filter((call: { method: string }) => call.method === "session/set_config_option")
    .map((call: { params: { value: string } }) => call.params.value);
  const dumpTo = (name: string) => (process.env.FAKE_ACP_DUMP = join(scratch, name));
  const fallbacks = () => recorder.events.filter((e) => e.type === "session.model-fallback");

  beforeEach(() => {
    ensureDirs();
    chmodSync(FAKE_CLI, 0o755);
    scratch = mkdtempSync(join(tmpdir(), "omb-pin-fallback-"));
  });
  afterEach(async () => {
    for (const name of ["FAKE_ACP_MODELS", "FAKE_ACP_REJECT_MODEL", "FAKE_ACP_REJECT_MESSAGE", "FAKE_ACP_MODEL_STICKS", "FAKE_ACP_DUMP"]) delete process.env[name];
    await instance?.dispose?.();
  });

  it("falls to the same model one effort down and says so once", async () => {
    process.env.FAKE_ACP_MODELS = "g-default,g-high,g-medium,g-low";
    process.env.FAKE_ACP_REJECT_MODEL = "g-high";
    const dump = dumpTo("medium.json");
    await create();
    const { turnId, done } = await run("t-medium", "g-high");
    expect(done).toMatchObject({ ok: true });
    expect(pinned(dump)).toEqual(["g-high", "g-medium"]);
    expect(fallbacks()).toEqual([
      expect.objectContaining({ turnId, requested: "g-high", model: "g-medium", reason: expect.stringContaining("not available for the current authentication method") }),
    ]);
    expect(recorder.events.find((e) => e.type === "session.started" && e.turnId === turnId)).toMatchObject({ model: "g-medium" });
    expect(recorder.events.some((e) => e.type === "runtime.error")).toBe(false);
  });

  it("tries -low when -medium is refused too", async () => {
    process.env.FAKE_ACP_MODELS = "g-default,g-high,g-medium,g-low";
    process.env.FAKE_ACP_REJECT_MODEL = "g-high,g-medium";
    const dump = dumpTo("low.json");
    await create();
    expect((await run("t-low", "g-high")).done).toMatchObject({ ok: true });
    expect(pinned(dump)).toEqual(["g-high", "g-medium", "g-low"]);
    expect(fallbacks()).toEqual([expect.objectContaining({ requested: "g-high", model: "g-low" })]);
  });

  it("runs on the engine's own model when no lower effort is offered, with no further request", async () => {
    process.env.FAKE_ACP_MODELS = "g-default,g-high";
    process.env.FAKE_ACP_REJECT_MODEL = "g-high";
    const dump = dumpTo("default.json");
    await create();
    const { turnId, done } = await run("t-default", "g-high");
    expect(done).toMatchObject({ ok: true });
    // the engine's default is what the session already runs: nothing to set
    expect(pinned(dump)).toEqual(["g-high"]);
    expect(fallbacks()).toEqual([expect.objectContaining({ requested: "g-high", model: "g-default" })]);
    expect(recorder.events.find((e) => e.type === "session.started" && e.turnId === turnId)).toMatchObject({ model: "g-default" });
  });

  it("fails with a next step and the engine's words when every model is refused", async () => {
    // no model list on the session: no engine default to rest on, so the
    // catalog's ids are all that can be tried
    process.env.FAKE_ACP_REJECT_MODEL = "*";
    const dump = dumpTo("none.json");
    await create();
    const { done } = await run("t-none", "g-high");
    expect(done).toMatchObject({ ok: false });
    expect(fallbacks()).toEqual([]);
    const error = recorder.events.find((e) => e.type === "runtime.error") as { message: string } | undefined;
    expect(error?.message).toContain("Test sign-in cannot use g-high.");
    expect(error?.message).toContain("Model 'g-high' is not available for the current authentication method.");
    // bounded: the refused id once, then each remaining catalog id once
    expect(pinned(dump)).toEqual(["g-high", "g-medium", "g-low"]);
    expect(recorder.events.some((e) => e.type === "content.delta")).toBe(false);
  });

  it("does not treat a model acknowledged but not applied as a refusal", async () => {
    process.env.FAKE_ACP_MODELS = "g-default,g-high";
    process.env.FAKE_ACP_MODEL_STICKS = "1";
    await create();
    expect((await run("t-sticks", "g-high")).done).toMatchObject({ ok: false });
    expect(fallbacks()).toEqual([]);
    expect((recorder.events.find((e) => e.type === "runtime.error") as { message: string }).message).toMatch(/did not switch to g-high/);
  });

  it("an error that is not about the model still fails the turn", async () => {
    process.env.FAKE_ACP_MODELS = "g-default,g-high";
    process.env.FAKE_ACP_REJECT_MODEL = "g-high";
    process.env.FAKE_ACP_REJECT_MESSAGE = "Rate limited: API error (status 429 Too Many Requests)";
    await create();
    expect((await run("t-429", "g-high")).done).toMatchObject({ ok: false });
    expect(fallbacks()).toEqual([]);
  });

  it("narrows the engine's catalog to the models the session offers, without moving the default to the turn's model", async () => {
    process.env.FAKE_ACP_MODELS = "g-default,g-medium,g-low";
    await create(NarrowingDriver);
    expect(instance.models.options.map((o) => o.id)).toContain("g-high");
    expect((await run("t-narrow", "g-medium")).done).toMatchObject({ ok: true });
    // a -high the account is not offered no longer sits in the catalog the ladder reads
    expect(instance.models.options.map((o) => o.id)).toEqual(["g-default", "g-medium", "g-low"]);
    expect(instance.models.default).toBe("g-default");
  });

  it("words the final failure so it reads as the model resting, not a dead login", () => {
    const text = antigravityModelRejectionMessage("g-high", "Model 'g-high' is not available for the current authentication method. (session/set_config_option)");
    expect(text).toContain("Sign in with Google once more");
    expect(text).toContain("choose another model tier");
  });
});

