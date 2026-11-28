// "Bring your AI team from Grok Bot" against an isolated verification server:
// route validation, a masked preview, apply through the real creation paths
// (bots, skills, routines on disk), disabled/paused defaults, and re-import
// without duplicates. The backup is the synthetic importer fixture.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { launchVerificationServer } from "../scripts/control-omb.ts";
import { request } from "../scripts/mcp-server.ts";
import { FAKE, HISTORY, makeGrokFixture, makeHermesFixture } from "./harness-import/test-fixtures.ts";

interface PreviewBody {
  counts: { bots: number; skills: number; routines: number; playbooks: number; secrets: number };
  bots: Array<{ key: string; name: string; alreadyImported: boolean; secrets: number; personalDetails: boolean; offered: string | null }>;
  skills: Array<{ slug: string; owners: string[]; alreadyImported: boolean; offered: string | null }>;
  rooms: Array<{ key: string; name: string; offered: string }>;
  routines: Array<{ key: string; kind: string; enabledInSource: boolean; alreadyImported: boolean; untrusted: boolean }>;
  secrets: Array<{ kind: string; type: string; envVar: string; masked: string }>;
  skipped: Array<{ kind: string; name: string; reason: string }>;
  history: {
    requested: boolean;
    available: number;
    bots: Array<{ key: string; name: string; threads: number; messages: number; alreadyImported: number; unreadable: boolean; files: { copied: number; skipped: number } }>;
    totals: { threads: number; messages: number };
  };
}

/** Every file under `dir`, as text, for a leak check. */
function readTree(dir: string): string {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if (statSync(path).size > 8 * 1024 * 1024) continue;
    out.push(readFileSync(path, "latin1"));
  }
  return out.join("\n");
}

it("previews masked, imports through the real paths, paused, and does not duplicate on re-import", async () => {
  const backup = makeGrokFixture();
  const empty = mkdtempSync(join(tmpdir(), "not-grok-"));
  writeFileSync(join(empty, "notes.txt"), "not a backup");
  const fixture = await launchVerificationServer();
  const url = fixture.info.url;
  const post = (path: string, body: unknown) =>
    request(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }, url);
  const preview = (path: unknown, history = false) =>
    post("/api/harness-import/grokbot/preview", { path, ...(history ? { history: true } : {}) }) as Promise<PreviewBody>;
  const apply = (path: string, selection: unknown) => post("/api/harness-import/grokbot/apply", { path, selection });
  try {
    // ── route validation ──────────────────────────────────────────────
    await expect(preview(undefined)).rejects.toThrow(/\(400\).*path_required/);
    await expect(preview("relative/backup")).rejects.toThrow(/\(400\).*not_absolute/);
    await expect(preview(join(empty, "missing"))).rejects.toThrow(/\(400\).*not_found/);
    await expect(preview(join(empty, "notes.txt"))).rejects.toThrow(/\(400\).*not_folder/);
    await expect(preview(empty)).rejects.toThrow(/\(400\).*not a Grok Bot backup.*not_grokbot/);
    await expect(apply(backup, { bots: "all" })).rejects.toThrow(/\(400\).*bad_selection/);
    await expect(apply(backup, { bots: [], skills: [], routines: [] })).rejects.toThrow(/\(400\).*bad_selection/);
    await expect(apply(backup, { bots: ["no-such-bot"], skills: [], routines: [] })).rejects.toThrow(/\(409\).*stale_selection/);
    await expect(request("/api/harness-import/grokbot/preview", { method: "POST", body: "{}", headers: { "content-type": "text/plain" } }, url))
      .rejects.toThrow(/\(415\)/);

    // ── preview: names, counts and masked findings only ──────────────
    const before = await request("/api/bots", {}, url);
    const first = await preview(backup);
    const raw = JSON.stringify(first);
    for (const value of Object.values(FAKE)) expect(raw).not.toContain(value);
    expect(raw).not.toContain("You coordinate the fleet"); // persona text stays on the server
    expect(first.bots.map((bot) => bot.name)).toEqual(expect.arrayContaining(["Chibi", "Engineering", "Research", "Leaky"]));
    expect(first.bots.every((bot) => !bot.alreadyImported)).toBe(true);
    // The fleet's Chief of Staff merges into the built-in Chibi.
    expect(first.bots.find((bot) => bot.name === "Chibi")).toMatchObject({ mergesInto: "Chibi" });
    expect(first.bots.find((bot) => bot.name === "Leaky")).toMatchObject({ secrets: 2, personalDetails: true });
    expect(first.secrets).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "bot", type: "github-token", envVar: "GITHUB_TOKEN", masked: "gh••••••••" }),
      expect.objectContaining({ kind: "skill", type: "slack-token", envVar: "SLACK_TOKEN", masked: "xox••••••••" }),
    ]));
    expect(first.routines.find((routine) => routine.key === "engineering-old-job")).toMatchObject({ enabledInSource: false });
    expect(first.routines.find((routine) => routine.key === "engineering-nightly-check")).toMatchObject({ untrusted: true });
    // Items Atomic would leave out are offered, unticked, instead of skipped.
    expect(first.skills.find((skill) => skill.slug === "vendor-shopping")).toMatchObject({ offered: expect.stringMatching(/Built-in Grok Bot skill/) });
    expect(first.skills.find((skill) => skill.slug === "make-it-so-memoir-first-draft")).toMatchObject({ offered: "Personal skill" });
    expect(first.bots.find((bot) => bot.name === "New Bot")).toMatchObject({ offered: "Empty bot with no instructions" });
    expect(first.rooms).toEqual([expect.objectContaining({ name: "Chief of Staff, Engineering", offered: "Group room" })]);
    expect(first.skipped.filter((item) => item.kind === "vendor-skill" || item.kind === "room")).toEqual([]);

    // ── apply ────────────────────────────────────────────────────────
    const selection = {
      bots: first.bots.map((bot) => bot.key),
      skills: first.skills.map((skill) => skill.slug),
      routines: first.routines.filter((routine) => routine.enabledInSource).map((routine) => routine.key),
      rooms: first.rooms.map((room) => room.key),
    };
    const result = await apply(backup, selection);
    expect(result.mergedChief).toBe("Chibi");
    expect(result.created.bots).toHaveLength(first.bots.length - 1);
    expect(result.created.routines).toBe(first.routines.filter((r) => r.enabledInSource && r.kind === "routine").length);
    expect(result.created.playbooks).toBe(1);
    expect(result.created.skills).toBeGreaterThan(0);
    expect(result.needsAttention.envVars.map((entry: { envVar: string }) => entry.envVar)).toEqual(["GITHUB_TOKEN", "SLACK_TOKEN"]);
    expect(result.needsAttention.pausedRoutines).toBe(result.created.routines);
    expect(JSON.stringify(result)).not.toContain(FAKE["github-token"]);

    const after = await request("/api/bots", {}, url);
    const imported = after.bots.filter((bot: { installedPackage?: { id: string } }) => bot.installedPackage?.id === "grokbot-fleet-import");
    expect(imported).toHaveLength(first.bots.length - 1);
    expect(after.bots.length).toBe(before.bots.length + first.bots.length - 1);
    for (const bot of imported) {
      expect(bot.installedPackage.sourceRef).toMatch(/^grokbot:[0-9a-f-]{36}$/);
      expect(bot.section).toBe("Grok Bot Fleet");
      // Apps are reached through Nexus: an explicit list, so a later server does not reach it.
      expect(bot.mcpServers).toEqual(expect.arrayContaining(["mochii", "nexus"]));
    }
    expect(result.apps).toEqual(expect.arrayContaining([
      expect.objectContaining({ slug: "slack", connector: "slack", status: "coming-soon" }),
      expect.objectContaining({ slug: "supabase", connector: null, status: "not-in-nexus", bots: ["Research"] }),
    ]));
    const chibi = after.bots.find((bot: { builtin?: string }) => bot.builtin === "chibi");
    expect(chibi).toMatchObject({ name: "Chibi", chiefOfStaff: true });
    expect(chibi.soul).toContain("## From Grok Bot");
    expect(imported.some((bot: { name: string }) => bot.name.startsWith("Chibi"))).toBe(false);
    const leaky = imported.find((bot: { name: string }) => bot.name === "Leaky");
    expect(leaky.soul).toContain("${GITHUB_TOKEN}");
    expect(leaky.soul).not.toContain(FAKE["github-token"]);

    // memory: written through the memory store, journaled as an import
    const memoryFile = async (botId: string, path: string) =>
      (await request(`/api/bots/${botId}/memory/file?path=${encodeURIComponent(path)}`, {}, url)) as { exists: boolean; text: string };
    expect((await memoryFile(chibi.id, "MEMORY.md")).text).toContain("Erick prefers short updates.");
    expect((await memoryFile(chibi.id, "memory/grokbot-log-2026-09.md")).text).toContain("incident-open-kit");
    const research = imported.find((bot: { name: string }) => bot.name === "Research");
    expect((await memoryFile(research.id, "memory/grokbot-profile.md")).text).toContain("research note 400");
    expect((await memoryFile(leaky.id, "MEMORY.md")).text).toContain("${GITHUB_TOKEN}");
    expect(result.created.memoryFiles).toBeGreaterThanOrEqual(5);

    // skills: installed through the skill store, every one switched off
    let skillCount = 0;
    for (const bot of [...imported, chibi]) {
      const { skills } = await request(`/api/bots/${bot.id}/skills`, {}, url);
      skillCount += skills.length;
      for (const skill of skills) expect(skill.enabled).toBe(false);
    }
    expect(skillCount).toBe(result.created.skills);

    // The group room: created with its members, the Chief answering by default
    expect(result.created.rooms).toBe(1);
    const { groups } = await request("/api/bots", {}, url);
    const room = groups.find((group: { name: string }) => group.name === "Chief of Staff, Engineering");
    expect(room.memberIds).toHaveLength(2);
    expect(room.defaultResponder).toEqual({ kind: "member", botId: chibi.id });

    // Slack jobs: a webhook trigger on their bot, switched off
    const { webhooks } = await request("/api/webhooks", {}, url);
    const slack = webhooks.filter((webhook: { name: string }) => webhook.name === "Slack desk");
    expect(slack).toEqual([expect.objectContaining({ botId: chibi.id, enabled: false })]);
    expect(slack[0].prompt).toContain("Draft a reply to the mention.");
    expect(chibi.playbooks ?? []).toEqual([]);

    // routines: created in the routine store, every one paused
    const { routines } = await request("/api/routines", {}, url);
    const ours = routines.filter((routine: { botId: string }) => [...imported, chibi].some((bot: { id: string }) => bot.id === routine.botId));
    expect(ours).toHaveLength(result.created.routines);
    for (const routine of ours) expect(routine.enabled).toBe(false);

    // ── re-import: nothing new ────────────────────────────────────────
    const second = await preview(backup);
    expect(second.bots.every((bot) => bot.alreadyImported)).toBe(true);
    const again = await apply(backup, selection);
    expect(again.created).toEqual({ bots: [], skills: 0, routines: 0, playbooks: 0, memoryFiles: 0, rooms: 0, mcpServers: [] });
    expect(again.alreadyImported.mcpServers).toEqual([]);
    expect(again.alreadyImported.rooms).toBe(1);
    expect(again.alreadyImported.memoryFiles).toBe(result.created.memoryFiles);
    expect(again.alreadyImported.playbooks).toBe(1);
    expect((await request("/api/webhooks", {}, url)).webhooks).toHaveLength(webhooks.length);
    expect(again.alreadyImported.bots).toHaveLength(first.bots.length);
    expect(again.alreadyImported.routines).toBe(result.created.routines);
    expect(again.alreadyImported.skills).toBe(result.created.skills);
    const reimported = (await request("/api/bots", {}, url)).bots;
    expect(reimported).toHaveLength(after.bots.length);
    for (const bot of imported) {
      expect(reimported.find((candidate: { id: string }) => candidate.id === bot.id).mcpServers).toEqual(bot.mcpServers);
    }
    expect((await request("/api/routines", {}, url)).routines).toHaveLength(routines.length);

    // A later import adds only what was not there: the disabled job.
    const topUp = await apply(backup, { bots: [], skills: [], routines: ["engineering-old-job"] });
    expect(topUp.created).toMatchObject({ bots: [], routines: 1 });

    // ── conversation history: opt-in, archived, searchable ─────────────
    expect(second.history).toMatchObject({ requested: false, bots: [] });
    expect(second.history.available).toBeGreaterThanOrEqual(2);
    const withHistory = await preview(backup, true);
    expect(withHistory.history.requested).toBe(true);
    expect(withHistory.history.bots.find((bot) => bot.name === "Chibi")).toMatchObject({ threads: 3, messages: HISTORY.chiefMessages, alreadyImported: 0 });
    expect(JSON.stringify(withHistory)).not.toContain(HISTORY.secret);
    const historyRun = await apply(backup, { bots: [], skills: [], routines: [], history: true });
    expect(historyRun.history).toMatchObject({ threads: 5, messages: HISTORY.chiefMessages + HISTORY.engineeringMessages, alreadyImported: 0 });
    expect(historyRun.history.files).toMatchObject({ copied: 3, unsupported: 1 });
    expect(historyRun.needsAttention.envVars.some((entry: { usedBy: string[] }) => entry.usedBy.some((name) => name.includes("conversation history")))).toBe(true);
    expect(JSON.stringify(historyRun)).not.toContain(HISTORY.secret);

    const { bots: withThreads } = await request("/api/bots", {}, url);
    const chibiNow = withThreads.find((bot: { id: string }) => bot.id === chibi.id);
    const historyTasks = chibiNow.tasks.filter((task: { title: string }) => task.title.startsWith("Grok Bot: "));
    expect(historyTasks.map((task: { title: string }) => task.title).sort()).toEqual([...HISTORY.chiefThreads].sort());
    const project = chibiNow.projects.find((candidate: { name: string }) => candidate.name === "Grok Bot history");
    for (const task of historyTasks) expect(task).toMatchObject({ projectId: project.id, archivedAt: expect.any(Number) });

    const day1 = historyTasks.find((task: { title: string }) => task.title === "Grok Bot: 2026-09-01");
    const page = await request(`/api/threads/${day1.threadId}/messages?limit=100`, {}, url);
    const texts = page.messages.map((message: { text: string }) => message.text);
    expect(texts[0]).toBe("Good morning. What is on today?");
    expect(texts).toContain("[Question: Send the deck now?] Answer: Yes, send it");
    expect(page.activeLeafId).toBe("grok-c17");
    expect(texts.join("\n")).not.toContain(HISTORY.secret);
    const brief = page.messages.find((message: { id: string }) => message.id === "grok-c4");
    expect(brief.text).toMatch(/<attached-image path="[^"]+" name="brief\.png" \/>/);
    expect(brief.text).toContain("[file not imported: archive.zip");

    // Archived history is still found by search.
    const { hits } = await request(`/api/search?q=${encodeURIComponent("board deck")}`, {}, url);
    expect(hits.some((hit: { threadId: string }) => hit.threadId === day1.threadId)).toBe(true);
    const attachmentsDir = join(fixture.info.dataDir, "attachments");
    expect(readdirSync(attachmentsDir).filter((name) => !name.startsWith("."))).toHaveLength(3);

    // Again: nothing new, no second copy of a file.
    const historyAgain = await apply(backup, { bots: [], skills: [], routines: [], history: true });
    expect(historyAgain.history).toMatchObject({ threads: 0, alreadyImported: 5 });
    expect(readdirSync(attachmentsDir).filter((name) => !name.startsWith("."))).toHaveLength(3);

    // No credential reached the data directory.
    const stored = readTree(fixture.info.dataDir);
    for (const type of ["github-token", "slack-token"] as const) expect(stored).not.toContain(FAKE[type]);
    expect(stored).not.toContain(HISTORY.secret);
  } finally {
    await fixture.close();
    rmSync(backup, { recursive: true, force: true });
    rmSync(empty, { recursive: true, force: true });
  }
}, 120_000);

it("imports Hermes profiles and their MCP servers through the real paths, once", async () => {
  const home = makeHermesFixture();
  const fixture = await launchVerificationServer();
  const url = fixture.info.url;
  const post = (path: string, body: unknown) =>
    request(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }, url);
  try {
    const listed = await request("/api/harness-import/sources", {}, url);
    expect(listed.sources.map((source: { id: string }) => source.id)).toEqual(["hermes", "grokbot", "cli-skills"]);
    await expect(post("/api/harness-import/nope/preview", { path: home })).rejects.toThrow(/\(404\)/);

    const preview = await post("/api/harness-import/hermes/preview", { path: home });
    expect(preview.source).toMatchObject({ kind: "hermes", label: "Hermes" });
    expect(preview.bots.map((bot: { name: string }) => bot.name)).toEqual(["Chibi", "Hermes", "writer"]);
    expect(preview.mcpServers.map((server: { name: string }) => server.name).sort()).toEqual(["docs", "github"]);
    const raw = JSON.stringify(preview);
    for (const value of Object.values(FAKE)) expect(raw).not.toContain(value);

    const mcpBefore = (await request("/api/mcp/servers", {}, url)).servers.length;
    const selection = {
      bots: preview.bots.map((bot: { key: string }) => bot.key),
      skills: ["web-digest"],
      routines: [],
      mcpServers: ["github", "docs"],
    };
    const first = await post("/api/harness-import/hermes/apply", { path: home, selection });
    expect(first.created.bots.map((bot: { name: string }) => bot.name).sort()).toEqual(["Hermes", "writer"]);
    expect(first.created.mcpServers.sort()).toEqual(["docs", "github"]);
    const servers = (await request("/api/mcp/servers", {}, url)).servers;
    expect(servers).toHaveLength(mcpBefore + 2);
    for (const name of ["docs", "github"]) {
      expect(servers.find((server: { name: string }) => server.name === name)).toMatchObject({ enabled: false });
    }
    expect(JSON.stringify(servers)).not.toContain(FAKE["github-token"]);
    const botsAfter = (await request("/api/bots", {}, url)).bots.length;

    const again = await post("/api/harness-import/hermes/apply", { path: home, selection });
    expect(again.created).toEqual({ bots: [], skills: 0, routines: 0, playbooks: 0, memoryFiles: 0, rooms: 0, mcpServers: [] });
    expect(again.alreadyImported.mcpServers.sort()).toEqual(["docs", "github"]);
    expect((await request("/api/mcp/servers", {}, url)).servers).toHaveLength(mcpBefore + 2);
    expect((await request("/api/bots", {}, url)).bots).toHaveLength(botsAfter);
    expect((await post("/api/harness-import/hermes/preview", { path: home })).mcpServers.every((server: { alreadyAdded: string | null }) => server.alreadyAdded)).toBe(true);
  } finally {
    await fixture.close();
    rmSync(home, { recursive: true, force: true });
  }
});
