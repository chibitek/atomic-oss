import { describe, expect, it } from "vitest";

import { attachmentChip, buildAskMessage, buildCodeMessage, composeMessage, MAX_CODE_BYTES, sanitizeRemote, threadTitle, truncateCode } from "../src/message";

const context = { folder: "/Users/pat/src/shop", remote: "https://pat:ghp_secret@github.com/acme/shop.git", branch: "main" };

describe("send selection message", () => {
  it("names the path, line range and language, and fences the code", () => {
    const message = buildCodeMessage({ path: "src/cart.ts", languageId: "typescript", code: "const a = 1;\nconst b = 2;", startLine: 10, endLine: 11 }, "Why is this slow?", context);
    expect(message).toBe([
      "Why is this slow?",
      "",
      "Repository: /Users/pat/src/shop",
      "Git remote: https://github.com/acme/shop.git",
      "Branch: main",
      "File: src/cart.ts (lines 10-11)",
      "Language: typescript",
      "",
      "```typescript",
      "const a = 1;\nconst b = 2;",
      "```",
    ].join("\n"));
    expect(message).not.toContain("ghp_secret");
  });

  it("says line N for a one-line selection, whole file without a range, and a default ask", () => {
    expect(buildCodeMessage({ path: "a.py", languageId: "python", code: "x", startLine: 3, endLine: 3 }, "")).toContain("File: a.py (line 3)");
    const whole = buildCodeMessage({ path: "a.py", languageId: "python", code: "x" }, undefined);
    expect(whole).toContain("File: a.py (whole file)");
    expect(whole.startsWith("Please review this code.")).toBe(true);
    expect(whole).not.toContain("Repository:");
  });

  it("uses a longer fence when the code contains one", () => {
    const message = buildCodeMessage({ path: "README.md", languageId: "markdown", code: "```js\nx\n```" }, "fix");
    expect(message).toContain("````markdown\n```js\nx\n```\n````");
  });

  it("truncates past 40 KB at a line boundary with a clear note", () => {
    const line = "0123456789".repeat(9) + "\n";
    const code = line.repeat(1_000);
    const message = buildCodeMessage({ path: "big.txt", languageId: "plaintext", code, startLine: 100, endLine: 1_099 }, "summarize");
    const body = message.split("```plaintext\n")[1]!.split("\n```")[0]!;
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(MAX_CODE_BYTES);
    expect(body.endsWith("0123456789")).toBe(true);
    const shown = body.split("\n").length;
    expect(message).toContain(`Note: truncated to the first ${shown} lines (lines 100-${100 + shown - 1}`);
    expect(message).toMatch(/of 89 KB\)/);
  });

  it("never cuts inside a multi-byte character", () => {
    const result = truncateCode("é".repeat(30), 11);
    expect(result).toMatchObject({ truncated: true, code: "é".repeat(5) });
    expect(truncateCode("small")).toEqual({ code: "small", truncated: false, totalBytes: 5 });
  });
});

describe("workspace context", () => {
  it("adds the repository to an Ask Chibi question", () => {
    expect(buildAskMessage(" What changed? ", { folder: "/w" })).toBe("What changed?\n\nRepository: /w");
    expect(buildAskMessage("Hi", undefined)).toBe("Hi");
  });

  it("strips credentials from https remotes and leaves ssh remotes alone", () => {
    expect(sanitizeRemote("https://x-access-token:abc@github.com/a/b.git")).toBe("https://github.com/a/b.git");
    expect(sanitizeRemote("git@github.com:a/b.git")).toBe("git@github.com:a/b.git");
    expect(sanitizeRemote("ssh://git@github.com/a/b.git")).toBe("ssh://git@github.com/a/b.git");
  });

  it("titles a thread from the first line", () => {
    expect(threadTitle("Fix the bug\nmore")).toBe("Fix the bug");
    expect(threadTitle("x".repeat(80))).toHaveLength(60);
  });
});

describe("composer attachments", () => {
  const selection = { path: "src/app.ts", languageId: "typescript", code: "const a = 1;", startLine: 4, endLine: 9 };

  it("sends plain text with the workspace only on a new thread", () => {
    expect(composeMessage("hello", [], { folder: "/repo" })).toBe("hello\n\nRepository: /repo");
    expect(composeMessage("hello", [])).toBe("hello");
  });

  it("sends attached code as fenced blocks after the text", () => {
    expect(composeMessage("Why?", [selection])).toBe(["Why?", "", "File: src/app.ts (lines 4-9)", "```typescript", "const a = 1;", "```"].join("\n"));
  });

  it("caps each attached file at 40 KB", () => {
    const big = { path: "big.txt", languageId: "plaintext", code: "x\n".repeat(MAX_CODE_BYTES) };
    const message = composeMessage("", [big, selection]);
    expect(message.startsWith("Please review the attached code.")).toBe(true);
    expect(message).toContain("Note: truncated; the full file is at big.txt.");
    expect(message.length).toBeLessThan(MAX_CODE_BYTES + 500);
    expect(message).toContain("const a = 1;");
  });

  it("labels chips with the file name and range, and flags oversized files", () => {
    expect(attachmentChip(selection)).toEqual({ label: "app.ts:4-9", detail: "src/app.ts:4-9" });
    expect(attachmentChip({ path: "docs/big.md", languageId: "markdown", code: "y".repeat(MAX_CODE_BYTES + 1) })).toEqual({ label: "big.md", detail: "docs/big.md (first 40 KB sent)" });
  });
});
