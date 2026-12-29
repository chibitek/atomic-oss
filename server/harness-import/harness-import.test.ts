import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { parseBotPackage } from "../bot-package.ts";
import { parseArgs } from "./cli.ts";
import { convertHarness, rewriteGrokTools } from "./convert.ts";
import { dedupeSkills } from "./dedupe.ts";
import { GROKBOT_ALLOWLIST, parseGrokCron, readGrokBackup } from "./grokbot.ts";
import { enclosingGitTree, writeReviewFolder } from "./output.ts";
import { DEFAULT_RULES } from "./rules.ts";
import { createSourceReader, type ReaderFs } from "./source-reader.ts";
import { CANARY, FAKE, fakeImportDeps, IDS, makeGrokFixture } from "./test-fixtures.ts";

/** Recorded paths in one spelling, so the allowlists read the same on Windows. */
const posixPath = (path: string) => path.split(sep).join("/");

// The renderer's import preview uses bundler-style (extensionless) imports,
// which the NodeNext server typecheck rejects. Vitest resolves it fine, so
// load it at runtime through a non-literal specifier.
const CLIENT_PREVIEW = "../../src/lib/team-import.ts";
type Preview = { kind: string; chiefOfStaff?: string; members: Array<{ name: string }> };
const loadPreview = async () =>
  ((await import(/* @vite-ignore */ CLIENT_PREVIEW)) as { teamImportPreview: (manifest: unknown) => Preview }).teamImportPreview;

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const fixture = () => {
  const root = makeGrokFixture();
  cleanup.push(root);
  return root;
};
const tempOut = () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-out-"));
  cleanup.push(dir);
  return join(dir, "review");
};

function readTree(dir: string): string {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
    .join("\n");
}

/** Wraps node:fs and records every path the reader touches. */
function recordingFs(): { fs: ReaderFs; paths: string[] } {
  const paths: string[] = [];
  const wrap = <T extends (...args: never[]) => unknown>(fn: T) =>
    ((path: fs.PathLike, ...rest: unknown[]) => {
      paths.push(String(path));
      return (fn as unknown as (...args: unknown[]) => unknown)(path, ...rest);
    }) as unknown as T;
  return {
    paths,
    fs: {
      lstatSync: wrap(fs.lstatSync),
      readdirSync: wrap(fs.readdirSync),
      readFileSync: wrap(fs.readFileSync),
      realpathSync: wrap(fs.realpathSync),
    },
  };
}

const FORBIDDEN = /conversation-blobs\.db|store\.db|audit\.jsonl|audit-outbox|settings\.json|runs\.json|MANIFEST-FULL|\/memory\/(?:index\.sqlite|drafts|log\/(?:raw|2026-09-notes))|\/(?:memoir|voice-calls|channels|attachments|assets)(?:\/|$)|managed-skills\/skills\/[^/]+|managed-skills\/cache/;

describe("Grok Bot source adapter allowlist", () => {
  it("never touches files outside the allowlist", () => {
    const root = fixture();
    const recorder = recordingFs();
    const source = readGrokBackup(root, { fs: recorder.fs });
    const touched = recorder.paths.map((path) => posixPath(relative(root, path)));
    expect(touched.length).toBeGreaterThan(0);
    expect(touched.filter((path) => FORBIDDEN.test(path))).toEqual([]);
    expect(JSON.stringify(source)).not.toContain(CANARY);
    // vendor skills are listed by folder name only
    expect(source.vendorSkills).toEqual(["vendor-shopping"]);
  });

  it("reads a built-in skill's SKILL.md only when asked, and nothing beside it", () => {
    const root = fixture();
    const recorder = recordingFs();
    const source = readGrokBackup(root, { fs: recorder.fs, vendorSkillFiles: true });
    const touched = recorder.paths.map((path) => posixPath(relative(root, path)));
    expect(touched).toContain("agent-data/managed-skills/skills/vendor-shopping/SKILL.md");
    expect(touched.filter((path) => path.startsWith("agent-data/managed-skills/") && !path.endsWith("/SKILL.md") && path !== "agent-data/managed-skills/skills" && path !== "agent-data/managed-skills/skills/vendor-shopping")).toEqual([]);
    expect(source.vendorSkillFiles?.map((skill) => skill.slug)).toEqual(["vendor-shopping"]);
    expect(JSON.stringify(source)).not.toContain(CANARY);
  });

  it("keeps the canary out of every output file", () => {
    const root = fixture();
    const out = tempOut();
    writeReviewFolder(convertHarness(readGrokBackup(root)), { outDir: out, sourceRoot: root, includeDisabled: true });
    expect(readTree(out)).not.toContain(CANARY);
  });

  it("refuses paths that are not allowlisted, traversal and symlinks", () => {
    const root = fixture();
    const reader = createSourceReader(root, GROKBOT_ALLOWLIST);
    expect(() => reader.readText(`agent-data/agents/${IDS.chief}/store.db`)).toThrow(/allowlist/);
    expect(() => reader.readText(`agent-data/agents/${IDS.chief}/memory/index.sqlite`)).toThrow(/allowlist/);
    expect(() => reader.readText(`agent-data/agents/${IDS.chief}/memory/drafts/note.md`)).toThrow(/allowlist/);
    expect(() => reader.list(`agent-data/agents/${IDS.chief}/memory/drafts`, "file")).toThrow(/allowlist/);
    expect(() => reader.readText(`agent-data/agents/${IDS.chief}/../${IDS.chief}/profile.json`)).toThrow(/unsafe/);
    expect(() => reader.list(`agent-data/agents/${IDS.chief}`, "file")).toThrow(/allowlist/);

    const linked = join(root, "agent-data/agents/77777777-7777-4777-8777-777777777777");
    mkdirSync(linked);
    symlinkSync(join(root, `agent-data/agents/${IDS.chief}/store.db`), join(linked, "profile.json"));
    expect(() => reader.readText("agent-data/agents/77777777-7777-4777-8777-777777777777/profile.json")).toThrow(/symbolic link/);
  });
});

describe("conversion", () => {
  const convert = (includeDisabled = false) => convertHarness(readGrokBackup(fixture()), { includeDisabled });

  it("maps the Chief of Staff to Chibi and records engines", () => {
    const { pkg, report } = convert();
    expect(pkg.package.chiefOfStaff).toBe("chibi");
    const chibi = pkg.package.agents.find((agent) => agent.key === "chibi")!;
    expect(chibi).toMatchObject({ name: "Chibi", title: "Chief of Staff", appearance: { color: "orange", mascotBody: "blob" } });
    expect(chibi.soul).toContain("the delegate_bot tool");
    expect(chibi.soul).not.toContain("SendToAgent");
    for (const heading of ["#### One job", "#### Won't do", "#### Voice", "#### Wakes when"]) expect(chibi.description).toContain(heading);
    expect(chibi.description).toContain("Never send email without approval.");
    expect(chibi.description).toContain("Recommended engine:** Atomic Engine");
    const engines = Object.fromEntries(report.bots.map((bot) => [bot.sourceName, bot.engine]));
    expect(engines).toEqual({ "Chief of Staff": "Atomic Engine", Engineering: "Codex or Claude", Research: "Claude" });
    const engineering = report.bots.find((bot) => bot.key === "engineering")!;
    expect(engineering.flags).toEqual(expect.arrayContaining(["box-path", "avatar-color-approximated:violet->purple"]));
  });

  it("converts automations to paused routines with an explicit timezone", () => {
    const { pkg, report } = convert();
    const routines = pkg.package.routines!;
    expect(routines.map((routine) => routine.key).sort()).toEqual(["chibi-weekday-digest", "engineering-nightly-check"]);
    for (const routine of routines) {
      expect(routine.enabledAfterInstall).toBe(false);
      expect(routine.schedule).toMatchObject({ type: "cron", timeZone: "America/New_York" });
    }
    expect(routines.find((routine) => routine.key === "chibi-weekday-digest")!.schedule).toEqual({
      type: "cron", expression: "0 7 * * 1-5", timeZone: "America/New_York",
    });
    expect(report.routines.find((routine) => routine.key === "engineering-nightly-check")!.flags)
      .toContain("untrusted-provenance:review-before-enabling");
    // Slack trigger: nearest portable form is a playbook, flagged
    expect(pkg.package.playbooks!.map((playbook) => playbook.key)).toEqual(["chibi-slack-desk"]);
    expect(report.routines.find((routine) => routine.key === "chibi-slack-desk")!.flags)
      .toContain("slack-trigger-unsupported:converted-to-playbook");
    // disabled automation listed, not converted
    expect(report.dropped).toEqual(expect.arrayContaining([expect.objectContaining({ name: "Old job", reason: expect.stringMatching(/disabled/) })]));
  });

  it("converts disabled automations only when asked, still paused", () => {
    const { pkg } = convert(true);
    const old = pkg.package.routines!.find((routine) => routine.key === "engineering-old-job")!;
    expect(old.enabledAfterInstall).toBe(false);
  });

  it("can hold untrusted routines back entirely", () => {
    const result = convertHarness(readGrokBackup(fixture()), { rules: { ...DEFAULT_RULES, untrustedRoutines: "hold" } });
    expect(result.pkg.package.routines!.map((routine) => routine.key)).toEqual(["chibi-weekday-digest"]);
    expect(result.report.heldBack).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "routine", field: "provenance", findings: ["untrusted-provenance"] }),
    ]));
  });

  it("holds back items with secrets and reports only finding types", () => {
    const { pkg, report, teamMarkdown } = convert();
    expect(pkg.package.agents.map((agent) => agent.name)).not.toContain("Leaky");
    const held = report.heldBack.filter((item) => item.name === "Leaky");
    expect(held).toEqual([expect.objectContaining({ kind: "bot", field: "description", findings: ["email", "github-token"] })]);
    expect(report.heldBack).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "skill", name: "leaky-skill", field: "SKILL.md", findings: ["slack-token"] }),
    ]));
    expect(report.dropped).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "Leaky job", reason: "owner bot held back for review" }),
    ]));
    const everything = JSON.stringify({ pkg, report }) + teamMarkdown;
    for (const value of [FAKE["github-token"], FAKE.email, FAKE["slack-token"]]) expect(everything).not.toContain(value);
  });

  it("drops the empty bot, the room, personal and vendor skills", () => {
    const { report } = convert();
    const dropped = report.dropped.map((item) => `${item.kind}:${item.name}`);
    expect(dropped).toEqual(expect.arrayContaining([
      "bot:New Bot", "room:Chief of Staff, Engineering", "skill:make-it-so-memoir-first-draft", "vendor-skill:vendor-shopping",
    ]));
  });

  it("normalizes skills and rewrites Grok-only tools", () => {
    const { pkg, report, skillFiles } = convert();
    const skill = pkg.package.skills!.entries.find((entry) => entry.name === "fixture-skill")!;
    expect(skill.instructions).toMatch(/^---\nname: fixture-skill\ndescription: "Ship a change: test it, then report."\n---\n/);
    expect(skill.instructions).not.toMatch(/SendToAgent|update_state/);
    expect(pkg.package.agents.find((agent) => agent.key === "engineering")!.skills).toEqual(["fixture-skill"]);
    const skillReport = report.skills.find((entry) => entry.slug === "fixture-skill")!;
    expect(skillReport.flags).toEqual(expect.arrayContaining([
      "grok-tool-rewritten:SendToAgent", "grok-tool-rewritten:update_state", "box-path", "reference-files-not-installed-by-atomic",
    ]));
    expect(skillFiles.find((entry) => entry.slug === "fixture-skill")!.files.map((file) => file.file)).toEqual(["SKILL.md", "PROCESS.md"]);
    // unreferenced skills go to the orchestrator
    expect(pkg.package.agents.find((agent) => agent.key === "chibi")!.skills).toEqual(expect.arrayContaining(["copy-skill"]));
  });

  it("rewrites every configured Grok tool name", () => {
    const { text, flags } = rewriteGrokTools("SendToAgent CreateAgent CloudAgent MessageSubagent update_state", DEFAULT_RULES);
    expect(text).not.toMatch(/SendToAgent|CreateAgent|CloudAgent|MessageSubagent|update_state/);
    expect(flags).toHaveLength(5);
  });

  it("strips a CRON_TZ prefix", () => {
    expect(parseGrokCron("CRON_TZ=America/New_York  0 9  * * 1")).toEqual({ expression: "0 9 * * 1", timeZone: "America/New_York" });
    expect(parseGrokCron("0 9 * * 1")).toEqual({ expression: "0 9 * * 1" });
  });
});

describe("in-app import (secrets as references)", () => {
  const referenced = () => convertHarness(readGrokBackup(fixture()), { secrets: "reference", includeDisabled: true });

  it("keeps items with credentials, replacing each value with an env var name", () => {
    const { pkg, report, skillFiles } = referenced();
    const leaky = pkg.package.agents.find((agent) => agent.name === "Leaky")!;
    expect(leaky.soul).toContain("${GITHUB_TOKEN}");
    expect(report.heldBack).toEqual([]);
    expect(report.secretRefs).toEqual(expect.arrayContaining([
      { kind: "bot", name: "Leaky", path: `agent-data/agents/${IDS.leaky}/profile.json`, field: "description", type: "github-token", envVar: "GITHUB_TOKEN" },
      expect.objectContaining({ kind: "skill", name: "leaky-skill", type: "slack-token", envVar: "SLACK_TOKEN" }),
    ]));
    expect(report.personalDetails).toEqual([expect.objectContaining({ kind: "bot", name: "Leaky", findings: ["email"] })]);
    expect(skillFiles.find((skill) => skill.slug === "leaky-skill")!.files[0]!.content).toContain("${SLACK_TOKEN}");
    const everything = JSON.stringify({ pkg, report, skillFiles });
    for (const type of ["github-token", "slack-token"] as const) expect(everything).not.toContain(FAKE[type]);
    // disabled automations are converted (still paused), for the person to tick
    expect(pkg.package.routines!.find((routine) => routine.key === "engineering-old-job")!.enabledAfterInstall).toBe(false);
    expect(report.bots.find((bot) => bot.name === "Leaky")!.sourceId).toBe(IDS.leaky);
  });

  it("still holds an item back when its name carries a finding", () => {
    const root = fixture();
    const path = join(root, `agent-data/agents/${IDS.research}/profile.json`);
    const profile = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...profile, name: `Research ${FAKE["aws-access-key"]}` }));
    const { report } = convertHarness(readGrokBackup(root), { secrets: "reference" });
    expect(report.heldBack).toEqual([expect.objectContaining({ kind: "bot", field: "name", findings: ["aws-access-key"] })]);
    expect(report.heldBack[0]!.name).toBeUndefined();
  });

  it("previews names and masked findings only", async () => {
    const { buildPreview } = await import("./apply.ts");
    const root = fixture();
    const result = convertHarness(readGrokBackup(root), { secrets: "reference", includeDisabled: true });
    const preview = buildPreview(result, root, fakeImportDeps());
    const raw = JSON.stringify(preview);
    for (const value of Object.values(FAKE)) expect(raw).not.toContain(value);
    expect(raw).not.toContain("You coordinate the fleet");
    expect(preview.secrets.map((secret) => secret.masked)).toEqual(expect.arrayContaining(["gh••••••••", "xox••••••••"]));
    expect(preview.counts).toMatchObject({ bots: 4, secrets: 2 });
  });
});

describe("skill dedupe", () => {
  it("merges exact duplicates and flags near-duplicates without merging", () => {
    const { report, pkg } = convertHarness(readGrokBackup(fixture()));
    expect(report.mergedSkills).toEqual([{ slug: "copy-skill-2", mergedInto: "copy-skill" }]);
    expect(pkg.package.skills!.entries.map((entry) => entry.name)).not.toContain("copy-skill-2");
    expect(report.nearDuplicateSkills).toEqual([
      expect.objectContaining({ a: "incident-open-kit", b: "open-a-client-incident", reason: "configured" }),
    ]);
    const slugs = report.skills.map((skill) => skill.slug);
    expect(slugs).toEqual(expect.arrayContaining(["incident-open-kit", "open-a-client-incident"]));
  });

  it("flags skills whose text is similar", () => {
    const file = (content: string) => [{ file: "SKILL.md", sourcePath: "x", content }];
    const result = dedupeSkills(
      [
        { slug: "alpha", sourcePath: "a", files: file("open the incident notify the owner and track the ticket today") },
        { slug: "beta", sourcePath: "b", files: file("open the incident notify the owner and track the ticket now") },
      ],
      { nearDuplicatePairs: [], nearDuplicateThreshold: 0.6 },
    );
    expect(result.kept).toHaveLength(2);
    expect(result.nearDuplicates).toEqual([expect.objectContaining({ a: "alpha", b: "beta", reason: "similar" })]);
  });
});

describe("review folder", () => {
  it("writes a team.md that passes the real team-file parsers", async () => {
    const root = fixture();
    const out = tempOut();
    const written = writeReviewFolder(convertHarness(readGrokBackup(root)), { outDir: out, sourceRoot: root, includeDisabled: false });
    expect(written.files).toEqual(expect.arrayContaining(["team.md", "REPORT.md", "manifest.json", "skills/fixture-skill/SKILL.md"]));

    const markdown = readFileSync(join(out, "team.md"), "utf8");
    const parsed = parseBotPackage(markdown);
    expect(parsed.package.chiefOfStaff).toBe("chibi");
    expect(parsed.package.routines!.every((routine) => routine.enabledAfterInstall === false)).toBe(true);
    const preview = (await loadPreview())(markdown);
    expect(preview).toMatchObject({ kind: "package", chiefOfStaff: "Chibi" });
    expect(preview.members.map((member) => member.name)).toEqual(["Chibi", "Engineering", "Research"]);

    const report = readFileSync(join(out, "REPORT.md"), "utf8");
    expect(report).toContain("## Held back for review");
    expect(report).toContain("github-token");
    const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
    expect(manifest).toMatchObject({ format: "atomic.harness-import", counts: { botsConverted: 3 } });

    const tree = readTree(out);
    for (const value of Object.values(FAKE)) expect(tree).not.toContain(value);
  });

  it("refuses to write inside a git working tree", () => {
    const root = fixture();
    const repo = mkdtempSync(join(tmpdir(), "harness-repo-"));
    cleanup.push(repo);
    mkdirSync(join(repo, ".git"));
    const out = join(repo, "nested", "review");
    expect(enclosingGitTree(out)).toBe(repo);
    expect(() => writeReviewFolder(convertHarness(readGrokBackup(root)), { outDir: out, sourceRoot: root, includeDisabled: false }))
      .toThrow(/git working tree/);
    expect(fs.existsSync(join(repo, "nested"))).toBe(false);
  });

  it("refuses the source backup and a non-empty unrelated folder", () => {
    const root = fixture();
    const result = convertHarness(readGrokBackup(root));
    expect(() => writeReviewFolder(result, { outDir: join(root, "out"), sourceRoot: root, includeDisabled: false })).toThrow(/source backup/);
    const busy = tempOut();
    mkdirSync(busy);
    writeFileSync(join(busy, "notes.txt"), "keep");
    expect(() => writeReviewFolder(result, { outDir: busy, sourceRoot: root, includeDisabled: false })).toThrow(/not empty/);
    // a previous review folder may be replaced
    const previous = tempOut();
    writeReviewFolder(result, { outDir: previous, sourceRoot: root, includeDisabled: false });
    expect(() => writeReviewFolder(result, { outDir: previous, sourceRoot: root, includeDisabled: false })).not.toThrow();
  });

  it("aborts the write when the final scan finds anything", () => {
    const root = fixture();
    const result = convertHarness(readGrokBackup(root));
    result.teamMarkdown += `\n${FAKE["aws-access-key"]}\n`;
    const out = tempOut();
    expect(() => writeReviewFolder(result, { outDir: out, sourceRoot: root, includeDisabled: false })).toThrow(/Aborted before writing/);
    expect(fs.existsSync(out)).toBe(false);
  });
});

describe("CLI arguments", () => {
  it("parses the supported form and rejects others", () => {
    expect(parseArgs(["grokbot", "/b", "--out", "/o", "--include-disabled"])).toEqual({
      source: "grokbot", backupDir: "/b", outDir: "/o", includeDisabled: true,
    });
    expect(() => parseArgs(["other", "/b", "--out", "/o"])).toThrow(/available: hermes, grokbot/);
    expect(() => parseArgs(["grokbot", "/b"])).toThrow(/Usage/);
    expect(() => parseArgs(["grokbot", "/b", "--out", "/o", "--force"])).toThrow(/Unknown option/);
  });
});
