// Contract tests for the bring-your-own ACP driver. The scripted fake ACP
// CLI stands in for "any agent that speaks ACP over stdio" — exactly the
// promise the driver makes to users.
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ensureDirs } from "../../config.ts";
import type { ProviderInstance } from "../../contracts.ts";
import { recordEvents, type EventRecorder } from "../../testing/events.ts";
import { AtomicEngineDriver, CustomAcpDriver } from "./custom.ts";
import { removeTempDir } from "../../testing/cleanup.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "testing", "fake-acp-cli.ts");

describe("CustomAcpDriver config", () => {
  it("teaches instead of ENOENT when the command is missing or blank", async () => {
    expect(() => CustomAcpDriver.decodeConfig({})).toThrow(/Set CLI|config\.json/);
    expect(() => CustomAcpDriver.decodeConfig({ cli: "   " })).toThrow(/<your-agent> acp/);
    // registry uses defaultConfig() verbatim when the entry has no config —
    // create() must reject with the same teaching message, never spawn ""
    await expect(
      CustomAcpDriver.create({
        instanceId: "custom-blank",
        displayName: undefined,
        environment: {},
        enabled: true,
        config: CustomAcpDriver.defaultConfig(),
      }),
    ).rejects.toThrow(/<your-agent> acp/);
  });

  it("keeps a real command verbatim, wrapper strings included", () => {
    expect(CustomAcpDriver.decodeConfig({ cli: "fx acp", fullAuto: true })).toMatchObject({
      cli: "fx acp",
      fullAuto: true,
    });
  });

  it("advertises the custom rail, multi-instance, and the passthrough model", () => {
    expect(CustomAcpDriver.metadata).toMatchObject({
      access: "custom",
      supportsMultipleInstances: true,
    });
    expect(CustomAcpDriver.models).toEqual({
      default: "agent-default",
      options: [{ id: "agent-default", label: "Agent default" }],
    });
    // no install descriptor: there is nothing generic to install
    expect(CustomAcpDriver.install).toBeUndefined();
  });
});

describe("CustomAcpDriver turns (fake CLI)", () => {
  let instance: ProviderInstance;
  let recorder: EventRecorder;
  let scratch: string;

  const create = async (environment: Record<string, string> = {}) => {
    instance = await CustomAcpDriver.create({
      instanceId: "custom-test",
      displayName: "Custom Test",
      environment,
      enabled: true,
      config: { cli: FAKE_CLI, fullAuto: false },
    });
    recorder = recordEvents(instance.adapter);
  };

  beforeEach(() => {
    ensureDirs();
    chmodSync(FAKE_CLI, 0o755);
    scratch = mkdtempSync(join(tmpdir(), "omb-custom-acp-test-"));
  });

  afterEach(async () => {
    delete process.env.FAKE_ACP_MODE;
    delete process.env.FAKE_ACP_DUMP;
    delete process.env.XAI_API_KEY;
    recorder?.stop();
    await instance?.dispose();
    await removeTempDir(scratch);
  });

  it("runs a full turn through an arbitrary ACP CLI with canonical events", async () => {
    await create();
    const { turnId } = await instance.adapter.sendTurn({ threadId: "t-custom", text: "hi" });
    await recorder.until((e) => e.type === "turn.completed");

    const types = recorder.events.map((e) => e.type);
    expect(types).toEqual([
      "turn.started",
      "session.started",
      "content.delta",
      "item.completed", // assistant text
      "item.started", // tool tc-1
      "item.completed", // tool tc-1 done
      "thread.token-usage.updated",
      "turn.completed",
    ]);
    expect(recorder.events.every((e) => e.turnId === turnId && e.provider === "customAcp")).toBe(true);
    const text = recorder.events.find((e) => e.type === "item.completed" && (e as { itemType?: string }).itemType === "assistant_text")!;
    expect((text as { text?: string }).text).toBe("hello from fake acp");
    expect(recorder.events.at(-1)).toMatchObject({ type: "turn.completed", ok: true });
  });

  it("passes instance env to the child but strips foreign provider keys", async () => {
    process.env.XAI_API_KEY = "xai-should-not-leak";
    const dump = join(scratch, "dump.json");
    process.env.FAKE_ACP_DUMP = dump;
    await create({ MY_AGENT_TOKEN: "tok-123" });
    await instance.adapter.sendTurn({ threadId: "t-custom-env", text: "hi" });
    await recorder.until((e) => e.type === "turn.completed");

    const seen = JSON.parse(readFileSync(dump, "utf8")) as { env: Record<string, string | undefined> };
    expect(seen.env.MY_AGENT_TOKEN).toBe("tok-123");
    // deny-by-default credential hygiene: a custom CLI never inherits
    // another provider's billing key
    expect(seen.env.XAI_API_KEY).toBeUndefined();
  });

  it.each(["atomic-engine", "custom-test"])("scopes ambient MCP discovery suppression to Atomic Engine: %s", async (instanceId) => {
    const launcher = join(scratch, "acp.mjs");
    const receipt = join(scratch, "discovery.json");
    writeFileSync(launcher, `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({ skip: process.env.HERMES_ACP_SKIP_CONFIGURED_MCP }));
await import(${JSON.stringify(pathToFileURL(FAKE_CLI).href)});
`);
    instance = await CustomAcpDriver.create({
      instanceId, displayName: undefined, environment: { HOME: scratch, HERMES_HOME: scratch }, enabled: true,
      config: { cli: `${process.execPath} --experimental-strip-types ${launcher}`, fullAuto: false },
    });
    recorder = recordEvents(instance.adapter);
    await instance.adapter.sendTurn({ threadId: "t-discovery", text: "hi" });
    await recorder.until((e) => e.type === "turn.completed");
    expect(JSON.parse(readFileSync(receipt, "utf8")).skip).toBe(instanceId === "atomic-engine" ? "1" : undefined);
    expect(recorder.events.at(-1)).toMatchObject({ type: "turn.completed", ok: true });
  });

  it("selects a local model over ACP for a local turn, and sends no model for its default", async () => {
    const dump = join(scratch, "dump.json");
    process.env.FAKE_ACP_DUMP = dump;
    await create({ HOME: scratch });
    await instance.adapter.sendTurn({ threadId: "t-custom-default", text: "hi", model: "agent-default" });
    await recorder.until((e) => e.type === "turn.completed");
    expect(existsSync(`${dump}.config.json`)).toBe(false);

    await instance.adapter.sendTurn({ threadId: "t-custom-local", text: "hi", model: "ollama::qwen3:8b" });
    await recorder.until((e) => e.type === "turn.completed" && e.threadId === "t-custom-local");
    const applied = JSON.parse(readFileSync(`${dump}.config.json`, "utf8"));
    expect(applied).toEqual([{ method: "session/set_model", params: { sessionId: "fake-acp-session", modelId: "custom:ollama:qwen3:8b" } }]);
    expect(readFileSync(join(scratch, ".atomic", "config.yaml"), "utf8")).toContain("  ollama:\n    base_url: http://127.0.0.1:11434/v1");
    expect(recorder.events.at(-1)).toMatchObject({ type: "turn.completed", ok: true });
  });

  it("refuses Plan on an arbitrary ACP engine", async () => {
    await create();
    await expect(instance.adapter.sendTurn({ threadId: "unsupported", text: "plan", approvalMode: "plan" })).rejects.toThrow("Plan is not available");
  });

  it.each([false, true])("requires an enforced Atomic Plan acknowledgement: %s", async (supported) => {
    const dump = join(scratch, "plan.json");
    instance = await AtomicEngineDriver.create({ instanceId: "plan-test", displayName: undefined, enabled: true,
      environment: { FAKE_ACP_DUMP: dump, ...(supported ? { FAKE_ACP_ATOMIC_PLAN: "1" } : {}) },
      config: { cli: FAKE_CLI, fullAuto: false } });
    recorder = recordEvents(instance.adapter);
    await instance.adapter.sendTurn({ threadId: "plan", text: "inspect", approvalMode: "plan" });
    await recorder.until(e => e.type === "turn.completed");
    expect(recorder.events.at(-1)).toMatchObject({ type: "turn.completed", ok: supported });
    if (!supported) expect(JSON.stringify(recorder.events)).toContain("does not enforce read-only tools");
    else {
      expect(JSON.parse(readFileSync(`${dump}.config.json`, "utf8"))[0].params.modeId).toBe("atomic-plan-v1");
      await instance.adapter.sendTurn({ threadId: "approved", text: "approved", approvalMode: "ask" });
      await recorder.until(e => e.type === "turn.completed" && e.threadId === "approved");
      const calls = JSON.parse(readFileSync(`${dump}.config.json`, "utf8"));
      expect(calls.map((c: { params: { modeId: string } }) => c.params.modeId)).toEqual(["default"]);
    }
  });

  it("reports available with a working CLI and no sign-in requirement", async () => {
    await create();
    const snapshot = await instance.snapshot();
    expect(snapshot).toMatchObject({ state: "available" });
  });
});

describe("Atomic Engine runs this machine's local models", () => {
  const ollama = (async (url: string | URL) => {
    const href = String(url);
    if (href === "http://127.0.0.1:11434/v1/models") return Response.json({ object: "list", data: [{ id: "qwen3:8b", object: "model" }, { id: "gemma4:latest", object: "model" }] });
    if (href === "http://127.0.0.1:11434/api/ps") return Response.json({ models: [{ name: "qwen3:8b", model: "qwen3:8b", context_length: 32768 }] });
    return new Response("not here", { status: 404 });
  }) as typeof fetch;
  const probe = { VITEST: "true", OPENMAUSBOT_PROBE_LOCAL_INJECT: "1" };

  it("tells Atomic Engine from any other custom engine", async () => {
    const { isAtomicEngine } = await import("./custom.ts");
    expect(isAtomicEngine("atomic-engine", "atomic acp")).toBe(true);
    expect(isAtomicEngine("my-engine", "/Users/me/.local/bin/atomic acp")).toBe(true);
    expect(isAtomicEngine("my-agent", "my-agent acp")).toBe(false);
    expect(isAtomicEngine("my-agent", undefined)).toBe(false);
  });

  it("lists Ollama's models as Local rows next to its own default, which it used to show as none", async () => {
    const { customAcpModels } = await import("./custom.ts");
    const catalog = await customAcpModels(probe, { cli: "atomic acp" }, "atomic-engine", ollama);
    expect(catalog.default).toBe("atomic/auto");
    expect(catalog.options[0]).toMatchObject({ id: "atomic/auto", label: "Atomic Engine (Auto)" });
    expect(catalog.options.map((option) => [option.id, option.custom])).toEqual([
      ["atomic/auto", true],
      ["ollama::qwen3:8b", true],
      ["ollama::gemma4:latest", true],
    ]);
    expect(catalog.options.find((option) => option.id === "ollama::qwen3:8b")).toMatchObject({ loaded: true, contextWindow: 32768 });
  });

  it("leaves out a local model under the 64k context Atomic Engine (Hermes) needs, which it used to offer and then refuse", async () => {
    const { customAcpModels } = await import("./custom.ts");
    const sized = (async (url: string | URL, init?: RequestInit) => {
      if (String(url) !== "http://127.0.0.1:11434/api/show") return ollama(url, init);
      const { model } = JSON.parse(String(init?.body)) as { model: string };
      return Response.json({ model_info: { "x.context_length": model === "qwen3:8b" ? 40960 : 131072 } });
    }) as typeof fetch;
    const catalog = await customAcpModels(probe, { cli: "atomic acp" }, "atomic-engine", sized);
    expect(catalog.options.map((option) => option.id)).toEqual(["atomic/auto", "ollama::gemma4:latest"]);
  });

  it("leaves any other custom engine with its single passthrough id", async () => {
    const { customAcpModels } = await import("./custom.ts");
    expect(await customAcpModels(probe, { cli: "my-agent acp" }, "my-agent", ollama)).toEqual(CustomAcpDriver.models);
  });

  it("registers the local host in Atomic Engine's own config.yaml for a local turn, and nothing else for its default", async () => {
    const { customAcpTurnModel } = await import("./custom.ts");
    const home = mkdtempSync(join(tmpdir(), "omb-atomic-engine-"));
    try {
      const env = { HOME: home };
      expect(customAcpTurnModel("agent-default", env)).toBe("agent-default");
      expect(existsSync(join(home, ".atomic", "config.yaml"))).toBe(false);
      expect(customAcpTurnModel("ollama::qwen3:8b", env)).toBe("ollama::qwen3:8b");
      const config = readFileSync(join(home, ".atomic", "config.yaml"), "utf8");
      expect(config).toContain("providers:\n  ollama:\n    base_url: http://127.0.0.1:11434/v1");
      expect(config).toContain("    context_length: 131072"); // the engine caps the num_ctx it sends at LOCAL_CONTEXT_CAP
      // Never Hermes' own home.
      expect(existsSync(join(home, ".hermes"))).toBe(false);
    } finally {
      await removeTempDir(home);
    }
  });
});

describe("Atomic Engine installed by Atomic", () => {
  it("runs Atomic's own copy as `<python> -m hermes_cli.main` when the person has no `atomic` of their own", async () => {
    const { atomicEngineLaunch } = await import("./custom.ts");
    const managed = () => ({ version: "1", root: "/x", python: "/x/atomic-engine/python/bin/python3" });
    expect(atomicEngineLaunch("atomic-engine", "atomic acp", { managed, onPath: () => false }))
      .toEqual({ command: "/x/atomic-engine/python/bin/python3", args: ["-m", "hermes_cli.main"] });
    // an engineer's own checkout on PATH wins
    expect(atomicEngineLaunch("atomic-engine", "atomic acp", { managed, onPath: () => true })).toBeNull();
    // a customised command is run as written
    expect(atomicEngineLaunch("atomic-engine", "/opt/atomic/bin/atomic acp", { managed, onPath: () => false })).toBeNull();
    // other custom engines are never touched
    expect(atomicEngineLaunch("my-agent", "my-agent acp", { managed, onPath: () => false })).toBeNull();
    // nothing installed: the command reports itself missing
    expect(atomicEngineLaunch("atomic-engine", "atomic acp", { managed: () => null, onPath: () => false })).toBeNull();
  });

  it("says how to install it where a package exists, and that it is not available where none does", async () => {
    const { atomicEngineUnavailableReason } = await import("./custom.ts");
    expect(atomicEngineUnavailableReason("atomic-engine", "atomic acp", true)).toMatch(/not installed yet/);
    expect(atomicEngineUnavailableReason("atomic-engine", "atomic acp", false)).toBe("Atomic Engine is not available for this computer yet");
    expect(atomicEngineUnavailableReason("my-agent", "my-agent acp", true)).toBeUndefined();
  });
});

describe("Atomic Engine memory lock", () => {
  it("points only Atomic Engine at an Atomic-owned managed overlay", async () => {
    const { lockAtomicEngineMemory } = await import("./custom.ts");
    const home = mkdtempSync(join(tmpdir(), "omb-atomic-engine-home-"));
    try {
      const engine: Record<string, string | undefined> = { HERMES_HOME: home };
      lockAtomicEngineMemory(engine, "atomic-engine", "atomic acp");
      expect(engine.HERMES_MANAGED_DIR).toBeTruthy();
      expect(existsSync(join(engine.HERMES_MANAGED_DIR!, "config.yaml"))).toBe(true);

      const other: Record<string, string | undefined> = { HERMES_HOME: home };
      lockAtomicEngineMemory(other, "my-agent", "my-agent acp");
      expect(other.HERMES_MANAGED_DIR).toBeUndefined();
    } finally {
      removeTempDir(home);
    }
  });
});
