// Both session/new and session/load must retain more than 16 MCP servers.
import { chmodSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ensureDirs } from "../../config.ts";
import type { ProviderDriver, ProviderInstance, SendTurnInput } from "../../contracts.ts";
import { removeTempDir } from "../../testing/cleanup.ts";
import { recordEvents } from "../../testing/events.ts";
import type { AcpConfig } from "./core.ts";
import { CustomAcpDriver } from "./custom.ts";
import { HermesAgentDriver } from "./hermes.ts";
import { engineLimitNotice, limitMcpServers, mcpListBytes, resetEngineLimitNotices, sessionMcpServers } from "./mcp-limit.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "testing", "fake-acp-cli.ts");

const named = (...names: string[]) => names.map((name) => ({ name, command: "node", args: [] as string[], env: [] as Array<{ name: string; value: string }> }));
const OWN = ["agents", "atomic_accounts", "browser", "computer"];
const custom = (count: number) => Array.from({ length: count }, (_, index) => `s${String(index + 1).padStart(2, "0")}`);

describe("engineLimitNotice", () => {
  const support = { driverKind: "limitNoticeTest", displayName: "Limit Notice Test", mcpServerLimit: { count: 5 } };
  afterEach(() => resetEngineLimitNotices());

  it("tells Settings which servers an engine left out, and why, instead of leaving them looking broken", () => {
    const servers = named(...OWN, "first", "second", "third");
    sessionMcpServers(support, servers, () => {});
    expect(engineLimitNotice("first")).toBeUndefined();
    const note = engineLimitNotice("second");
    expect(note).toContain("Bots on Limit Notice Test leave this server out");
    expect(note).toContain("takes at most 5 MCP servers per session");
    expect(note).toContain("Settings > Marketplace");
    expect(engineLimitNotice("third")).toBe(note);
    expect(engineLimitNotice("agents")).toBeUndefined();
  });

  it("clears once the next session fits, and ignores a note nobody refreshed for half a day", () => {
    sessionMcpServers(support, named(...OWN, "first", "second"), () => {});
    expect(engineLimitNotice("second")).toBeDefined();
    expect(engineLimitNotice("second", Date.now() + 13 * 60 * 60_000)).toBeUndefined();
    sessionMcpServers(support, named(...OWN, "first"), () => {});
    expect(engineLimitNotice("second")).toBeUndefined();
  });
});

describe("limitMcpServers", () => {
  it("sends everything to an engine with no limit", () => {
    const servers = named(...OWN, ...custom(18));
    expect(limitMcpServers(servers, undefined)).toEqual({ kept: servers, left: [] });
  });

  it("keeps Atomic's own servers, then the person's in their order up to the count", () => {
    const { kept, left } = limitMcpServers(named(...OWN, ...custom(18)), { count: 16 });
    expect(kept.map((server) => server.name)).toEqual([...OWN, ...custom(12)]);
    expect(left).toEqual(custom(18).slice(12));
  });

  it("never drops one of Atomic's own, wherever it sits and however low the count", () => {
    const { kept, left } = limitMcpServers(named("s01", "agents", "s02", "computer"), { count: 1 });
    expect(kept.map((server) => server.name)).toEqual(["agents", "computer"]);
    expect(left).toEqual(["s01", "s02"]);
  });

  it("leaves out a server that would take the serialized list past the byte cap, and keeps later ones that fit", () => {
    const [agents, small, last] = named("agents", "small", "last");
    const big = { ...named("big")[0], args: ["x".repeat(2_000)] };
    const bytes = mcpListBytes([agents, small, last]) + 10;
    const { kept, left } = limitMcpServers([agents, small, big, last], { count: 16, bytes });
    expect(kept.map((server) => server.name)).toEqual(["agents", "small", "last"]);
    expect(left).toEqual(["big"]);
    expect(mcpListBytes(kept)).toBeLessThanOrEqual(bytes);
  });

  it("measures non-ASCII text as its escaped form, as the agent's serializer writes it", () => {
    expect(mcpListBytes(["é"])).toBe('["\\u00e9"]'.length);
    expect(mcpListBytes(["😀"])).toBe('["\\ud83d\\ude00"]'.length);
  });
});

describe("sessionMcpServers", () => {
  it("names the servers left out once per engine and set of names, not once per turn", () => {
    const support = { driverKind: "limitLogTest", displayName: "Limit Test", mcpServerLimit: { count: 5 } };
    const lines: string[] = [];
    const servers = named(...OWN, "first", "second", "third");
    expect(sessionMcpServers(support, servers, (line) => lines.push(line)).map((server) => server.name)).toEqual([...OWN, "first"]);
    sessionMcpServers(support, servers, (line) => lines.push(line));
    expect(lines).toEqual(["[limitLogTest] Limit Test takes at most 5 MCP servers per session: left out second, third"]);
    sessionMcpServers(support, [...servers, ...named("fourth")], (line) => lines.push(line));
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("left out second, third, fourth");
  });

  it("says nothing when every server fits", () => {
    const lines: string[] = [];
    sessionMcpServers({ driverKind: "limitQuietTest", displayName: "Quiet", mcpServerLimit: { count: 16 } }, named(...OWN, "one"), (line) => lines.push(line));
    expect(lines).toEqual([]);
  });
});

describe("ACP session MCP servers (fake CLI)", () => {
  let scratch: string;
  let instance: ProviderInstance | undefined;

  const stdio = (name: string) => ({ command: "node", args: [`${name}.mjs`], env: { TOKEN: `token-${name}` } });
  const integrations = (): NonNullable<SendTurnInput["integrations"]> => ({
    agents: stdio("agents"),
    accounts: { ...stdio("accounts"), readOnlyTools: [], askTools: [] },
    browser: stdio("browser"),
    localComputer: stdio("computer"),
    custom: Object.fromEntries(custom(21).map((name) => [name, stdio(name)])),
  });
  const run = async (driver: ProviderDriver<AcpConfig>, turn: Partial<SendTurnInput> = {}) => {
    const dump = join(scratch, "dump.json");
    instance = await driver.create({
      instanceId: "mcp-limit-test", displayName: "MCP limit", enabled: true,
      environment: { HOME: scratch, FAKE_ACP_DUMP: dump, FAKE_ACP_RPC_DUMP: join(scratch, "rpc.json") },
      config: { cli: FAKE_CLI, fullAuto: false },
    });
    const recorder = recordEvents(instance.adapter);
    await instance.adapter.sendTurn({ threadId: "t-mcp-limit", text: "hi", integrations: integrations(), ...turn });
    expect(await recorder.until((e) => e.type === "turn.completed")).toMatchObject({ ok: true });
    recorder.stop();
    await instance.dispose();
    instance = undefined;
    return {
      sent: (JSON.parse(readFileSync(`${dump}.mcp.json`, "utf8")) as Array<{ name: string }>).map((server) => server.name),
      methods: JSON.parse(readFileSync(join(scratch, "rpc.json"), "utf8")) as string[],
    };
  };

  beforeEach(() => {
    ensureDirs();
    chmodSync(FAKE_CLI, 0o755);
    scratch = mkdtempSync(join(tmpdir(), "omb-acp-mcp-limit-"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await instance?.dispose();
    instance = undefined;
    await removeTempDir(scratch);
  });

  it("sends all 21 custom servers to Hermes on session/new and session/load", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const fresh = await run(HermesAgentDriver);
    expect(fresh.methods).toContain("session/new");
    expect(fresh.sent).toEqual([...OWN, ...custom(21)]);
    const lines = logged.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith("[hermesAgent]"));
    expect(lines).toEqual([]);

    const resumed = await run(HermesAgentDriver, { resumeCursor: "fake-acp-session" });
    expect(resumed.methods).toContain("session/load");
    expect(resumed.methods).not.toContain("session/new");
    expect(resumed.sent).toEqual([...OWN, ...custom(21)]);
  });

  it("keeps 64 servers and reports overflow without breaking the session", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { sent } = await run(HermesAgentDriver, {
      integrations: { ...integrations(), custom: Object.fromEntries(custom(61).map((name) => [name, stdio(name)])) },
    });
    expect(sent).toEqual([...OWN, ...custom(60)]);
    expect(logged.mock.calls.flat().join("\n")).toContain("left out s61");
  });

  it("still sends every server to an engine with no cap (Atomic Engine's build has none)", async () => {
    const { sent } = await run(CustomAcpDriver);
    expect(sent).toEqual([...OWN, ...custom(21)]);
  });
});
