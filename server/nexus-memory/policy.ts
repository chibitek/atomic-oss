// What Atomic may write back to Nexus, and under which scope and surface.
// Pure rules, shared by the writer, the read-back and their tests:
//   - The Private Bot writes to the person's personal scope only, never work.
//   - HIPAA mode keeps memory on this computer: nothing is written, marked
//     as patient data or not. A rule that trusts markers protects only the
//     text someone remembered to mark.
//   - Nothing that looks like a secret is ever uploaded.
//   - Only handoffs, documents and media are uploaded, never source code.

import { extname, basename } from "node:path";
import { redactSecretsInText } from "../../shared/redact.ts";
import { isPersonalBot } from "../../shared/personal-bot.ts";
import { SECRET } from "../threat-scan/rules.ts";

/** Nexus write_source.surface values (Nexus migration 017). */
export type NexusSurface = "atomic-mac" | "atomic-windows" | "atomic-linux" | "atomic-ios" | "vscode" | "cli" | "mochii" | "slack";
export type NexusScope = "work" | "personal";
export type NexusFileKind = "document" | "handoff" | "media" | "attachment";

export function scopeForBot(bot: { personal?: unknown } | null | undefined): NexusScope {
  return isPersonalBot(bot) ? "personal" : "work";
}

/** This computer's own surface. */
export function desktopSurface(platform: NodeJS.Platform = process.platform): NexusSurface {
  if (platform === "win32") return "atomic-windows";
  if (platform === "darwin") return "atomic-mac";
  return "atomic-linux";
}

/** Where a message came from, told apart by how it reached this server. */
export interface RequestOrigin {
  kind: "loopback" | "session" | "assistant";
  /** The assistant's label (Claude Code, VS Code, Cursor...). */
  assistantLabel?: string;
  userAgent?: string;
  /** A guarded relay acting for a person: the Slack worker. */
  relayed?: boolean;
  /** No session, no browser origin: a script or CLI on this machine. */
  viaApi?: boolean;
}

const EDITOR_RE = /\b(vs ?code|visual studio code|cursor|windsurf|antigravity|xcode)\b/i;

export function surfaceForRequest(origin: RequestOrigin, platform: NodeJS.Platform = process.platform): NexusSurface {
  if (origin.relayed) return "slack";
  if (origin.kind === "assistant") return EDITOR_RE.test(origin.assistantLabel ?? "") ? "vscode" : "cli";
  if (origin.kind === "session" && /iPhone|iPad|iOS|CFNetwork|Darwin\/.*Atomic/i.test(origin.userAgent ?? "")) return "atomic-ios";
  if (origin.viaApi) return "cli";
  return desktopSurface(platform);
}

// ── HIPAA ────────────────────────────────────────────────────────────────

export interface HipaaContext {
  /** ATOMIC_HIPAA_MODE on the server. */
  workspace: boolean;
  /** HipaaMode=on in the organization's MDM profile. */
  managed: boolean;
}

/** True when nothing of this bot's may be written to Nexus: the workspace or
 * the organization is in HIPAA mode, or the bot is flagged for HIPAA work. */
export function hipaaModeOn(ctx: HipaaContext, bot?: { hipaa?: unknown } | null): boolean {
  return ctx.workspace || ctx.managed || bot?.hipaa === true;
}

// ── secrets ──────────────────────────────────────────────────────────────

/** True when text carries anything the release scanner or the transcript
 * redactor would treat as a credential. */
export function containsSecret(text: string): boolean {
  if (!text) return false;
  return SECRET.test(text) || redactSecretsInText(text) !== text;
}

/** Text outcomes are written with secrets masked (never the value). */
export function scrubSecrets(text: string): string {
  return redactSecretsInText(text);
}

// ── files ────────────────────────────────────────────────────────────────

const MIME: Record<string, string> = {
  ".md": "text/markdown", ".markdown": "text/markdown", ".txt": "text/plain", ".html": "text/html",
  ".csv": "text/csv", ".json": "application/json", ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".heic": "image/heic",
  ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".ogg": "audio/ogg", ".aac": "audio/aac", ".flac": "audio/flac",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".m4v": "video/x-m4v",
};
const DOC_EXT = new Set([".md", ".markdown", ".txt", ".html", ".pdf", ".docx", ".pptx", ".xlsx", ".csv"]);

export function mimeForPath(path: string): string | null {
  return MIME[extname(path).toLowerCase()] ?? null;
}

export function isMediaMime(mime: string): boolean {
  return /^(image|audio|video)\//.test(mime);
}

export function isTextMime(mime: string): boolean {
  return mime.startsWith("text/") || mime === "application/json";
}

/**
 * Which files a bot wrote are worth keeping in Nexus. Handoffs and documents
 * by where they live or what they are called; media by type. Everything else
 * (source code, config, build output) stays out.
 */
export function classifyBotFile(path: string): { kind: NexusFileKind; mime: string } | null {
  const mime = mimeForPath(path);
  if (!mime) return null;
  const normalized = path.replace(/\\/g, "/");
  if (/(?:^|\/)node_modules\/|(?:^|\/)\.git\//.test(normalized)) return null;
  const name = basename(normalized).toLowerCase();
  const ext = extname(name);
  if (isMediaMime(mime)) return { kind: "media", mime };
  if (!DOC_EXT.has(ext)) return null;
  if (/(?:^|\/)handoffs?\//i.test(normalized) || /handoff/.test(name)) return { kind: "handoff", mime };
  if (/(?:^|\/)(?:reports?|briefs?|docs?|documents?|deliverables?|outputs?)\//i.test(normalized)) return { kind: "document", mime };
  if (/(?:report|brief|summary|memo|proposal|plan|spec|minutes|recap|notes?)\b/.test(name.replace(/[_-]/g, " "))) {
    return { kind: "document", mime };
  }
  return null;
}
