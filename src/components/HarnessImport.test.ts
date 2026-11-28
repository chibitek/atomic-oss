import { describe, expect, it } from "vitest";

import { appRow, botAppsLine, engineChoicesFor, engineOverrides, historyResultLines, historyRows, initialSelection, selectedCount, skippedByReason, sourceKey, type GrokPreview } from "./HarnessImport";

const preview: GrokPreview = {
  counts: { bots: 2, skills: 2, routines: 2, playbooks: 1, skipped: 3, secrets: 0, memoryBots: 1 },
  bots: [
    { key: "chibi", name: "Chibi", title: "Chief of Staff", chiefOfStaff: true, engine: "Atomic Engine", engineId: "atomic-engine", mergesInto: null, offered: null, memory: { files: 2, bytes: 4096 }, alreadyImported: false, secrets: 0, personalDetails: false, apps: [{ slug: "slack", label: "Slack", status: "coming-soon" }, { slug: "supabase", label: "Supabase", status: "not-in-nexus" }] },
    { key: "research", name: "Research", title: "", chiefOfStaff: false, engine: "Claude", engineId: "claudeAgent", mergesInto: null, offered: null, memory: { files: 0, bytes: 0 }, alreadyImported: true, secrets: 0, personalDetails: false, apps: [] },
    { key: "new-bot", name: "New Bot", title: "", chiefOfStaff: false, engine: "Claude", engineId: "claudeAgent", mergesInto: null, offered: "Empty bot with no instructions", memory: { files: 0, bytes: 0 }, alreadyImported: false, secrets: 0, personalDetails: false, apps: [] },
  ],
  apps: [
    { slug: "slack", label: "Slack", connector: "slack", status: "coming-soon", bots: ["Chibi"] },
    { slug: "supabase", label: "Supabase", connector: null, status: "not-in-nexus", bots: ["Chibi"] },
  ],
  rooms: [{ key: "room", name: "COO, CIO", members: ["Chibi", "Research"], offered: "Group room", alreadyImported: false }],
  engines: [
    { id: "atomic-engine", label: "Atomic Engine", paid: false },
    { id: "claudeAgent", label: "Claude", paid: false },
  ],
  skills: [
    { slug: "ship-it", offered: null, description: "", owners: ["Chibi"], alreadyImported: false, secrets: 0 },
    { slug: "old-skill", offered: null, description: "", owners: ["Research"], alreadyImported: true, secrets: 0 },
    { slug: "shopping", offered: "Built-in Grok Bot skill", description: "", owners: ["Research"], alreadyImported: false, secrets: 0 },
  ],
  routines: [
    { key: "chibi-digest", name: "Digest", botKey: "chibi", botName: "Chibi", kind: "routine", schedule: "", enabledInSource: true, untrusted: false, alreadyImported: false, secrets: 0 },
    { key: "chibi-old", name: "Old", botKey: "chibi", botName: "Chibi", kind: "routine", schedule: "", enabledInSource: false, untrusted: false, alreadyImported: false, secrets: 0 },
    { key: "chibi-slack", name: "Slack desk", botKey: "chibi", botName: "Chibi", kind: "playbook", schedule: "", enabledInSource: true, untrusted: false, alreadyImported: false, secrets: 0 },
  ],
  secrets: [],
  personalDetails: [],
  skipped: [
    { kind: "vendor-skill", name: "shopping", reason: "Built-in Grok Bot skill; Atomic has its own" },
    { kind: "vendor-skill", name: "maps", reason: "Built-in Grok Bot skill; Atomic has its own" },
    { kind: "room", name: "Team room", reason: "Group rooms are not imported" },
  ],
  limits: [],
};

describe("Grok Bot import selection", () => {
  it("ticks everything new except jobs that were off in Grok Bot and offered items", () => {
    const selection = initialSelection(preview);
    expect([...selection.bots]).toEqual(["chibi"]);
    expect([...selection.skills]).toEqual(["ship-it"]);
    expect([...selection.routines]).toEqual(["chibi-digest", "chibi-slack"]);
    expect(selection.rooms.size).toBe(0);
    expect(selectedCount(selection)).toBe(4);
  });

  it("groups skipped items by reason", () => {
    expect(skippedByReason(preview.skipped)).toEqual([
      { reason: "Built-in Grok Bot skill; Atomic has its own", names: ["shopping", "maps"] },
      { reason: "Group rooms are not imported", names: ["Team room"] },
    ]);
  });

  it("sends only engines the person changed, for bots being imported", () => {
    const selection = initialSelection(preview);
    expect(engineOverrides(preview, { chibi: "atomic-engine" }, selection)).toEqual({});
    expect(engineOverrides(preview, { chibi: "claudeAgent", research: "atomic-engine" }, selection)).toEqual({ chibi: "claudeAgent" });
  });

  it("says per app how to connect it in Nexus, or that Nexus cannot yet", () => {
    expect(botAppsLine(preview.bots[0]!.apps)).toBe("Slack (coming to Nexus), Supabase (not in Nexus yet)");
    expect(appRow(preview.apps[0]!)).toBe("Slack: connect once in Nexus, Settings > Connected Apps, when Nexus adds Slack (not available yet)");
    expect(appRow(preview.apps[1]!)).toBe("Supabase: not in Nexus yet");
    expect(appRow({ label: "Mochii", status: "ready" })).toBe("Mochii: already connected, nothing to do");
  });
});

describe("Grok Bot history", () => {
  const row = (key: string) => ({ key, name: key, threads: 2, messages: 10, alreadyImported: 0, files: { copied: 1, copiedBytes: 1, skipped: 0, skippedBytes: 0 }, unreadable: false });
  const withHistory: GrokPreview = { ...preview, history: { requested: true, available: 3, bots: [row("chibi"), row("research"), row("new-bot")], budgetBytes: 1 } };

  it("lists history only for bots this import lands in: ticked now or imported before", () => {
    expect(historyRows(withHistory, initialSelection(withHistory)).map((entry) => entry.key)).toEqual(["chibi", "research"]);
  });

  it("reports threads, messages and files that did not fit", () => {
    expect(historyResultLines({
      threads: 5, messages: 18, alreadyImported: 2, botIds: [], unreadable: [],
      files: { copied: 3, copiedBytes: 10, tooLarge: 4, unsupported: 1, missing: 0 },
    })).toEqual([
      "Added 5 history threads (18 messages). 4 files were too large to fit and are listed in the threads.",
      "1 files are a type Atomic does not store, such as web pages, videos and archives, and are listed in the threads.",
      "2 history threads were already in Atomic.",
      "Open a bot's Grok Bot history project, or search, to read them.",
    ]);
  });
});

describe("Hermes source", () => {
  const hermes: GrokPreview = {
    ...preview,
    bots: [{ ...preview.bots[0]!, key: "writer", name: "writer", chiefOfStaff: false, engine: "Hermes (writer profile)", engineId: "source:writer", notes: ["Reconnect Telegram in Atomic"] }],
    mcpServers: [
      { name: "github", transport: "stdio", target: "npx -y @example/github-mcp", envVars: ["GITHUB_TOKEN"], bots: ["writer"], enabledInSource: true, alreadyAdded: null },
      { name: "docs", transport: "http", target: "https://docs.example.com/mcp", envVars: [], bots: ["writer"], enabledInSource: false, alreadyAdded: "docs" },
    ],
  };

  it("ticks MCP servers Atomic does not have yet", () => {
    const selection = initialSelection(hermes);
    expect([...selection.mcpServers]).toEqual(["github"]);
    expect(selectedCount(selection)).toBe(1 + selection.skills.size + selection.routines.size + 1);
  });

  it("offers each bot its own Hermes profile engine first", () => {
    expect(engineChoicesFor(hermes.bots[0]!, hermes.engines).map((engine) => engine.id)).toEqual(["source:writer", ...hermes.engines.map((engine) => engine.id)]);
  });

  it("words the Hermes import as Hermes", () => {
    expect(sourceKey("hermes", "title")).toBe("hermesImport.title");
    expect(sourceKey("hermes", "summary")).toBe("grokImport.summary");
    expect(sourceKey("grokbot", "title")).toBe("grokImport.title");
    expect(sourceKey("cli-skills", "title")).toBe("cliSkillsImport.title");
    expect(sourceKey("cli-skills", "summary")).toBe("grokImport.summary");
    expect(historyResultLines({ threads: 1, messages: 2, alreadyImported: 0, botIds: [], unreadable: [], files: { copied: 0, copiedBytes: 0, tooLarge: 0, unsupported: 0, missing: 0 } }, "hermes"))
      .toContain("Open a bot's Hermes history project, or search, to read them.");
  });
});
