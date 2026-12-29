// The Adobe edit gate's policy: which servers it covers, which tools skip the
// card, how preview images are made fit for a model, and working copies.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  PREVIEW_MAX_EDGE,
  adobeCallNeedsCard,
  adobeServerFor,
  discardWorkingCopies,
  ensureWorkingCopy,
  imageSize,
  isPreviewTool,
  isProvenReadOnlyAdobeTool,
  plannedChangeLine,
  redirectToWorkingCopies,
  trimResultImages,
  workingCopyDir,
  workingCopyRoot,
} from "./adobe-edit-gate.ts";

/** A minimal PNG header claiming the given size, padded to `bytes`. */
function fakePng(width: number, height: number, bytes = 64): Buffer {
  const out = Buffer.alloc(Math.max(bytes, 33));
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(out, 0);
  out.writeUInt32BE(13, 8);
  out.write("IHDR", 12, "ascii");
  out.writeUInt32BE(width, 16);
  out.writeUInt32BE(height, 20);
  return out;
}

const http = (url: string) => ({ type: "http" as const, url, headers: { Authorization: "Bearer test-key" } });

describe("which servers the gate covers", () => {
  it("matches Illustrator's loopback address under any name, and the reserved name at any address", () => {
    expect(adobeServerFor("illustrator", http("http://localhost:18412/v1/mcp"))).toEqual({ app: "Illustrator (Beta)" });
    expect(adobeServerFor("ai", http("http://127.0.0.1:18412/v1/mcp/"))).toBeTruthy();
    expect(adobeServerFor("ai", http("http://[::1]:18412/v1/mcp"))).toBeTruthy();
    expect(adobeServerFor("adobe-illustrator", http("http://localhost:9999/other"))).toBeTruthy();
    expect(adobeServerFor("adobe-illustrator", { command: "x", args: [], env: {} })).toBeTruthy();
  });

  it("leaves every other server alone", () => {
    expect(adobeServerFor("github", http("https://api.githubcopilot.com/mcp/"))).toBeNull();
    expect(adobeServerFor("lan", http("http://192.168.1.5:18412/v1/mcp"))).toBeNull();
    expect(adobeServerFor("other-port", http("http://localhost:18413/v1/mcp"))).toBeNull();
    expect(adobeServerFor("other-path", http("http://localhost:18412/mcp"))).toBeNull();
    expect(adobeServerFor("cmd", { command: "node", args: [], env: {} })).toBeNull();
  });
});

describe("which tools need the card", () => {
  it("treats an unannotated tool as a write", () => {
    expect(adobeCallNeedsCard("list_documents", undefined)).toBe(true);
    expect(adobeCallNeedsCard("list_documents", {})).toBe(true);
  });

  it("lets a tool through only when the server says read-only and its name has no write verb", () => {
    expect(adobeCallNeedsCard("list_documents", { readOnlyHint: true })).toBe(false);
    expect(adobeCallNeedsCard("get_selection", { readOnlyHint: true })).toBe(false);
    expect(adobeCallNeedsCard("takePreviewImage", { readOnlyHint: true })).toBe(false);
  });

  it("does not trust a read-only hint on a tool whose name says it writes", () => {
    for (const name of ["rename_artboard", "setFillColor", "export_png", "delete-object", "edit_text", "duplicate_layer", "save_document"]) {
      expect(isProvenReadOnlyAdobeTool(name, { readOnlyHint: true }), name).toBe(false);
    }
  });

  it("does not trust read-only when the tool is also destructive", () => {
    expect(adobeCallNeedsCard("list_documents", { readOnlyHint: true, destructiveHint: true })).toBe(true);
  });

  it("finds a read-only preview tool for the card's pictures", () => {
    expect(isPreviewTool("take_preview_image", { readOnlyHint: true })).toBe(true);
    expect(isPreviewTool("take_preview_image", undefined)).toBe(false);
    expect(isPreviewTool("list_documents", { readOnlyHint: true })).toBe(false);
  });

  it("describes a planned call in plain words, cut short", () => {
    expect(plannedChangeLine("rename_artboard", { index: 1, name: "Hero" })).toBe('rename artboard (index: 1, name: "Hero")');
    expect(plannedChangeLine("edit_text", { text: "x".repeat(200) })).toContain("…");
  });
});

describe("preview images", () => {
  it("reads PNG and JPEG sizes from the header", () => {
    expect(imageSize(fakePng(4000, 3000))).toEqual({ width: 4000, height: 3000 });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(imageSize(jpeg)).toEqual({ width: 800, height: 600 });
  });

  it("keeps a small image as it is", async () => {
    const small = fakePng(800, 600).toString("base64");
    const { result, images } = await trimResultImages({ content: [{ type: "image", data: small, mimeType: "image/png" }] });
    expect((result as { content: Array<{ data: string }> }).content[0]!.data).toBe(small);
    expect(images[0]!.after).toBe("unchanged");
  });

  it("replaces an oversized image with a note when it cannot be shrunk", async () => {
    const big = fakePng(6000, 4000, 2_000_000).toString("base64");
    const { result, images } = await trimResultImages({ content: [{ type: "image", data: big, mimeType: "image/png" }] });
    const item = (result as { content: Array<{ type: string; text?: string }> }).content[0]!;
    expect(item.type).toBe("text");
    expect(item.text).toContain("6000×4000");
    expect(images[0]!.after).toBe("omitted (too large)");
  });

  it("downscales an oversized image when this computer can", async () => {
    const big = fakePng(6000, 4000, 2_000_000).toString("base64");
    let asked = 0;
    const { result } = await trimResultImages({ content: [{ type: "image", data: big, mimeType: "image/png" }] }, async (_b, _m, edge) => {
      asked = edge;
      return fakePng(1024, 683);
    });
    const item = (result as { content: Array<{ type: string; data: string }> }).content[0]!;
    expect(asked).toBe(PREVIEW_MAX_EDGE);
    expect(item.type).toBe("image");
    expect(imageSize(Buffer.from(item.data, "base64"))).toEqual({ width: 1024, height: 683 });
  });

  it("keeps at most two images per result", async () => {
    const small = { type: "image", data: fakePng(10, 10).toString("base64"), mimeType: "image/png" };
    const { result } = await trimResultImages({ content: [small, small, small] });
    expect((result as { content: Array<{ type: string }> }).content.map((c) => c.type)).toEqual(["image", "image", "text"]);
  });
});

describe("working copies", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("points a document path at a copy and never touches the original", () => {
    dir = mkdtempSync(join(tmpdir(), "adobe-copy-"));
    const original = join(dir, "Thumbnail.ai");
    writeFileSync(original, "original bytes");
    const dataDir = join(dir, "data");
    const { args, redirected } = redirectToWorkingCopies(
      { path: original, name: "Hero" },
      (from) => ensureWorkingCopy(dataDir, "task-1", from),
      workingCopyRoot(dataDir),
    );
    const copy = join(workingCopyDir(dataDir, "task-1"), "Thumbnail.ai");
    expect(args).toEqual({ path: copy, name: "Hero" });
    expect(redirected).toEqual([{ from: original, to: copy }]);
    expect(readFileSync(copy, "utf8")).toBe("original bytes");
    writeFileSync(copy, "edited");
    expect(readFileSync(original, "utf8")).toBe("original bytes");
    discardWorkingCopies(dataDir, "task-1");
    expect(existsSync(copy)).toBe(false);
    expect(existsSync(original)).toBe(true);
  });

  it("leaves paths that are not existing design files, or already copies, alone", () => {
    dir = mkdtempSync(join(tmpdir(), "adobe-copy-"));
    const dataDir = join(dir, "data");
    const inside = join(workingCopyDir(dataDir, "t"), "a.ai");
    mkdirSync(workingCopyDir(dataDir, "t"), { recursive: true });
    writeFileSync(inside, "x");
    const copy = () => {
      throw new Error("should not copy");
    };
    expect(redirectToWorkingCopies({ path: inside }, copy, workingCopyRoot(dataDir)).redirected).toEqual([]);
    expect(redirectToWorkingCopies({ path: join(dir, "missing.ai") }, copy, workingCopyRoot(dataDir)).redirected).toEqual([]);
    expect(redirectToWorkingCopies({ path: "relative.ai" }, copy, workingCopyRoot(dataDir)).redirected).toEqual([]);
    expect(redirectToWorkingCopies({ out: join(dir, "x.png") }, copy, workingCopyRoot(dataDir)).redirected).toEqual([]);
  });
});
