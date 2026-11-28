import { describe, expect, it, vi } from "vitest";

import { buildRewritePrompt, providerFamily, runRewritePass, sensitivity, type RewriteEditor } from "./rewrite-pass.ts";

const CLAUDE = { driverKind: "claudeAgent" };
const DRAFT = "We leverage a robust tool. See [docs](https://example.com/docs).\n\n```sh\npnpm test\n```\n\nIt has 3 modes.";

/** A mocked editor; the suite never reaches a real model. */
function editor(reply: string | Error, ref: Partial<RewriteEditor> = { driverKind: "codex" }) {
  const generateText = vi.fn(async (_prompt: string, _options?: { signal?: AbortSignal }) => {
    if (reply instanceof Error) throw reply;
    return reply;
  });
  return { ...ref, generateText };
}

describe("provider families", () => {
  it.each([
    [{ driverKind: "claudeAgent" }, "anthropic"],
    [{ driverKind: "codex" }, "openai"],
    [{ driverKind: "grokAgent" }, "xai"],
    [{ driverKind: "geminiAgent" }, "google"],
    [{ driverKind: "cursorAgent", model: "claude-sonnet-4.5" }, "anthropic"],
    [{ driverKind: "openai-compat", model: "gpt-5" }, "openai"],
    [{ driverKind: "ollamaCloud", model: "qwen3-coder" }, "alibaba"],
    [{ model: "o3-mini" }, "openai"],
    [{ driverKind: "customAcp" }, undefined],
  ])("%j is %s", (ref, family) => {
    expect(providerFamily(ref)).toBe(family);
  });
});

describe("sensitivity", () => {
  it.each([
    [["client"], ""],
    [["PHI"], ""],
    [[], "---\ntags: [marketing, pii]\n---\nBody."],
    [[], "<!-- sensitivity: client -->\nBody."],
    [[], "Notes [PHI] follow."],
    [[], "Call 555-123-4567 today."],
    [[], "Write to jane@example.com."],
    [[], "SSN 123-45-6789."],
    [[], "Patient DOB is on file."],
    [[], "Card 4111 1111 1111 1111."],
  ])("refuses tags %j / text %j", (tags, text) => {
    expect(sensitivity(text, tags).sensitive).toBe(true);
  });

  it("lets plain public copy through", () => {
    expect(sensitivity("Atomic runs a team of bots on your Mac.", ["marketing"])).toEqual({ sensitive: false, reasons: [] });
  });
});

describe("rewrite prompt", () => {
  it("has three passes, the no-invention rules and the draft fenced as data", () => {
    const prompt = buildRewritePrompt("Draft text.", ["line 1: banned word"]);
    expect(prompt).toContain("Pass 1, purpose and flow");
    expect(prompt).toContain("Pass 2, wording and patterns");
    expect(prompt).toContain("Pass 3, context and accuracy");
    expect(prompt).toContain("Do not invent facts");
    expect(prompt).toContain("Keep every link and URL exactly as written.");
    expect(prompt).toContain("Keep code blocks and inline code byte for byte.");
    expect(prompt).toContain("Keep the author's voice");
    expect(prompt).toContain("[needs number]");
    expect(prompt).toContain("line 1: banned word");
    expect(prompt.endsWith("<draft>\nDraft text.\n</draft>")).toBe(true);
    expect(prompt).not.toContain("\u2014");
  });
});

describe("runRewritePass", () => {
  it("is off by default and never calls the editor", async () => {
    const edit = editor("x");
    expect(await runRewritePass({ text: DRAFT, draftedBy: CLAUDE, editor: edit, env: {} })).toEqual({ status: "off", text: DRAFT });
    expect(edit.generateText).not.toHaveBeenCalled();
  });

  it("turns on with ATOMIC_REWRITE_PASS=1", async () => {
    const edit = editor("We use a solid tool. See [docs](https://example.com/docs).\n\n```sh\npnpm test\n```\n\nIt has 3 modes.");
    const result = await runRewritePass({ text: DRAFT, draftedBy: CLAUDE, editor: edit, env: { ATOMIC_REWRITE_PASS: "1" } });
    expect(result.status).toBe("rewritten");
    expect(edit.generateText).toHaveBeenCalledTimes(1);
  });

  it("refuses client, PII and PHI text before any call, even when on", async () => {
    for (const request of [{ tags: ["client"] }, { tags: ["phi"] }, { text: "Email jane@example.com." }]) {
      const edit = editor("x");
      const result = await runRewritePass({ text: DRAFT, draftedBy: CLAUDE, editor: edit, enabled: true, ...request });
      expect(result).toMatchObject({ status: "refused", reason: "sensitive" });
      expect(edit.generateText).not.toHaveBeenCalled();
    }
  });

  it("refuses an editor from the drafting model's own family", async () => {
    const edit = editor("x", { driverKind: "cursorAgent", model: "claude-opus-4" });
    const result = await runRewritePass({ text: DRAFT, draftedBy: CLAUDE, editor: edit, enabled: true });
    expect(result).toMatchObject({ status: "refused", reason: "same-family" });
    expect(edit.generateText).not.toHaveBeenCalled();
  });

  it("refuses when either family is unknown", async () => {
    const edit = editor("x", { driverKind: "customAcp" });
    expect(await runRewritePass({ text: DRAFT, draftedBy: CLAUDE, editor: edit, enabled: true })).toMatchObject({ status: "refused", reason: "unknown-family" });
    expect(await runRewritePass({ text: DRAFT, draftedBy: {}, editor: editor("x"), enabled: true })).toMatchObject({ status: "refused", reason: "unknown-family" });
  });

  it("refuses an engine with no one-shot call", async () => {
    expect(await runRewritePass({ text: DRAFT, draftedBy: CLAUDE, editor: { driverKind: "codex" }, enabled: true })).toMatchObject({ status: "refused", reason: "no-editor" });
  });

  it("returns the edit with a fresh checker report, unwrapping a stray fence", async () => {
    const clean = "We use a solid tool. See [docs](https://example.com/docs).\n\n```sh\npnpm test\n```\n\nIt has 3 modes.";
    const edit = editor("```markdown\n" + clean + "\n```");
    const result = await runRewritePass({ text: DRAFT, draftedBy: CLAUDE, editor: edit, enabled: true });
    expect(result).toMatchObject({ status: "rewritten", text: clean, draftFamily: "anthropic", editorFamily: "openai" });
    if (result.status === "rewritten") expect(result.report.ok).toBe(true);
    expect(edit.generateText.mock.calls[0][0]).toContain("<draft>");
    expect(edit.generateText.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ["invented-link", "We use a tool. See [docs](https://example.com/docs) and [more](https://evil.example).\n\n```sh\npnpm test\n```\n\nIt has 3 modes."],
    ["invented-number", "We use a tool used by 9000 teams. See [docs](https://example.com/docs).\n\n```sh\npnpm test\n```\n\nIt has 3 modes."],
    ["code-changed", "We use a tool. See [docs](https://example.com/docs).\n\n```sh\npnpm test --watch\n```\n\nIt has 3 modes."],
    ["empty", "   "],
  ])("keeps the original when the edit has %s", async (reason, reply) => {
    const result = await runRewritePass({ text: DRAFT, draftedBy: CLAUDE, editor: editor(reply), enabled: true });
    expect(result).toMatchObject({ status: "rejected", reason, text: DRAFT });
  });

  it("keeps the original when the call fails", async () => {
    const result = await runRewritePass({ text: DRAFT, draftedBy: CLAUDE, editor: editor(new Error("timed out")), enabled: true });
    expect(result).toMatchObject({ status: "rejected", reason: "failed", detail: "timed out", text: DRAFT });
  });
});
