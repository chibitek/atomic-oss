import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { applyImport, buildPreview, convertForApp, parseSelection, skillWithReferences } from "./apply.ts";
import { MEMORY_INDEX_BUDGET, MEMORY_PART_BYTES, memoryLayout, PROFILE_TOPIC, splitByBytes } from "./memory.ts";
import { FAKE, fakeImportDeps, makeGrokFixture } from "./test-fixtures.ts";

const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const lines = (text: string) => text.replace(/\n$/, "").split("\n").length;

describe("memory layout", () => {
  it("puts a short profile in MEMORY.md and logs and topics in topic files", () => {
    const out = memoryLayout([
      { file: "profile.md", content: "# Notes\n\nShort." },
      { file: "client-context.md", content: "# Clients\n" },
      { file: "log/2026-09.md", content: "- 09:00 did a thing\n" },
    ]);
    expect(out.map((file) => file.path)).toEqual(["MEMORY.md", "memory/client-context.md", "memory/grokbot-log-2026-09.md"]);
    expect(out[0]!.content).toContain("Imported from Grok Bot.");
    expect(out[0]!.content).toContain("Short.\n");
  });

  it("keeps a long profile whole in a topic file and its opening in MEMORY.md", () => {
    const profile = Array.from({ length: 500 }, (_, i) => `- note ${i + 1}`).join("\n");
    const out = memoryLayout([{ file: "profile.md", content: profile }]);
    const index = out.find((file) => file.path === "MEMORY.md")!;
    expect(lines(index.content)).toBeLessThanOrEqual(MEMORY_INDEX_BUDGET.lines);
    expect(bytes(index.content)).toBeLessThanOrEqual(MEMORY_INDEX_BUDGET.bytes);
    expect(index.content).toContain(PROFILE_TOPIC);
    expect(index.content).toContain("- note 1\n");
    expect(out.find((file) => file.path === PROFILE_TOPIC)!.content).toContain("- note 500");
  });

  it("splits a month that outgrows the file cap into parts", () => {
    const line = `- ${"x".repeat(1000)}\n`;
    const out = memoryLayout([{ file: "log/2026-08.md", content: line.repeat(600) }]);
    expect(out.map((file) => file.path)).toEqual([
      "memory/grokbot-log-2026-08.md",
      "memory/grokbot-log-2026-08-part-2.md",
      "memory/grokbot-log-2026-08-part-3.md",
    ]);
    expect(out.every((file) => bytes(file.content) <= MEMORY_PART_BYTES)).toBe(true);
    expect(out.map((file) => file.content).join("")).toBe(line.repeat(600));
  });

  it("cuts a single line longer than the cap", () => {
    const parts = splitByBytes("é".repeat(100), 51);
    expect(parts.every((part) => bytes(part) <= 51)).toBe(true);
    expect(parts.join("")).toBe("é".repeat(100));
  });
});

describe("skill reference files", () => {
  it("travel inside SKILL.md, unless that would make it too large", () => {
    const bundled = skillWithReferences([{ file: "SKILL.md", content: "---\nname: a\ndescription: b\n---\n\nRead PROCESS.md." }, { file: "PROCESS.md", content: "# Process\n\nStep one." }]);
    expect(bundled!.content).toContain("## Reference file: PROCESS.md\n\n# Process\n\nStep one.");
    expect(bundled!.referencesLeft).toEqual([]);
    const huge = skillWithReferences([{ file: "SKILL.md", content: "x" }, { file: "BIG.md", content: "y".repeat(300 * 1024) }]);
    expect(huge).toEqual({ content: "x", referencesLeft: ["BIG.md"] });
  });
});

describe("in-app import memory", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  const converted = () => {
    const root = makeGrokFixture();
    roots.push(root);
    return { root, result: convertForApp(root) };
  };

  function fakeDeps(existing: Set<string> = new Set()) {
    const writes = new Map<string, string>();
    const skills = new Map<string, string>();
    const deps = fakeImportDeps({
      installSkill: (botId, source, files) => {
        skills.set(`${botId}:${source}`, files[0]!.content);
        return { name: source };
      },
      memoryIsEmpty: (botId, path) => !existing.has(`${botId}:${path}`),
      writeMemory: (botId, path, text) => writes.set(`${botId}:${path}`, text),
    });
    return { deps, writes, skills };
  }

  it("converts memory with credentials as references, and counts memory as skill use", () => {
    const { root, result } = converted();
    const leaky = result.report.bots.find((bot) => bot.sourceName === "Leaky")!;
    const leakyMemory = result.memory.find((entry) => entry.botKey === leaky.key)!.files;
    expect(leakyMemory[0]!.content).toContain("${GITHUB_TOKEN}");
    expect(JSON.stringify(result.memory)).not.toContain(FAKE["github-token"]);
    expect(result.report.secretRefs).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "memory", name: "Leaky", field: "memory/profile.md" })]));
    const incident = result.report.skills.find((skill) => skill.slug === "open-a-client-incident")!;
    expect(incident.referencedBy).toContain("Research");

    const preview = buildPreview(result, root, fakeDeps().deps);
    expect(preview.counts.memoryBots).toBe(3);
    expect(preview.bots.find((bot) => bot.sourceName === "Leaky")).toMatchObject({ secrets: 2, memory: { files: 1 } });
    expect(JSON.stringify(preview)).not.toContain("Erick prefers short updates");
  });

  it("writes each bot's memory, skips files it already has, and bundles reference files", async () => {
    const { result } = converted();
    const { deps, writes, skills } = fakeDeps(new Set(["bot-1:memory/client-context.md"]));
    const bots = result.report.bots.map((bot) => bot.key);
    const out = await applyImport(result, { bots, skills: ["fixture-skill"], routines: [] }, deps);
    expect(writes.get("bot-1:MEMORY.md")).toContain("Erick prefers short updates.");
    expect(writes.get("bot-1:memory/grokbot-log-2026-09.md")).toContain("incident-open-kit");
    expect(writes.has("bot-1:memory/client-context.md")).toBe(false);
    const research = [...writes.keys()].filter((key) => key.endsWith(PROFILE_TOPIC));
    expect(research).toHaveLength(1);
    expect(out.created.memoryFiles).toBe(writes.size);
    expect(out.alreadyImported.memoryFiles).toBe(1);
    expect(out.needsAttention.envVars).toEqual(expect.arrayContaining([expect.objectContaining({ envVar: "GITHUB_TOKEN" })]));
    expect([...skills.values()][0]).toContain("## Reference file: PROCESS.md");
  });

  it("leaves memory behind when the person turns it off", async () => {
    const { result } = converted();
    const { deps, writes } = fakeDeps();
    const selection = parseSelection({ selection: { bots: result.report.bots.map((bot) => bot.key), memory: false } });
    expect(selection.ok).toBe(true);
    if (!selection.ok) return;
    const out = await applyImport(result, selection.selection, deps);
    expect(writes.size).toBe(0);
    expect(out.created.memoryFiles).toBe(0);
    expect(parseSelection({ selection: { bots: ["a"], memory: "yes" } }).ok).toBe(false);
  });
});
