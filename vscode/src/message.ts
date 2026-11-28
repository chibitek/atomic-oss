// The text a bot receives when code is sent from the editor.

export const MAX_CODE_BYTES = 40 * 1024;

export interface CodeSource {
  /** Workspace-relative when the file is in the workspace, else absolute. */
  path: string;
  languageId: string;
  code: string;
  /** 1-based, inclusive. Absent when the whole file is sent. */
  startLine?: number;
  endLine?: number;
}

export interface WorkspaceContext {
  folder?: string;
  remote?: string;
  branch?: string;
}

/** Drops any user:password@ so credentials in a remote URL never reach a bot. */
export function sanitizeRemote(remote: string): string {
  const trimmed = remote.trim();
  try {
    const url = new URL(trimmed);
    if (url.password || (/^https?:$/.test(url.protocol) && url.username)) {
      url.username = "";
      url.password = "";
    }
    return url.toString().replace(/\/$/, "");
  } catch {
    return trimmed;
  }
}

export function workspaceContextLines(context: WorkspaceContext | undefined): string[] {
  if (!context?.folder) return [];
  const lines = [`Repository: ${context.folder}`];
  if (context.remote) lines.push(`Git remote: ${sanitizeRemote(context.remote)}`);
  if (context.branch) lines.push(`Branch: ${context.branch}`);
  return lines;
}

/** Cuts at a line boundary under the byte cap, never inside a UTF-8 sequence. */
export function truncateCode(code: string, maxBytes: number = MAX_CODE_BYTES): { code: string; truncated: boolean; totalBytes: number } {
  const bytes = Buffer.byteLength(code, "utf8");
  if (bytes <= maxBytes) return { code, truncated: false, totalBytes: bytes };
  let cut = Buffer.from(code, "utf8").subarray(0, maxBytes).toString("utf8");
  if (cut.endsWith("�")) cut = cut.slice(0, -1);
  const lastNewline = cut.lastIndexOf("\n");
  if (lastNewline > 0) cut = cut.slice(0, lastNewline);
  return { code: cut, truncated: true, totalBytes: bytes };
}

function fence(code: string): string {
  let longest = 2;
  for (const run of code.match(/`{3,}/g) ?? []) longest = Math.max(longest, run.length);
  return "`".repeat(longest + 1);
}

export function buildCodeMessage(source: CodeSource, instruction: string | undefined, context?: WorkspaceContext): string {
  const { code, truncated, totalBytes } = truncateCode(source.code);
  const shownLines = code.split("\n").length;
  const range = source.startLine !== undefined && source.endLine !== undefined
    ? source.startLine === source.endLine ? `line ${source.startLine}` : `lines ${source.startLine}-${source.endLine}`
    : "whole file";
  const ask = instruction?.trim() || "Please review this code.";
  const marker = fence(code);
  const lines = [
    ask,
    "",
    ...workspaceContextLines(context),
    `File: ${source.path} (${range})`,
    `Language: ${source.languageId}`,
    "",
    `${marker}${source.languageId}`,
    code,
    marker,
  ];
  if (truncated) {
    const firstShown = source.startLine ?? 1;
    lines.push(
      "",
      `Note: truncated to the first ${shownLines} lines (lines ${firstShown}-${firstShown + shownLines - 1}, about ${Math.round(Buffer.byteLength(code, "utf8") / 1024)} KB of ${Math.round(totalBytes / 1024)} KB). Ask for the rest if you need it; the full file is at the path above.`,
    );
  }
  return lines.join("\n");
}

export function buildAskMessage(question: string, context?: WorkspaceContext): string {
  const contextLines = workspaceContextLines(context);
  return contextLines.length ? `${question.trim()}\n\n${contextLines.join("\n")}` : question.trim();
}

export function threadTitle(text: string): string {
  const firstLine = text.trim().split("\n")[0] ?? "";
  return firstLine.length > 60 ? `${firstLine.slice(0, 57)}...` : firstLine;
}

/** A chat request with any files or ranges attached to it. */
export function buildChatMessage(prompt: string, sources: CodeSource[], context?: WorkspaceContext): string {
  const lines = [prompt.trim() || "Please review the attached code."];
  const contextLines = workspaceContextLines(context);
  if (contextLines.length) lines.push("", ...contextLines);
  for (const source of sources) {
    const { code, truncated } = truncateCode(source.code);
    const range = source.startLine !== undefined && source.endLine !== undefined
      ? source.startLine === source.endLine ? `line ${source.startLine}` : `lines ${source.startLine}-${source.endLine}`
      : "whole file";
    const marker = fence(code);
    lines.push("", `File: ${source.path} (${range})`, `${marker}${source.languageId}`, code, marker);
    if (truncated) lines.push(`Note: truncated; the full file is at ${source.path}.`);
  }
  return lines.join("\n");
}

/** What the chat composer sends: the text, any attached code, and (for a new thread) the workspace. */
export function composeMessage(text: string, sources: CodeSource[], context?: WorkspaceContext): string {
  return sources.length ? buildChatMessage(text, sources, context) : buildAskMessage(text, context);
}

function rangeLabel(source: CodeSource): string {
  if (source.startLine === undefined || source.endLine === undefined) return "";
  return source.startLine === source.endLine ? `:${source.startLine}` : `:${source.startLine}-${source.endLine}`;
}

/** The chip shown above the composer for an attached file or selection. */
export function attachmentChip(source: CodeSource): { label: string; detail: string } {
  const name = source.path.split(/[\\/]/).pop() || source.path;
  const bytes = Buffer.byteLength(source.code, "utf8");
  const detail = bytes > MAX_CODE_BYTES ? `${source.path}${rangeLabel(source)} (first ${MAX_CODE_BYTES / 1024} KB sent)` : `${source.path}${rangeLabel(source)}`;
  return { label: `${name}${rangeLabel(source)}`, detail };
}
