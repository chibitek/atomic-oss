// Chibi, Atomic's built-in orchestrator, through the real server: a fresh
// data folder boots with it as General's Chief wearing its built-in avatar,
// every route that would change what it is refuses, and importing the Atomic
// Team maps the team's Chibi onto it instead of adding a second one.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { launchVerificationServer, type VerificationServer } from "../scripts/control-omb.ts";
import { handleToolCall } from "../scripts/mcp-server.ts";
import { BUILTIN_CHIBI_REFUSALS } from "./builtin-chibi.ts";
import { CHIBI_AVATAR_URL } from "../shared/bot-avatar.ts";
import { CHIEF_OF_STAFF_LOCKED } from "../shared/chief-of-staff.ts";
import { CHIBI_DEFAULTS_VERSION } from "../shared/engine-tiers.ts";

let fixture: VerificationServer;
beforeAll(async () => { fixture = await launchVerificationServer(); });
afterAll(async () => { await fixture?.close(); });

async function api(method: string, path: string, body?: unknown) {
  const response = await fetch(fixture.info.url + path, {
    method,
    headers: { "content-type": "application/json", origin: fixture.info.url },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as any };
}
const bots = async () => (await api("GET", "/api/bots")).body.bots as any[];
const chibiOf = (list: any[]) => list.filter((bot) => bot.builtin === "chibi");

it("boots a fresh data folder with Chibi as General's Chief wearing its built-in avatar", async () => {
  const list = await bots();
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({
    name: "Chibi", builtin: "chibi", chiefOfStaff: true, pinned: true, color: "teal",
    avatarUrl: CHIBI_AVATAR_URL, avatarCrop: "circle", modelSelection: { instanceId: "claude" },
    // Chibi orchestrates, in the Plata class by default (Erick, 2026-12-15).
    tier: "orchestrator", modelClass: "Plata",
  });
  expect(list[0].enginePin).toBeUndefined();
  expect(list[0].section ?? "").toBe("");
  expect(list[0].hidden ?? false).toBe(false);
  // The fixture has no `atomic` CLI, so Chibi is on the workspace default.
  const persisted = JSON.parse(readFileSync(join(fixture.info.dataDir, "bots.json"), "utf8"));
  expect(persisted).toHaveLength(1);
  // The real boot put Chibi on its default once (server/chibi-defaults.ts): the Plata class, and recorded.
  expect(persisted[0].modelClass).toBe("Plata");
  expect(JSON.parse(readFileSync(join(fixture.info.dataDir, "chibi-defaults.json"), "utf8")).version).toBe(CHIBI_DEFAULTS_VERSION);
});

it("refuses to rename, restyle, archive, move, demote, re-avatar, or delete Chibi", async () => {
  const [chibi] = chibiOf(await bots());
  const refused = async (method: string, path: string, body: unknown, error: string) => {
    const result = await api(method, path, body);
    expect(result.status, JSON.stringify(result.body)).toBe(403);
    expect(result.body.error).toBe(error);
  };
  await refused("PATCH", `/api/bots/${chibi.id}`, { name: "Chibbers" }, BUILTIN_CHIBI_REFUSALS.look);
  await refused("PATCH", `/api/bots/${chibi.id}/profile`, { name: "Chibbers" }, BUILTIN_CHIBI_REFUSALS.look);
  await refused("PATCH", `/api/bots/${chibi.id}`, { hidden: true }, BUILTIN_CHIBI_REFUSALS.hide);
  await refused("PATCH", `/api/bots/${chibi.id}`, { hidden: true, chiefOfStaff: false }, BUILTIN_CHIBI_REFUSALS.hide);
  await refused("PATCH", `/api/bots/${chibi.id}`, { chiefOfStaff: false }, BUILTIN_CHIBI_REFUSALS.chief);
  await refused("PATCH", `/api/bots/${chibi.id}`, { pinned: false }, BUILTIN_CHIBI_REFUSALS.unpin);
  await refused("PATCH", `/api/bots/${chibi.id}`, { section: "Elsewhere" }, BUILTIN_CHIBI_REFUSALS.section);
  await refused("PATCH", `/api/bots/${chibi.id}`, { avatarUrl: null }, BUILTIN_CHIBI_REFUSALS.look);
  await refused("PATCH", `/api/bots/${chibi.id}/profile`, { avatarCrop: "square" }, BUILTIN_CHIBI_REFUSALS.look);
  await refused("POST", `/api/bots/${chibi.id}/avatar/generate`, { prompt: "a cat" }, BUILTIN_CHIBI_REFUSALS.look);
  await refused("DELETE", `/api/bots/${chibi.id}`, undefined, BUILTIN_CHIBI_REFUSALS.delete);
  for (const look of [{ color: "purple" }, { mascotBody: "shield" }, { mascotExpression: "wink" }]) {
    await refused("PATCH", `/api/bots/${chibi.id}`, look, CHIEF_OF_STAFF_LOCKED);
    await refused("PATCH", `/api/bots/${chibi.id}/profile`, look, CHIEF_OF_STAFF_LOCKED);
  }
  // The shared MCP tool (control-omb, external clients) reaches the same refusal.
  const toolFetch = async (path: string, options: RequestInit = {}) => {
    const result = await api(options.method ?? "GET", path, options.body ? JSON.parse(String(options.body)) : undefined);
    if (result.status >= 400) throw new Error(result.body.error);
    return result.body;
  };
  await expect(handleToolCall("update_bot_profile", { bot_id: chibi.id, name: "Chibbers" }, toolFetch)).rejects.toThrow(CHIEF_OF_STAFF_LOCKED);
  await expect(handleToolCall("update_bot_profile", { bot_id: chibi.id, section: "Elsewhere" }, toolFetch)).rejects.toThrow(CHIEF_OF_STAFF_LOCKED);
  const tier = await api("PATCH", `/api/bots/${chibi.id}`, { tier: "writing" });
  expect(tier.status).toBe(403);
  expect(tier.body.error).toBe("Chibi is always the orchestrator");

  // What stays editable: instructions and title.
  const edited = await api("PATCH", `/api/bots/${chibi.id}`, { soul: "Coordinate the team.", title: "Lead orchestrator", name: "Chibi" });
  expect(edited.status, JSON.stringify(edited.body)).toBe(200);
  expect(edited.body.bot).toMatchObject({ soul: "Coordinate the team.", title: "Lead orchestrator", name: "Chibi" });

  const [after] = chibiOf(await bots());
  expect(after).toMatchObject({ name: "Chibi", color: "teal", chiefOfStaff: true, avatarUrl: CHIBI_AVATAR_URL, avatarCrop: "circle" });
  expect(after.mascotBody ?? null).toBeNull();
  expect(after.mascotExpression ?? null).toBeNull();
  expect(after.hidden ?? false).toBe(false);
  expect(after.section ?? "").toBe("");
});

it("refuses to make another bot General's Chief, but allows a Chief for another team", async () => {
  const helper = (await api("POST", "/api/bots", { name: "Helper" })).body.bot;
  const makeChief = await api("PATCH", `/api/bots/${helper.id}`, { chiefOfStaff: true });
  expect(makeChief.status).toBe(403);
  expect(makeChief.body.error).toBe(BUILTIN_CHIBI_REFUSALS.otherChief);
  const created = await api("POST", "/api/bots", { name: "Second chief", settings: { chiefOfStaff: true } });
  expect(created.status).toBe(403);
  expect(created.body.error).toBe(BUILTIN_CHIBI_REFUSALS.otherChief);

  const lead = (await api("POST", "/api/bots", { name: "Lead", section: "Design" })).body.bot;
  expect((await api("PATCH", `/api/bots/${lead.id}`, { chiefOfStaff: true })).status).toBe(200);
  // A Chief cannot move into General while Chibi leads it.
  const move = await api("PATCH", `/api/bots/${lead.id}`, { section: null });
  expect(move.status).toBe(403);
  expect(move.body.error).toBe(BUILTIN_CHIBI_REFUSALS.otherChief);

  const list = await bots();
  expect(list.find((bot) => bot.id === helper.id)?.chiefOfStaff ?? false).toBe(false);
  expect(list.find((bot) => bot.id === lead.id)).toMatchObject({ chiefOfStaff: true, section: "Design" });
  expect(chibiOf(list)[0]).toMatchObject({ chiefOfStaff: true });
});

it("imports the Atomic Team around the built-in Chibi without a second Chibi", async () => {
  const markdown = readFileSync(join(import.meta.dirname, "..", "docs", "chibitek", "atomic-team.md"), "utf8");
  const [chibi] = chibiOf(await bots());
  const imported = await api("POST", "/api/teams/import", markdown);
  expect(imported.status, JSON.stringify(imported.body)).toBe(201);
  expect(imported.body.bots.map((bot: any) => bot.name).sort()).toEqual(["Claude", "Codex", "Grok"]);
  const section = imported.body.bots[0].section;
  expect(section).toBeTruthy();

  const list = await bots();
  expect(list.filter((bot) => bot.name.trim().toLowerCase().startsWith("chibi"))).toHaveLength(1);
  expect(chibiOf(list)).toHaveLength(1);
  const after = chibiOf(list)[0];
  expect(after).toMatchObject({ id: chibi.id, chiefOfStaff: true, managedSections: [section] });
  expect(after.section ?? "").toBe("");
  // The team's room has Chibi as its lead.
  const room = imported.body.groups.find((group: any) => group.name === "Atomic HQ");
  expect(room.memberIds).toContain(chibi.id);
  expect(room.defaultResponder).toEqual({ kind: "member", botId: chibi.id });
  // The imported team has no Chief of its own: Chibi coordinates it.
  expect(list.filter((bot) => bot.section === section && bot.chiefOfStaff)).toHaveLength(0);

  // A second import adds a numbered copy of the team, still no second Chibi.
  expect((await api("POST", "/api/teams/import", markdown)).status).toBe(201);
  expect(chibiOf(await bots())).toHaveLength(1);
  expect((await bots()).filter((bot) => bot.name.trim().toLowerCase().startsWith("chibi"))).toHaveLength(1);
});

it("keeps Chibi as General's Chief when a team package names a different Chief of Staff", async () => {
  const markdown = readFileSync(join(import.meta.dirname, "..", "docs", "chibitek", "atomic-team.md"), "utf8")
    .replace("chiefOfStaff: chibi", "chiefOfStaff: claude");
  const [chibi] = chibiOf(await bots());
  const imported = await api("POST", "/api/teams/import", markdown);
  expect(imported.status, JSON.stringify(imported.body)).toBe(201);
  const section = imported.body.bots[0].section;
  const list = await bots();
  const teamChief = list.find((bot) => bot.section === section && bot.name.startsWith("Claude"));
  expect(teamChief).toMatchObject({ chiefOfStaff: true, section });
  const generalChiefs = list.filter((bot) => bot.chiefOfStaff && !(bot.section ?? "").trim());
  expect(generalChiefs.map((bot) => bot.id)).toEqual([chibi.id]);
  expect(chibiOf(list)[0]).toMatchObject({ name: "Chibi", color: "teal", avatarUrl: CHIBI_AVATAR_URL });
});

it("refuses a connected assistant that tries to rename Chibi or seat another General chief", async () => {
  const [chibi] = chibiOf(await bots());
  const connected = await api("POST", "/api/assistants", { label: "Claude Code", allowCreate: true });
  expect(connected.status).toBe(201);
  const token = readFileSync(connected.body.tokenFile, "utf8").trim();
  const asAssistant = async (method: string, path: string, body: unknown) => {
    const response = await fetch(fixture.info.url + path, {
      method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as any };
  };
  expect((await asAssistant("PATCH", `/api/bots/${chibi.id}`, { name: "Chibbers" })).status).toBe(403);
  const chief = await asAssistant("POST", "/api/bots", { name: "Boss", settings: { chiefOfStaff: true } });
  expect(chief.status).toBe(403);
  expect(chibiOf(await bots())[0]).toMatchObject({ name: "Chibi", chiefOfStaff: true });
});
