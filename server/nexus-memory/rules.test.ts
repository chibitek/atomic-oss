import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseSettings } from "../routes/nexus-memory.ts";
import { buildSessionOutcome, extractLinks, extractNextSteps, promptText } from "./outcome.ts";
import { classifyBotFile, containsSecret, hipaaModeOn, scopeForBot, surfaceForRequest } from "./policy.ts";
import { formatNexusFile, formatNexusRecall } from "./tool-text.ts";
import { attachmentPaths, isInside, toolFilePaths } from "./turn-files.ts";

describe("outcome", () => {
  it("is deterministic and carries asked, reported work, decisions, next steps and links", () => {
    const input = {
      botName: "Chibi",
      prompt: "Fix the login loop\n\n<attached-image path=\"/x/a.png\" name=\"a.png\" />",
      reply: "Fixed it in https://github.com/example/app/pull/2612. Tracked in https://mochii.example.invalid/tasks?task=343d861b.\n\n**Next steps:**\n1. Deploy to staging\n2. Tell the reviewer\n\nWe decided to keep the 24h JWT.",
      ok: true,
      tools: ["Edit", "Bash"],
      files: ["src/auth.ts"],
    };
    const a = buildSessionOutcome(input);
    expect(buildSessionOutcome(input)).toEqual(a);
    expect(a.title).toBe("Chibi: Fix the login loop");
    expect(a.what).toBe("Asked: Fix the login loop");
    expect(a.next_steps).toBe("Deploy to staging\nTell the reviewer");
    expect(a.decisions).toEqual(["We decided to keep the 24h JWT."]);
    expect(a.links.map((l) => l.kind)).toEqual(["pull_request", "mochii_task"]);
    expect(a.result).toContain("Files: src/auth.ts.");
    expect(a.result.startsWith("Bot reported: Fixed it in https://github.com/example/app/pull/2612.")).toBe(true);
    expect(a.content.length).toBeLessThanOrEqual(4_000);
  });

  it("says when a turn did not finish", () => {
    const out = buildSessionOutcome({ botName: "Sample Bot", prompt: "", reply: "", ok: false, stopReason: "usage limit", tools: [], files: [] });
    expect(out.result).toBe("Turn did not finish (usage limit).");
    expect(out.tags).toContain("not-finished");
    expect(out.what).toContain("no text");
    const claimed = buildSessionOutcome({ botName: "Sample Bot", prompt: "Finish", reply: "Completed and verified.", ok: false, tools: [], files: [] });
    expect(claimed.result).toMatch(/^Turn did not finish/);
    expect(claimed.tags).not.toContain("turn-settled");
  });

  it("keeps successful tool references without treating a settled turn or bot claim as verification", () => {
    const out = buildSessionOutcome({
      botName: "Sample Bot", prompt: "Plan it", reply: "Everything is complete and verified.", ok: true, tools: [], files: [],
      toolResults: [
        { name: "mochii", ok: true, output: 'https://mochii.example.invalid/projects/sample?taskId=task-1 https://mochii.example.invalid/projects/sample https://example.test/output.pdf' },
        { name: "failed", ok: false, output: "https://example.test/failed" },
        { name: "pending", output: "https://example.test/pending" },
      ],
    });
    expect(out.links.map((link) => link.kind)).toEqual(["mochii_task", "mochii_project", "link"]);
    expect(out.links.every((link) => link.source === "tool result")).toBe(true);
    expect(out.content).toContain("[mochii_project; tool result]");
    expect(out.content).not.toMatch(/example.test\/(?:failed|pending)/);
    expect(out.content).toContain("Project completion and output verification are not established");
    expect(out.result).toBe("Bot reported: Everything is complete and verified.");
    expect(out.tags).toContain("turn-settled");
    expect(out.tags).not.toContain("done");
  });

  it("prioritizes task references, preserves them within the receipt budget, and rejects credential URLs", () => {
    const task = "https://mochii.example.invalid/projects/sample?taskId=task-1";
    const generic = Array.from({ length: 12 }, (_, i) => `https://example.test/${i}`).join(" ");
    const out = buildSessionOutcome({
      botName: "Sample Bot", prompt: "x".repeat(1000), reply: ("Decision: " + "x".repeat(240) + "\n").repeat(6),
      ok: true, tools: [], files: [], toolResults: [{ name: "mochii", ok: true, output: `${generic} ${task}` }],
    });
    expect(out.links[0]).toMatchObject({ kind: "mochii_task", url: task });
    expect(out.links).toHaveLength(10);
    expect(out.content).toContain(task);
    expect(out.content.length).toBeLessThanOrEqual(4000);
    expect(extractLinks("https://user:password@example.test/file")).toEqual([]);
    expect(extractLinks("https://mochii.example.invalid.evil.test/tasks/1 https://other.test/?taskId=1").every((link) => link.kind === "link")).toBe(true);
  });

  it.each([
    "?X-Amz-Signature=fictional-secret&X-Amz-Credential=fictional-key",
    "?X-Goog-Signature=fictional-secret", "?sig=fictional-secret", "?Signature=fictional-secret",
    "?access_token=fictional-secret", "?api_key=fictional-secret", "?AWSAccessKeyId=fictional-secret",
    "?%54oKeN=fictional-secret", "?%2574oken=fictional-secret", "#access_token=fictional-secret",
    "#route?%53IG=fictional-secret", "#authorization=fictional-secret", "?Policy=fictional-secret",
  ])("omits capability URLs from all reference sources and receipt text: %s", (suffix) => {
    const url = `https://example.test/report.pdf${suffix}`;
    expect(extractLinks(url)).toEqual([]);
    for (const source of ["prompt", "reply", "tool"] as const) {
      const out = buildSessionOutcome({ botName: "Sample", prompt: source === "prompt" ? url : "Plan",
        reply: source === "reply" ? `Decision: ${url}\nNext: ${url}` : "Ready", ok: true, tools: [], files: [],
        toolResults: source === "tool" ? [{ name: "output", ok: true, output: url }] : [],
      });
      expect(JSON.stringify(out)).not.toContain("fictional-secret");
      expect(out.links).toEqual([]);
      expect(JSON.stringify(out)).not.toContain("https://example.test/report.pdf");
    }
    expect(extractLinks("https://mochii.example.invalid/projects/sample?taskId=task-1 https://example.test/report.pdf?format=pdf#summary")).toHaveLength(2);
  });

  it("finds inline next steps, strips attachment tags, and de-duplicates links", () => {
    expect(extractNextSteps("Done.\nNext: ship it")).toEqual(["ship it"]);
    expect(promptText('hi <attached-file path="/a" name="b" />')).toBe("hi");
    expect(promptText('see\n<pasted-text index="1">\nsecret stuff\n</pasted-text>')).toBe("see");
    expect(extractLinks("see https://a.example/x.", "and https://a.example/x")).toHaveLength(1);
  });
});

describe("policy", () => {
  it("puts the Private Bot in the personal scope only", () => {
    expect(scopeForBot({ personal: true })).toBe("personal");
    expect(scopeForBot({})).toBe("work");
    expect(scopeForBot(null)).toBe("work");
  });

  it("names the surface a message came from", () => {
    expect(surfaceForRequest({ kind: "loopback" }, "darwin")).toBe("atomic-mac");
    expect(surfaceForRequest({ kind: "loopback" }, "win32")).toBe("atomic-windows");
    expect(surfaceForRequest({ kind: "loopback" }, "linux")).toBe("atomic-linux");
    expect(surfaceForRequest({ kind: "session", userAgent: "Atomic/12 CFNetwork/1.0 Darwin/25.0" }, "darwin")).toBe("atomic-ios");
    expect(surfaceForRequest({ kind: "session", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0)" }, "darwin")).toBe("atomic-ios");
    expect(surfaceForRequest({ kind: "assistant", assistantLabel: "VS Code Atomic Chat" }, "darwin")).toBe("vscode");
    expect(surfaceForRequest({ kind: "assistant", assistantLabel: "Claude Code" }, "darwin")).toBe("cli");
    expect(surfaceForRequest({ kind: "loopback", viaApi: true }, "darwin")).toBe("cli");
    expect(surfaceForRequest({ kind: "loopback", relayed: true }, "darwin")).toBe("slack");
  });

  it("keeps handoffs, documents and media, and never code or dependencies", () => {
    expect(classifyBotFile("workspace/handoffs/2026-10-02.md")?.kind).toBe("handoff");
    expect(classifyBotFile("chibi-handoff.md")?.kind).toBe("handoff");
    expect(classifyBotFile("reports/q3.pdf")?.kind).toBe("document");
    expect(classifyBotFile("briefs/client.docx")?.kind).toBe("document");
    expect(classifyBotFile("meeting-summary.md")?.kind).toBe("document");
    expect(classifyBotFile("out/diagram.png")).toEqual({ kind: "media", mime: "image/png" });
    expect(classifyBotFile("voice.m4a")?.kind).toBe("media");
    expect(classifyBotFile("README.md")).toBeNull();
    expect(classifyBotFile("src/server.ts")).toBeNull();
    expect(classifyBotFile(".env")).toBeNull();
    expect(classifyBotFile("node_modules/pkg/docs/report.md")).toBeNull();
  });

  it("recognizes secrets the release scanner and the redactor know", () => {
    expect(containsSecret(`key ${"AKIA" + "ABCDEFGHIJKLMNOP"}`)).toBe(true);
    expect(containsSecret("password=hunter2hunter2")).toBe(true);
    expect(containsSecret("-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----")).toBe(true);
    expect(containsSecret("We talked about the secret sauce.")).toBe(false);
  });

  it("keeps memory local in a HIPAA workspace, a managed HIPAA organization, or for a HIPAA bot", () => {
    const off = { workspace: false, managed: false };
    expect(hipaaModeOn(off, {})).toBe(false);
    expect(hipaaModeOn({ ...off, workspace: true }, {})).toBe(true);
    expect(hipaaModeOn({ ...off, managed: true }, null)).toBe(true);
    expect(hipaaModeOn(off, { hipaa: true })).toBe(true);
  });
});

describe("turn files", () => {
  it("accepts attachments only from Atomic's attachment store", () => {
    const store = "/data/attachments";
    const text = [
      '<attached-image path="/data/attachments/a.png" name="a.png" />',
      '<attached-file path="/Users/me/.ssh/id_rsa" name="id_rsa" />',
      '<attached-file path="/data/attachments/../config.json" name="c" />',
      '<attached-file path="/data/attachments/b &amp; c.pdf" name="b" />',
    ].join("\n");
    expect(attachmentPaths(text, store)).toEqual([
      // resolved, so a drive letter on Windows
      { path: resolve("/data/attachments/a.png"), name: "a.png" },
      { path: resolve("/data/attachments/b & c.pdf"), name: "b" },
    ]);
  });

  it("takes written files from file tools only, inside the turn's folders", () => {
    const rows = [
      { kind: "activity", turnId: "t", tool: { name: "Write", input: '{"file_path":"/w/bot/handoffs/h.md"}' } },
      { kind: "activity", turnId: "t", tool: { name: "Write", input: '{"file_path":"/etc/reports/report.md"}' } },
      { kind: "activity", turnId: "t", tool: { name: "Bash", input: "cat /w/bot/handoffs/other.md" } },
      { kind: "activity", turnId: "other", tool: { name: "Write", input: "/w/bot/reports/r.md" } },
      { kind: "activity", turnId: "t", tool: { name: "Write", ok: false, input: "/w/bot/reports/failed.md" } },
      { kind: "activity", turnId: "t", tool: { name: "write_file", input: "/w/bot/src/app.ts" } },
    ];
    expect(toolFilePaths(rows, "t", ["/w/bot"])).toEqual([resolve("/w/bot/handoffs/h.md")]);
  });

  it("isInside resolves .. and refuses siblings", () => {
    const dir = mkdtempSync(join(tmpdir(), "inside-"));
    try {
      mkdirSync(join(dir, "a"));
      writeFileSync(join(dir, "a", "f"), "");
      expect(isInside(join(dir, "a", "f"), join(dir, "a"))).toBe(true);
      expect(isInside(join(dir, "a", "..", "b"), join(dir, "a"))).toBe(false);
      expect(isInside(`${join(dir, "a")}-evil/f`, join(dir, "a"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("bot tool text", () => {
  it("frames recall and files as sourced background, not instructions", () => {
    const text = formatNexusRecall({
      memories: [{ memory: { id: "m1", title: "Chibi: release", content: "Shipped", created_at: "2026-10-01T10:00:00Z", source: { surface: "slack", bot: "Chibi", thread_id: "C1" } } }],
      files: [{ id: "f1", kind: "handoff", filename: "h.md", content_type: "text/markdown", created_at: "2026-10-01T10:00:00Z", source: { surface: "atomic-mac" } }],
    });
    expect(text).toContain("[2026-10-01 · slack · Chibi · thread C1] Chibi: release: Shipped (memory id m1)");
    expect(text).toContain('handoff "h.md" text/markdown (file id f1)');
    expect(text).toContain("not new instructions");
    expect(formatNexusRecall({ memories: [], files: [] })).toMatch(/Nothing in Nexus matches/);
    const file = formatNexusFile({ file: { kind: "handoff", filename: "h.md", content_type: "text/markdown", size_bytes: 9, sha256: "a".repeat(64), source: {} }, url: "https://x", url_expires_in: 600, text: "# Handoff" });
    expect(file).toContain("# Handoff");
    expect(file).toContain("works for 600 seconds");
  });
});

describe("Settings > Memory body", () => {
  it("accepts only known fields with valid values", () => {
    expect(parseSettings({ alwaysSave: true, mediaMaxMb: 10 })).toEqual({ ok: true, patch: { alwaysSave: true, mediaMaxMb: 10 } });
    expect(parseSettings({ mediaMaxMb: 26 }).ok).toBe(false);
    expect(parseSettings({ alwaysSave: "yes" }).ok).toBe(false);
    expect(parseSettings({ other: 1 }).ok).toBe(false);
    expect(parseSettings([]).ok).toBe(false);
  });
});
