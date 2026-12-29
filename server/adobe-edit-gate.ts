// The policy behind the "Adobe edit" card: which Adobe MCP servers it covers,
// which of their tools may run without it, how big a preview image may be
// before it reaches a model, and where an edit's working copy lives.
//
// Why a gate of its own. Illustrator (Beta) ships a local MCP server over
// Streamable HTTP on http://localhost:18412/v1/mcp. A URL server is contacted
// by the engine itself, so (a) its results reach the model untrimmed and (b)
// the only approval in its path is the engine's permission prompt, which Full
// access, GOD MODE and a Chief's delegated grant all answer automatically. An
// Adobe write changes a person's design file, so it gets a card no approval
// level answers: server/adobe-edit-proxy.ts stands between the engine and
// Illustrator and asks here before forwarding anything.
//
// Nothing in this file looks at the bot's approval mode. That is the point.
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { McpServerSpec } from "./contracts.ts";
import type { McpToolAnnotations } from "./mcp-tool-hints.ts";

/** Illustrator (Beta)'s documented port and path (HelpX, Aug 18 2026). */
export const ILLUSTRATOR_MCP_PORT = 18412;
export const ILLUSTRATOR_MCP_PATH = "/v1/mcp";
/** The fixed slot name the plan reserves (ATOMIC-ADOBE-MCP-PLAN §3). */
export const ILLUSTRATOR_SLOT_NAME = "adobe-illustrator";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export interface AdobeServerMatch {
  app: string;
}

/** Whether a configured server is an Adobe app's local MCP server, and which
 * app. A URL entry on loopback port 18412 under /v1/mcp is Illustrator
 * whatever the person named it; the reserved slot name is Illustrator
 * whatever address it points at, so renaming cannot take a server out of the
 * gate and re-pointing cannot either. */
export function adobeServerFor(name: string, spec: McpServerSpec): AdobeServerMatch | null {
  if (name === ILLUSTRATOR_SLOT_NAME) return { app: "Illustrator (Beta)" };
  if (!("url" in spec)) return null;
  let url: URL;
  try {
    url = new URL(spec.url);
  } catch {
    return null;
  }
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  if (!LOOPBACK.has(url.hostname)) return null;
  if (port !== ILLUSTRATOR_MCP_PORT) return null;
  if (!url.pathname.replace(/\/+$/, "").startsWith(ILLUSTRATOR_MCP_PATH)) return null;
  return { app: "Illustrator (Beta)" };
}

// Verbs that change a document, the app's state, or a file on disk. A tool
// whose name carries one of these is a write even if its server calls it
// read-only: a mislabelled hint must not let an edit skip the card. Export is
// here on purpose: it writes a file wherever the call says.
const WRITE_VERBS = new Set([
  "add", "align", "apply", "arrange", "bring", "change", "clear", "clip", "close", "color", "colour", "convert",
  "copy", "create", "cut", "delete", "distribute", "draw", "duplicate", "edit", "exec", "execute", "export", "fill",
  "flip", "group", "import", "insert", "make", "mask", "merge", "move", "new", "open", "order", "outline", "paste",
  "place", "redo", "reflect", "remove", "rename", "reorder", "replace", "reset", "resize", "rotate", "run", "save",
  "scale", "script", "select", "send", "set", "shear", "space", "stroke", "style", "switch", "transform",
  "translate", "undo", "ungroup", "unlock", "lock", "update", "write",
]);

/** The words in a tool name: snake_case, kebab-case, dotted and camelCase. */
export function toolWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

/** Read only when the server says so explicitly, does not also call it
 * destructive, and no word in its name is a write verb. Anything else, an
 * unannotated tool included, is treated as a write and gets the card. */
export function isProvenReadOnlyAdobeTool(name: string, annotations: McpToolAnnotations | undefined): boolean {
  if (annotations?.readOnlyHint !== true || annotations.destructiveHint === true) return false;
  return !toolWords(name).some((word) => WRITE_VERBS.has(word));
}

/** The one decision, with no approval mode in it: does this call need the
 * Adobe edit card? */
export function adobeCallNeedsCard(tool: string, annotations: McpToolAnnotations | undefined): boolean {
  return !isProvenReadOnlyAdobeTool(tool, annotations);
}

/** A read-only tool that takes a preview image of the active document. The
 * gate uses it for the before and after pictures on the card. */
export function isPreviewTool(name: string, annotations: McpToolAnnotations | undefined): boolean {
  const words = toolWords(name);
  return isProvenReadOnlyAdobeTool(name, annotations) && (words.includes("preview") || words.includes("thumbnail") || words.includes("snapshot"));
}

/** A tool call's arguments in plain words for the card. Values are cut short
 * and never expanded: the card is for a person reading at a glance. */
export function plannedChangeLine(tool: string, args: unknown): string {
  const label = toolWords(tool).join(" ") || tool;
  if (!args || typeof args !== "object" || Array.isArray(args)) return label;
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args as Record<string, unknown>).slice(0, 8)) {
    let text: string;
    if (typeof value === "string") text = JSON.stringify(value.length > 80 ? `${value.slice(0, 80)}…` : value);
    else if (typeof value === "number" || typeof value === "boolean" || value === null) text = String(value);
    else text = Array.isArray(value) ? `[${value.length} items]` : "{…}";
    parts.push(`${key}: ${text}`);
  }
  return parts.length ? `${label} (${parts.join(", ")})` : label;
}

// ── preview images ────────────────────────────────────────────────────────

/** The longest side and size an image may have when it reaches a model. */
export const PREVIEW_MAX_EDGE = 1024;
export const PREVIEW_MAX_BYTES = 300_000;
/** At most this many images survive in one tool result. */
export const PREVIEW_MAX_IMAGES = 2;

export interface ImageSize {
  width: number;
  height: number;
}

/** Pixel size from a PNG, JPEG, GIF or WebP header, without decoding it. */
export function imageSize(bytes: Buffer): ImageSize | null {
  if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.toString("ascii", 12, 16) === "IHDR") {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (bytes.length >= 10 && bytes.toString("ascii", 0, 3) === "GIF") {
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  }
  if (bytes.length >= 30 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    const chunk = bytes.toString("ascii", 12, 16);
    if (chunk === "VP8X") return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
    if (chunk === "VP8 ") return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    if (chunk === "VP8L") {
      const b = bytes.readUInt32LE(21);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
    return null;
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return null;
      const marker = bytes[offset + 1]!;
      const length = bytes.readUInt16BE(offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5) };
      }
      offset += 2 + length;
    }
  }
  return null;
}

/** Shrinks an image so its longest side is at most `maxEdge`. Returns null
 * when this computer has no way to do it. */
export type Downscaler = (bytes: Buffer, mime: string, maxEdge: number) => Promise<Buffer | null>;

export function withinPreviewLimits(bytes: Buffer): boolean {
  const size = imageSize(bytes);
  return Boolean(size && bytes.length <= PREVIEW_MAX_BYTES && Math.max(size.width, size.height) <= PREVIEW_MAX_EDGE);
}

/** One image made fit for a model: unchanged when small, downscaled when it
 * can be, otherwise null (the caller replaces it with a note). */
export async function fitPreviewImage(bytes: Buffer, mime: string, downscale?: Downscaler): Promise<Buffer | null> {
  if (withinPreviewLimits(bytes)) return bytes;
  if (!downscale) return null;
  let smaller: Buffer | null = null;
  try {
    smaller = await downscale(bytes, mime, PREVIEW_MAX_EDGE);
  } catch {
    smaller = null;
  }
  return smaller && withinPreviewLimits(smaller) ? smaller : null;
}

type Json = Record<string, unknown>;

function describeImage(bytes: Buffer, mime: string): string {
  const size = imageSize(bytes);
  const dims = size ? `${size.width}×${size.height} ` : "";
  return `${dims}${mime.replace("image/", "").toUpperCase()}, ${Math.round(bytes.length / 1024)} KB`;
}

/** Every image in an MCP `tools/call` result made fit for a model, in place
 * on a copy. Returns what changed so the proxy can log sizes. */
export async function trimResultImages(result: unknown, downscale?: Downscaler): Promise<{ result: unknown; images: Array<{ before: string; after: string }> }> {
  const report: Array<{ before: string; after: string }> = [];
  if (!result || typeof result !== "object" || !Array.isArray((result as Json).content)) return { result, images: report };
  const content: unknown[] = [];
  let kept = 0;
  for (const item of (result as { content: unknown[] }).content) {
    const entry = item as Json;
    if (entry?.type !== "image" || typeof entry.data !== "string") {
      content.push(item);
      continue;
    }
    const mime = typeof entry.mimeType === "string" ? entry.mimeType : "image/png";
    const bytes = Buffer.from(entry.data, "base64");
    const before = describeImage(bytes, mime);
    if (kept >= PREVIEW_MAX_IMAGES) {
      report.push({ before, after: "omitted (image limit)" });
      content.push({ type: "text", text: `[Atomic left out a preview image (${before}): only ${PREVIEW_MAX_IMAGES} images are kept per result.]` });
      continue;
    }
    const fitted = await fitPreviewImage(bytes, mime, downscale);
    if (!fitted) {
      report.push({ before, after: "omitted (too large)" });
      content.push({
        type: "text",
        text: `[Atomic left out a preview image (${before}): it is over ${PREVIEW_MAX_EDGE} px or ${Math.round(PREVIEW_MAX_BYTES / 1000)} KB and could not be shrunk on this computer.]`,
      });
      continue;
    }
    kept += 1;
    const outMime = fitted === bytes ? mime : "image/png";
    report.push({ before, after: fitted === bytes ? "unchanged" : describeImage(fitted, outMime) });
    content.push({ ...entry, mimeType: outMime, data: fitted.toString("base64") });
  }
  return { result: { ...(result as Json), content }, images: report };
}

/** The first image in a tool result, for the card's before/after picture. */
export function firstImage(result: unknown): { bytes: Buffer; mime: string } | null {
  if (!result || typeof result !== "object" || !Array.isArray((result as Json).content)) return null;
  for (const item of (result as { content: Json[] }).content) {
    if (item?.type === "image" && typeof item.data === "string") {
      return { bytes: Buffer.from(item.data, "base64"), mime: typeof item.mimeType === "string" ? item.mimeType : "image/png" };
    }
  }
  return null;
}

// ── working copies ────────────────────────────────────────────────────────

const DOCUMENT_EXTENSIONS = /\.(ai|ait|eps|pdf|svg|svgz)$/i;
const PATH_KEYS = new Set(["path", "file", "filepath", "file_path", "filename", "document", "documentpath", "document_path", "source", "src"]);

/** The folder every working copy lives under. */
export function workingCopyRoot(dataDir: string): string {
  return join(dataDir, "Atomic Edits");
}

/** Where one task's working copies live. */
export function workingCopyDir(dataDir: string, taskId: string): string {
  return join(workingCopyRoot(dataDir), taskId.replace(/[^\w-]/g, "_").slice(0, 80) || "task");
}

function inside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel) && !rel.startsWith(`..${sep}`));
}

/** Copy one design file into the task's working-copy folder (once) and
 * return the copy's path. The original is never opened for writing. */
export function ensureWorkingCopy(dataDir: string, taskId: string, original: string): string {
  const dir = workingCopyDir(dataDir, taskId);
  const target = join(dir, basename(original));
  if (!existsSync(target)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    copyFileSync(original, target);
  }
  return target;
}

/** Discard every working copy of one task (Revert). */
export function discardWorkingCopies(dataDir: string, taskId: string): void {
  rmSync(workingCopyDir(dataDir, taskId), { recursive: true, force: true });
}

/** Point every document path in a call's arguments at a working copy, so an
 * Adobe app opens and edits the copy and never the person's original. A
 * path already inside Atomic Edits, or one that is not an existing design
 * file, is left as it is. */
export function redirectToWorkingCopies(
  args: unknown,
  copy: (original: string) => string,
  editsRoot: string,
): { args: unknown; redirected: Array<{ from: string; to: string }> } {
  const redirected: Array<{ from: string; to: string }> = [];
  if (!args || typeof args !== "object" || Array.isArray(args)) return { args, redirected };
  const out: Json = { ...(args as Json) };
  for (const [key, value] of Object.entries(out)) {
    if (typeof value !== "string" || !PATH_KEYS.has(key.toLowerCase())) continue;
    if (!isAbsolute(value) || !DOCUMENT_EXTENSIONS.test(value)) continue;
    const full = resolve(value);
    if (inside(editsRoot, full)) continue;
    let isFile = false;
    try {
      isFile = statSync(full).isFile();
    } catch {
      isFile = false;
    }
    if (!isFile) continue;
    const to = copy(full);
    out[key] = to;
    redirected.push({ from: full, to });
  }
  return { args: out, redirected };
}
