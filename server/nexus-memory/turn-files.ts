// Which files of a settled turn may go to Nexus. Every path here comes from
// prompt or tool text, which is untrusted, so a path is only accepted inside a
// folder the turn could legitimately have produced it in: Atomic's attachment
// store for the person's uploads, and the turn's own working folders for what
// a bot wrote. Nothing else on the computer is ever read.

import { isAbsolute, relative, resolve, sep } from "node:path";
import { classifyBotFile } from "./policy.ts";

const ATTACHMENT_TAG = /<attached-(?:image|file)\b[^>]*?\bpath="([^"\r\n]*)"(?:[^>]*?\bname="([^"\r\n]*)")?/g;

function unescapeAttribute(value: string): string {
  return value
    .replaceAll("&#10;", "\n")
    .replaceAll("&#13;", "\r")
    .replaceAll("&#9;", "\t")
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
}

/** True when `path` is `root` itself or inside it, after resolving `..`. */
export function isInside(path: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || (!!rel && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

/** The files the person attached to a message, kept only when they are in
 * Atomic's own attachment store. */
export function attachmentPaths(text: string, attachmentsDir: string): Array<{ path: string; name?: string }> {
  const out = new Map<string, string | undefined>();
  for (const match of text.matchAll(ATTACHMENT_TAG)) {
    const path = unescapeAttribute(match[1]!);
    const name = match[2] ? unescapeAttribute(match[2]).split(/[\\/]/).pop()?.trim() : undefined;
    if (isAbsolute(path) && isInside(path, attachmentsDir) && !out.has(resolve(path))) out.set(resolve(path), name || undefined);
  }
  return [...out].map(([path, name]) => ({ path, ...(name ? { name } : {}) }));
}

const FILE_TOOL = /write|edit|create|save|file|export|render|generate|image|screenshot|record|download/i;
const ABS_PATH = /(?:\/|[A-Za-z]:\\)[^\s"'`<>|*?]+\.[A-Za-z0-9]{1,5}\b/g;

/** Paths of handoffs, documents and media named in this turn's file-writing
 * tool calls, kept only inside `roots`. */
export function toolFilePaths(
  activities: Array<{ kind?: string; turnId?: string; tool?: { name?: string; input?: string; ok?: boolean } }>,
  turnId: string,
  roots: string[],
): string[] {
  const out = new Set<string>();
  for (const row of activities) {
    if (row.kind !== "activity" || row.turnId !== turnId || row.tool?.ok === false) continue;
    const name = row.tool?.name ?? "";
    const input = row.tool?.input ?? "";
    if (!FILE_TOOL.test(name) || !input) continue;
    for (const match of input.matchAll(ABS_PATH)) {
      const path = match[0].replace(/[),.;:]+$/, "");
      if (!classifyBotFile(path)) continue;
      if (roots.some((root) => isInside(path, root))) out.add(resolve(path));
    }
  }
  return [...out];
}
