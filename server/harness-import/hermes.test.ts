import * as fs from "node:fs";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { HERMES_CONFIG_MODEL_ID } from "../drivers/acp/hermes.ts";
import type { BotRecord } from "../store.ts";
import { convertSourceForApp, HERMES_ADAPTER } from "./adapters.ts";
import { applyImport, buildPreview, parseSelection, sourceEngineId } from "./apply.ts";
import { parseArgs, runImport } from "./cli.ts";
import type { EngineCandidate } from "./engine-policy.ts";
import { HERMES_CONFIG_MODEL, readHermesHome, splitHermesMemory } from "./hermes.ts";
import { HERMES_HISTORY, HERMES_HISTORY_PROJECT } from "./hermes-history.ts";
import { applyHistory, previewHistory } from "./history.ts";
import { createSecretReferencer } from "./secrets.ts";
import type { ReaderFs } from "./source-reader.ts";
import { CANARY, FAKE, fakeHistoryDeps, fakeImportDeps, makeHermesFixture } from "./test-fixtures.ts";

/** Recorded paths in one spelling, so the allowlists read the same on Windows. */
const posixPath = (path: string) => path.split(sep).join("/");

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const fixture = () => {
  const root = makeHermesFixture();
  cleanup.push(root);
  return root;
};

const HERMES: EngineCandidate = {
  instanceId: "hermes",
  driverKind: "hermesAgent",
  displayName: "Hermes",
  snapshot: { state: "available", authenticated: true },
  models: { default: HERMES_CONFIG_MODEL, options: [{ id: HERMES_CONFIG_MODEL, label: "Hermes" }] },
};

/** Values planted in the fixture that must never come out. */
const PLANTED = [FAKE["github-token"], FAKE["slack-token"], FAKE["openai-style-key"], FAKE["anthropic-key"], CANARY];

function recordingFs(): { fs: ReaderFs; paths: string[] } {
  const paths: string[] = [];
  const wrap = <T extends (...args: never[]) => unknown>(fn: T) =>
    ((path: fs.PathLike, ...rest: unknown[]) => {
      paths.push(String(path));
      return (fn as unknown as (...args: unknown[]) => unknown)(path, ...rest);
    }) as unknown as T;
  return { paths, fs: { lstatSync: wrap(fs.lstatSync), readdirSync: wrap(fs.readdirSync), readFileSync: wrap(fs.readFileSync), realpathSync: wrap(fs.realpathSync) } };
}

describe("Hermes adapter", () => {
  it("maps each profile to a bot with its instructions, engine and notes", () => {
    const root = fixture();
    const source = readHermesHome(root);
    expect(source.kind).toBe("hermes");
    expect(source.bots.map((bot) => bot.name)).toEqual(["Hermes", "chief-of-staff", "writer"]);
    expect(source.orchestratorSourceId).toBe("chief-of-staff");

    const hermes = source.bots[0]!;
    expect(hermes.title).toBe("General assistant for the operator.");
    expect(hermes.persona).toContain("You are Hermes");
    expect(hermes.persona).toContain("Check the calendar");
    expect(hermes.persona).toContain("Keep the open desk list short.");
    expect(hermes.persona).toContain("Personality (concise): Answer in as few words as possible.");
    expect(hermes.persona).not.toContain("prefers mornings");
    expect(hermes.engine).toMatchObject({ driverKind: "hermesAgent", environment: { HERMES_HOME: root }, model: HERMES_CONFIG_MODEL });
    expect(source.bots[2]!.engine?.environment).toEqual({ HERMES_HOME: join(root, "profiles/writer") });

    const notes = hermes.notes!.join("\n");
    expect(notes).toMatch(/Reconnect Telegram in Atomic: it was connected in Hermes \(TELEGRAM_BOT_TOKEN\)/);
    expect(notes).toMatch(/approvals were "smart"/);
    expect(notes).toMatch(/always allowed 1 command pattern \("delete in root path"\)/);
    expect(notes).toMatch(/"nexus" memory provider/);
    expect(source.bots[1]!.notes ?? []).toEqual([]);
    expect(source.bots[2]!.notes ?? []).toEqual([]);
  });

  it("uses the model id the Hermes driver reads as the profile's own model", () => {
    expect(HERMES_CONFIG_MODEL).toBe(HERMES_CONFIG_MODEL_ID);
  });

  it("splits Hermes memory on § lines into the bot's notes", () => {
    expect(splitHermesMemory("one\n§\ntwo\n  §  \nthree")).toEqual(["one", "two", "three"]);
    const result = convertSourceForApp(HERMES_ADAPTER, fixture());
    const key = result.report.bots.find((bot) => bot.sourceName === "Hermes")!.key;
    const memory = result.memory.find((entry) => entry.botKey === key)!.files;
    expect(memory.map((file) => file.path)).toEqual(["MEMORY.md"]);
    expect(memory[0]!.content).toContain("Imported from Hermes.");
    expect(memory[0]!.content).toContain("## Notes\n\nThe operator prefers mornings.\n\nProject Atlas ships in October.");
    expect(memory[0]!.content).toContain("## About the person\n\nName: Sam.\n\nLikes short answers.");
    expect(memory[0]!.content).not.toContain("§");
  });

  it("keeps one skill per content, owned by the profiles that had it, with references and scripts", () => {
    const source = readHermesHome(fixture());
    const digest = source.skills.find((skill) => skill.slug === "web-digest")!;
    expect(digest.ownerSourceIds).toEqual(["default", "chief-of-staff"]);
    expect(digest.files.map((file) => file.file)).toEqual(["SKILL.md", "references/guide.md", "scripts/run.py"]);
    expect(source.skills.find((skill) => skill.slug === "web-digest-writer")?.ownerSourceIds).toEqual(["writer"]);
    expect(source.vendorSkills).toEqual(["stock-skill"]);
    expect(source.skills.some((skill) => skill.slug === "stock-skill")).toBe(false);

    const result = convertSourceForApp(HERMES_ADAPTER, fixture());
    const skill = result.report.skills.find((entry) => entry.slug === "web-digest")!;
    expect(skill.ownerKeys).toHaveLength(2);
    expect(result.report.skills.find((entry) => entry.slug === "stock-skill")?.offered).toMatch(/^Built-in Hermes skill/);
  });

  it("turns cron jobs into paused routines and flags deliveries Atomic cannot make", () => {
    const result = convertSourceForApp(HERMES_ADAPTER, fixture());
    const routines = result.pkg.package.routines ?? [];
    const digest = routines.find((routine) => routine.name === "Morning digest")!;
    expect(digest.schedule).toMatchObject({ type: "cron", expression: "0 8 * * 1-5", timeZone: "America/Chicago" });
    expect(digest.enabledAfterInstall).toBe(false);
    expect(digest.prompt).toContain("Use these skills for this job: web-digest.");
    expect(digest.prompt).toContain("In Hermes, this job delivered its result to: Slack C0123.");
    const sweep = routines.find((routine) => routine.name === "Bug sweep")!;
    expect(sweep.schedule).toEqual({ type: "interval", everyMinutes: 240, anchorAt: Date.parse("2026-09-01T12:00:00Z") });
    expect(result.report.routines.find((routine) => routine.name === "Bug sweep")!.flags).toEqual(
      expect.arrayContaining(["disabled-in-source", "delivery-not-carried:discord"]),
    );
    expect(routines.find((routine) => routine.name === "Weekly review")!.schedule).toMatchObject({ type: "cron", expression: "0 9 * * 1" });
    expect(result.report.dropped).toContainEqual(expect.objectContaining({ kind: "routine", name: "Odd cadence", reason: "interval of 2000 minutes has no Atomic equivalent" }));
  });

  it("replaces MCP server credentials with ${ENV} references and never copies a secret", () => {
    const result = convertSourceForApp(HERMES_ADAPTER, fixture());
    const github = result.report.mcpServers.find((server) => server.name === "github")!;
    expect(github.spec).toEqual({ command: "npx", args: ["-y", "@example/github-mcp"], env: { GITHUB_TOKEN: "${GITHUB_TOKEN}", LOG_LEVEL: "info" } });
    expect(github.botKeys).toHaveLength(1);
    expect(result.report.mcpServers.find((server) => server.name === "docs")).toMatchObject({ enabledInSource: false });
    expect(result.report.secretRefs).toContainEqual(expect.objectContaining({ kind: "mcp-server", name: "github", envVar: "GITHUB_TOKEN" }));
    const everything = JSON.stringify(result);
    for (const value of PLANTED) expect(everything).not.toContain(value);
  });

  it("never opens credentials, tokens, pairing, logs or session dumps", () => {
    const root = fixture();
    const recorder = recordingFs();
    readHermesHome(root, { fs: recorder.fs, vendorSkillFiles: true });
    const touched = recorder.paths.map((path) => posixPath(path.slice(root.length)));
    expect(touched.filter((path) => /auth\.json|mcp-tokens|pairing|logs|sessions|request_dump|state\.db/.test(path))).toEqual([]);
    expect(touched).toContain("/.env");
  });
});

type Bot = Partial<BotRecord> & Pick<BotRecord, "id" | "name">;

function workspace() {
  const bots: Bot[] = [{ id: "chibi-hq", name: "Chibi", chiefOfStaff: true, builtin: "chibi", soul: "You are Chibi." }];
  const created: Array<{ name: string; modelSelection: unknown }> = [];
  const instances: Array<{ idBase: string; environment: Record<string, string> }> = [];
  const added: Record<string, unknown> = {};
  let n = 0;
  const deps = fakeImportDeps({
    bots: () => bots as BotRecord[],
    createBot: (profile) => {
      const bot = { id: `bot-${++n}`, name: profile.name ?? "" };
      bots.push(bot);
      created.push({ name: bot.name, modelSelection: profile.modelSelection });
      return bot;
    },
    patchBot: (id, patch) => Object.assign(bots.find((bot) => bot.id === id)!, patch),
    engines: async () => [HERMES],
    mcpServers: () => ({ ...added }),
    addMcpServers: (servers) => Object.assign(added, servers),
    ensureEngineInstance: async (spec) => {
      instances.push({ idBase: spec.idBase, environment: spec.environment });
      return { instanceId: spec.idBase, created: true };
    },
  });
  return { bots, deps, created, instances, added };
}

describe("Hermes in-app import", () => {
  it("keeps each profile on Hermes pointed at its own profile, merges chief-of-staff into Chibi and adds MCP servers off", async () => {
    const root = fixture();
    const result = convertSourceForApp(HERMES_ADAPTER, root);
    const { bots, deps, created, instances, added } = workspace();
    const preview = buildPreview(result, root, deps, [HERMES]);
    const writer = preview.bots.find((bot) => bot.name === "writer")!;
    expect(writer).toMatchObject({ engine: "Hermes (writer profile)", engineId: sourceEngineId(writer.key) });
    expect(preview.bots.find((bot) => bot.chiefOfStaff)).toMatchObject({ name: "Chibi", mergesInto: "Chibi" });
    expect(preview.mcpServers.find((server) => server.name === "github")).toMatchObject({ envVars: ["GITHUB_TOKEN"], alreadyAdded: null });
    expect(preview.source).toMatchObject({ kind: "hermes", label: "Hermes" });

    const parsed = parseSelection({ selection: {
      bots: preview.bots.map((bot) => bot.key),
      skills: ["web-digest"],
      routines: [],
      mcpServers: ["github"],
    } });
    expect(parsed.ok).toBe(true);
    const out = await applyImport(result, (parsed as { ok: true; selection: Parameters<typeof applyImport>[1] }).selection, deps);

    expect(out.mergedChief).toBe("Chibi");
    expect(bots.find((bot) => bot.id === "chibi-hq")!.soul).toMatch(/## From Hermes\n\nBrought over from Hermes's Chief of Staff \(hermes:chief-of-staff\)\./);
    expect(instances).toEqual([
      { idBase: "hermes-hermes", environment: { HERMES_HOME: root } },
      { idBase: "hermes-writer", environment: { HERMES_HOME: join(root, "profiles/writer") } },
    ]);
    expect(created.find((bot) => bot.name === "writer")!.modelSelection).toEqual({ instanceId: "hermes-writer", model: HERMES_CONFIG_MODEL });
    expect(Object.keys(added)).toEqual(["github"]);
    expect(added.github).toMatchObject({ enabled: false, env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" } });
    expect(out.created.mcpServers).toEqual(["github"]);
    const hermesBot = bots.find((bot) => bot.name === "Hermes")!;
    expect(hermesBot.mcpServers).toContain("github");
    expect(hermesBot.installedPackage).toMatchObject({ id: "hermes-fleet-import", sourceRef: "hermes:default" });
    expect(out.needsAttention.envVars).toContainEqual({ envVar: "GITHUB_TOKEN", type: "secret-assignment", usedBy: ["github"] });
    expect(out.needsAttention.notes.join("\n")).toMatch(/^Hermes: Reconnect Telegram/m);

    const again = await applyImport(result, { bots: preview.bots.map((bot) => bot.key), skills: [], routines: [], mcpServers: ["github"] }, deps);
    expect(again.created.bots).toEqual([]);
    expect(again.alreadyImported.mcpServers).toEqual(["github"]);
  });
});

describe("Hermes conversation history", () => {
  it("reads only recent person sessions, drops compacted and inactive rows, and replaces secrets", () => {
    const root = fixture();
    const planned = HERMES_HISTORY.plan(root, "default", { referencer: createSecretReferencer(), timeZone: "America/New_York" });
    expect(planned.unreadable).toBe(false);
    const plan = planned.plan!;
    expect(plan.threads.map((thread) => thread.title.replace(/^\d{4}-\d{2}-\d{2}: /, ""))).toEqual(["Draft the launch note.", "Plan the week"]);
    const week = plan.threads[1]!.messages;
    expect(week.map((message) => message.role)).toEqual(["user", "bot"]);
    expect(week[0]!.body).toContain("${ANTHROPIC_API_KEY}");
    expect(JSON.stringify(plan)).not.toContain(FAKE["anthropic-key"]);
    expect(JSON.stringify(plan)).not.toMatch(/Old summary|Rewound|calendar output|Scheduled run|Sub task|Old chat/);
    expect(plan.secretRefs).toEqual([{ type: "anthropic-key", envVar: "ANTHROPIC_API_KEY" }]);

    const writer = HERMES_HISTORY.plan(root, "writer", { referencer: createSecretReferencer(), timeZone: "America/New_York" });
    expect(writer.plan!.threads).toHaveLength(1);
    expect(HERMES_HISTORY.plan(root, "chief-of-staff", { referencer: createSecretReferencer(), timeZone: "America/New_York" }))
      .toEqual({ plan: null, unreadable: false });
  });

  it("imports each session as one archived thread in the Hermes history project", async () => {
    const root = fixture();
    const result = convertSourceForApp(HERMES_ADAPTER, root);
    const hermesKey = result.report.bots.find((bot) => bot.sourceName === "Hermes")!.key;
    const bots = [{ id: "bot-h", name: "Hermes", section: "Hermes Profiles", playbooks: [], installedPackage: { id: "hermes-fleet-import", name: "Hermes Profiles", release: "1.0.0", requiredApps: [], sourceRef: "hermes:default" } }];
    const { deps, state } = fakeHistoryDeps();
    const preview = previewHistory(root, result, { ...deps, bots: () => bots }, { requested: false, source: HERMES_HISTORY });
    expect(preview.available).toBe(2);
    const out = await applyHistory(root, result, { ...deps, bots: () => bots }, { source: HERMES_HISTORY });
    expect(out).toMatchObject({ threads: 2, messages: 4, botIds: ["bot-h"] });
    expect(state.projects.get("bot-h")).toEqual([{ id: expect.any(String), name: HERMES_HISTORY_PROJECT }]);
    expect([...state.threads.values()].every((thread) => thread.archived)).toBe(true);
    expect([...state.receipts.keys()]).toEqual(["hermes:default:session:s-api:0", "hermes:default:session:s-cli:0"]);
    const again = await applyHistory(root, result, { ...deps, bots: () => bots }, { source: HERMES_HISTORY });
    expect(again).toMatchObject({ threads: 0, alreadyImported: 2 });
    expect(hermesKey).toBeTruthy();
  });
});

describe("Hermes review folder", () => {
  it("writes the review folder from the CLI without any secret value", () => {
    const root = fixture();
    const dir = mkdtempSync(join(tmpdir(), "hermes-review-"));
    cleanup.push(dir);
    const out = join(dir, "review");
    const lines: string[] = [];
    runImport(parseArgs(["hermes", root, "--out", out, "--include-disabled"]), (line) => lines.push(line));
    expect(lines[1]).toMatch(/bots 3, routines 3 \(paused\).*MCP servers 2/);
    const servers = JSON.parse(readFileSync(join(out, "mcp-servers.json"), "utf8"));
    expect(servers.mcpServers.github).toEqual({ command: "npx", args: ["-y", "@example/github-mcp"], env: { GITHUB_TOKEN: "${GITHUB_TOKEN}", LOG_LEVEL: "info" }, enabled: false });
    const report = readFileSync(join(out, "REPORT.md"), "utf8");
    expect(report).toContain("Reconnect Telegram in Atomic");
    const tree = readdirSync(out, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
      .join("\n");
    for (const value of PLANTED) expect(tree).not.toContain(value);
  });
});
