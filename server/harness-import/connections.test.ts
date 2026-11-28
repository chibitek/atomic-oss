import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import type { BotRecord } from "../store.ts";
import { applyImport, buildPreview, convertForApp } from "./apply.ts";
import { APP_CONNECTIONS, appsByBot, importedBotMcpServers } from "./connections.ts";
import { DEFAULT_RULES } from "./rules.ts";
import { fakeImportDeps, makeGrokFixture } from "./test-fixtures.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const converted = () => {
  const root = makeGrokFixture();
  roots.push(root);
  return { root, result: convertForApp(root) };
};

type Bot = Partial<BotRecord> & Pick<BotRecord, "id" | "name">;

/** A workspace with Chibi and two enabled MCP servers, one of them Mochii. */
function workspace(chibi: Partial<Bot> = {}) {
  const bots: Bot[] = [
    { id: "chibi-hq", name: "Chibi", section: "Atomic HQ", chiefOfStaff: true, soul: "You are Chibi.", ...chibi },
  ];
  const mcpPatches: string[] = [];
  let created = 0;
  const deps = fakeImportDeps({
    bots: () => bots as BotRecord[],
    createBot: (profile) => {
      const bot = { id: `bot-${++created}`, name: profile.name ?? "", section: profile.section };
      bots.push(bot);
      return bot;
    },
    patchBot: (id, patch) => {
      if ("mcpServers" in patch) mcpPatches.push(id);
      return Object.assign(bots.find((bot) => bot.id === id)!, patch);
    },
    enabledMcpServers: () => ["mochii", "files"],
  });
  return { bots, deps, mcpPatches };
}

const everything = (result: ReturnType<typeof convertForApp>) => ({
  bots: result.report.bots.map((bot) => bot.key),
  skills: result.report.skills.map((skill) => skill.slug),
  routines: result.report.routines.map((routine) => routine.key),
});

describe("app connections", () => {
  it("maps every detected app to its Nexus connector, as data", () => {
    for (const app of DEFAULT_RULES.apps) expect(APP_CONNECTIONS[app.slug], app.slug).toBeDefined();
    expect(APP_CONNECTIONS.slack).toEqual({ connector: "slack", status: "coming-soon" });
    expect(APP_CONNECTIONS.gmail).toEqual({ connector: "google-workspace", status: "coming-soon" });
    expect(APP_CONNECTIONS.outlook).toEqual({ connector: "microsoft-365", status: "coming-soon" });
    expect(APP_CONNECTIONS.github).toEqual({ connector: "github", status: "coming-soon" });
    expect(APP_CONNECTIONS.mochii).toEqual({ connector: null, status: "ready" });
    expect(APP_CONNECTIONS.supabase).toEqual({ connector: null, status: "not-in-nexus" });
  });

  it("keeps a bot's own list, else the servers it reaches today, and adds Mochii and Nexus", () => {
    expect(importedBotMcpServers(undefined, [])).toEqual(["mochii", "nexus"]);
    expect(importedBotMcpServers(undefined, ["files", "mochii"])).toEqual(["files", "mochii", "nexus"]);
    expect(importedBotMcpServers(["files"], ["files", "other"])).toEqual(["files", "mochii", "nexus"]);
    expect(importedBotMcpServers([], ["files"])).toEqual(["mochii", "nexus"]);
  });

  it("knows which bot used which app, through its own text or a skill it owns", () => {
    const byBot = appsByBot(converted().result);
    expect(byBot.get("engineering")?.map((app) => app.slug)).toEqual(["github"]);
    expect(byBot.get("research")?.map((app) => app.slug)).toEqual(["supabase"]);
    expect(byBot.get("chibi")?.map((app) => app.slug)).toEqual(["slack"]); // via leaky-skill
  });

  it("previews each bot's apps and one row per app", () => {
    const { root, result } = converted();
    const preview = buildPreview(result, root, workspace().deps);
    expect(preview.bots.find((bot) => bot.key === "research")?.apps).toEqual([{ slug: "supabase", label: "Supabase", status: "not-in-nexus" }]);
    expect(preview.apps).toEqual(expect.arrayContaining([
      { slug: "slack", label: "Slack", connector: "slack", status: "coming-soon", bots: ["Chibi"] },
      { slug: "github", label: "GitHub", connector: "github", status: "coming-soon", bots: ["Engineering"] },
      { slug: "supabase", label: "Supabase", connector: null, status: "not-in-nexus", bots: ["Research"] },
    ]));
  });

  it("gives every imported bot an explicit list with Mochii and Nexus, and no connected-app reach", async () => {
    const { result } = converted();
    const { bots, deps } = workspace();
    const out = await applyImport(result, everything(result), deps);
    const created = bots.filter((bot) => out.created.bots.some((entry) => entry.id === bot.id));
    expect(created.length).toBeGreaterThan(0);
    for (const bot of created) {
      expect(bot.mcpServers).toEqual(["mochii", "files", "nexus"]);
    }
    // The merged Chibi reached every enabled server; now it names them.
    expect(bots.find((bot) => bot.id === "chibi-hq")!.mcpServers).toEqual(["mochii", "files", "nexus"]);
    expect(out.touched.botIds).toContain("chibi-hq");
    expect(out.apps.find((app) => app.slug === "slack")).toMatchObject({ status: "coming-soon", bots: ["Chibi"] });
    expect(out.apps.find((app) => app.slug === "supabase")).toMatchObject({ status: "not-in-nexus", bots: ["Research"] });
  });

  it("keeps a list the person chose and only adds Mochii and Nexus", async () => {
    const { result } = converted();
    const { bots, deps } = workspace({ mcpServers: ["files"] });
    await applyImport(result, everything(result), deps);
    expect(bots.find((bot) => bot.id === "chibi-hq")!.mcpServers).toEqual(["files", "mochii", "nexus"]);
  });

  it("changes nothing on re-import", async () => {
    const { result } = converted();
    const { bots, deps, mcpPatches } = workspace();
    await applyImport(result, everything(result), deps);
    const lists = bots.map((bot) => [bot.id, bot.mcpServers]);
    mcpPatches.length = 0;
    const again = await applyImport(result, everything(result), deps);
    expect(mcpPatches).toEqual([]);
    expect(bots.map((bot) => [bot.id, bot.mcpServers])).toEqual(lists);
    expect(again.apps.map((app) => app.slug)).toEqual(expect.arrayContaining(["slack", "github", "supabase"]));
  });

  it("puts the merged Chibi's server list back when the import fails", async () => {
    const { result } = converted();
    const { bots, deps } = workspace();
    deps.createRoutine = () => {
      throw new Error("routine store is down");
    };
    await expect(applyImport(result, everything(result), deps)).rejects.toThrow(/routine store is down/);
    expect(bots.find((bot) => bot.id === "chibi-hq")!.mcpServers).toBeUndefined();
  });
});
