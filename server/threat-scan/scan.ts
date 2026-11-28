// Atomic's threat scan engine: the GitHub threat review skill's mechanical
// checks (rules.ts) run over a folder or an in-memory set of files, in
// code, with no network, no model and nothing from the target executed.
//
// The result is deliberately small: a verdict, a 0-100 score and a capped
// list of findings (rule, severity, file:line, a short masked snippet), so a
// bot that reads it spends a few hundred tokens instead of loading the whole
// review method. The method itself (skills/github-threat-recon) is the
// escalation path, loaded only when this says "review" (tool.ts).
//
// Reading order follows the skill's large-repository priority: agent
// instruction files, then manifests and install-time code, workflows,
// scripts, source, config and docs. Whatever a cap or the deadline leaves
// unread is counted in `coverage`, never silently dropped.
import { lstatSync, openSync, readSync, closeSync, readdirSync } from "node:fs";
import { join } from "node:path";

import {
  THREAT_SEVERITIES,
  threatScore,
  threatVerdict,
  type ThreatConfidence,
  type ThreatFinding,
  type ThreatScanResult,
  type ThreatSeverity,
} from "../../shared/threat-scan.ts";
import { redactSecretsInText } from "../redact.ts";
import {
  SECRET,
  classifyPath,
  installHookFiles,
  isTestPath,
  scanAgentSettings,
  scanPackageJson,
  scanPythonManifest,
  scanText,
  scanWorkflow,
  type FileContext,
  type RuleHit,
} from "./rules.ts";

export interface ScanOptions {
  /** How the target is named in the result. */
  target?: string;
  /** Most files read (default 4,000). */
  maxFiles?: number;
  /** Most bytes read from one text file (default 1 MiB). */
  maxFileBytes?: number;
  /** Most bytes read in total (default 64 MiB). */
  maxTotalBytes?: number;
  /** Stop reading at this time (epoch ms); the rest counts as skipped. */
  deadline?: number;
  /** Most findings listed (default 25); the score counts them all. */
  maxFindings?: number;
  /** Also read installed dependencies (node_modules, virtualenvs). */
  includeDependencies?: boolean;
}

/** A file handed over in memory: a fetched skill, an MCP server's command
 * line, a tool description. */
export interface VirtualFile {
  path: string;
  content: string | Uint8Array;
  /** Overrides the path-based classification. */
  context?: FileContext;
}

const DEFAULTS = { maxFiles: 4_000, maxFileBytes: 1_048_576, maxTotalBytes: 64 * 1_048_576, maxFindings: 25 };
const MAX_WALK = 50_000;
const OVERSIZED_DOC = 1_048_576;

const SKIP_DIRS = new Set([".git", ".hg", ".svn", "__pycache__", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".tox", ".nox", ".cache", ".turbo", ".parcel-cache"]);
const DEPENDENCY_DIRS = new Set(["node_modules", ".venv", "venv", "site-packages", "bower_components", ".pnpm-store", "vendor/bundle"]);

const MEDIA = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|icns|tiff?|heic|psd|woff2?|ttf|otf|eot|mp3|m4a|wav|ogg|flac|aac|mp4|mov|webm|mkv|avi|pdf|sqlite|db)$/i;
const EXECUTABLE = /\.(?:exe|dll|so|dylib|bin|pyc|pyo|class|jar|war|whl|egg|node|wasm|msi|dmg|pkg|deb|rpm|apk|ipa|scr|com|app|o|a|lib|elf)$/i;
const ARCHIVE = /\.(?:zip|tar|gz|tgz|bz2|xz|7z|rar|zst|lz4|cab|iso)$/i;

/** Reading priority, lowest first. */
const PRIORITY: Record<FileContext, number> = {
  agent: 0, "mcp-tool": 0, launch: 0, hook: 1, manifest: 1, workflow: 2, script: 3, code: 4, config: 5, doc: 6, other: 7,
};

const SEVERITY_ORDER: Record<ThreatSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const CONFIDENCE_ORDER: Record<ThreatConfidence, number> = { confirmed: 0, suspected: 1, anomalous: 2 };

function magicBinary(head: Uint8Array): boolean {
  if (head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a) return true; // MZ (PE)
  if (head.length >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) return true; // ELF
  if (head.length >= 4) {
    const word = ((head[0]! << 24) | (head[1]! << 16) | (head[2]! << 8) | head[3]!) >>> 0;
    if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(word)) return true; // Mach-O, fat
  }
  return false;
}

/** Binary by its first bytes. A file named like text (code, docs,
 * config) needs a real binary header or mostly-NUL content: a stray NUL in a
 * string table does not make source unreadable. */
function looksBinary(head: Uint8Array, textName: boolean): boolean {
  if (magicBinary(head)) return true;
  const limit = Math.min(head.length, 8_000);
  let nul = 0;
  for (let index = 0; index < limit; index++) if (head[index] === 0) nul++;
  return textName ? nul > limit * 0.1 : nul > 0;
}

// oxlint-disable-next-line no-misleading-character-class -- variation selectors are matched one by one, never as part of a sequence
const HIDDEN_RUN = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFE00-\uFE0F\uFEFF\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]+/gu;
const SECRET_GLOBAL = new RegExp(SECRET.source, "g");

/** What a snippet may carry out of the scan: secrets masked, invisible
 * characters named instead of passed on (a model must never receive the
 * hidden text it is being warned about), one line, capped. */
export function cleanSnippet(raw: string, cap = 100): string {
  let text = redactSecretsInText(raw).replace(SECRET_GLOBAL, (match) => `${match.slice(0, 4)}…«masked»`);
  text = text.replace(HIDDEN_RUN, (run) => {
    const chars = Array.from(run);
    const first = `U+${chars[0]!.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
    return chars.length === 1 ? `⟨${first}⟩` : `⟨${chars.length} hidden chars from ${first}⟩`;
  });
  // other control characters (escape sequences could restyle a terminal)
  // oxlint-disable-next-line no-control-regex -- control characters are exactly what a snippet must not carry
  text = text.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(text);
  return chars.length > cap ? `${chars.slice(0, cap - 1).join("")}…` : text;
}

interface Entry {
  path: string;
  size: number;
  context: FileContext;
  read(limit: number): Uint8Array | null;
}

class Collector {
  readonly findings: ThreatFinding[] = [];
  private readonly seen = new Set<string>();
  files = 0;
  bytes = 0;
  skipped = 0;
  partial = false;

  add(path: string, context: FileContext, hits: RuleHit[]): void {
    const downgrade = context !== "hook" && context !== "launch" && context !== "mcp-tool" && isTestPath(path);
    for (const hit of hits) {
      let severity = hit.severity;
      let confidence = hit.confidence;
      if (downgrade && SEVERITY_ORDER[severity] < SEVERITY_ORDER.medium) {
        severity = "medium";
        confidence = "suspected";
      }
      const key = `${hit.rule}\u0000${path}\u0000${hit.line}`;
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      this.findings.push({ rule: hit.rule, severity, confidence, file: path, line: hit.line, snippet: cleanSnippet(hit.snippet) });
    }
  }

  result(target: string, maxFindings: number): ThreatScanResult {
    const sorted = [...this.findings].sort((a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      CONFIDENCE_ORDER[a.confidence] - CONFIDENCE_ORDER[b.confidence] ||
      a.file.localeCompare(b.file) || a.line - b.line);
    const counts = Object.fromEntries(THREAT_SEVERITIES.map((severity) => [severity, 0])) as Record<ThreatSeverity, number>;
    for (const finding of sorted) counts[finding.severity]++;
    return {
      target,
      verdict: threatVerdict(sorted),
      score: threatScore(sorted),
      counts,
      findings: sorted.slice(0, maxFindings),
      omitted: Math.max(0, sorted.length - maxFindings),
      coverage: { files: this.files, bytes: this.bytes, skipped: this.skipped, partial: this.partial || this.skipped > 0 },
    };
  }
}

/** Every rule that applies to one file. */
function scanEntry(entry: Entry, collector: Collector, options: Required<Pick<ScanOptions, "maxFileBytes">>): number {
  const { path, context, size } = entry;
  if (MEDIA.test(path)) return 0;
  const head = entry.read(Math.min(size, 8_192));
  if (!head) {
    collector.skipped++;
    return 0;
  }
  collector.files++;
  if (EXECUTABLE.test(path) || (head.length && looksBinary(head, context !== "other"))) {
    if (ARCHIVE.test(path) && !magicBinary(head)) {
      collector.add(path, context, [{ rule: "archive-file", severity: "low", confidence: "anomalous", line: 0, snippet: `${size} bytes` }]);
    } else {
      collector.add(path, context, [{ rule: "binary-file", severity: "medium", confidence: "suspected", line: 0, snippet: `${size} bytes, cannot be reviewed as text` }]);
    }
    collector.bytes += head.length;
    return head.length;
  }
  if (ARCHIVE.test(path)) {
    collector.add(path, context, [{ rule: "archive-file", severity: "low", confidence: "anomalous", line: 0, snippet: `${size} bytes` }]);
  }
  const hits: RuleHit[] = [];
  if (context === "doc" && size > OVERSIZED_DOC && /\.(?:md|markdown|mdx|rst|txt|adoc)$/i.test(path)) {
    hits.push({ rule: "oversized-doc", severity: "high", confidence: "suspected", line: 0, snippet: `${size} bytes of documentation (padding defeats scanners)` });
  }
  const body = size > head.length ? entry.read(Math.min(size, options.maxFileBytes)) : head;
  if (!body) {
    collector.skipped++;
    collector.add(path, context, hits);
    return 0;
  }
  if (size > options.maxFileBytes) collector.partial = true;
  const text = Buffer.from(body).toString("utf8");
  hits.push(...scanText({ path, text, context }));
  const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (base === "package.json") hits.push(...scanPackageJson(text));
  if (/^requirements[\w.-]*\.txt$/.test(base) || base === "pyproject.toml") hits.push(...scanPythonManifest(base === "pyproject.toml" ? pyprojectDependencies(text) : text));
  if (context === "workflow") hits.push(...scanWorkflow(text));
  if (context === "agent") hits.push(...scanAgentSettings(path, text));
  collector.add(path, context, hits);
  collector.bytes += body.length;
  return body.length;
}

/** The dependency lines of a pyproject.toml, one per line, for the
 * requirements scan. */
function pyprojectDependencies(text: string): string {
  const out: string[] = [];
  for (const block of text.matchAll(/^\s*(?:dependencies|requires)\s*=\s*\[([\s\S]*?)\]/gm)) {
    for (const item of block[1]!.matchAll(/["']([^"']+)["']/g)) out.push(item[1]!);
  }
  return out.join("\n");
}

function run(entries: Entry[], options: ScanOptions, target: string): ThreatScanResult {
  const settings = { ...DEFAULTS, ...Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) } as typeof DEFAULTS & ScanOptions;
  const collector = new Collector();
  const ordered = [...entries].sort((a, b) =>
    PRIORITY[a.context] - PRIORITY[b.context] || a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path));
  let total = 0;
  for (const entry of ordered) {
    if (collector.files >= settings.maxFiles || total >= settings.maxTotalBytes || (settings.deadline !== undefined && Date.now() > settings.deadline)) {
      collector.skipped++;
      continue;
    }
    total += scanEntry(entry, collector, settings);
  }
  return collector.result(target, settings.maxFindings);
}

/** Install-time code a package.json points at, so it is read as such. */
function hookFilesOf(entries: Entry[]): Set<string> {
  const hooks = new Set<string>();
  for (const entry of entries) {
    if (!/(^|\/)package\.json$/.test(entry.path) || entry.path.includes("node_modules/")) continue;
    const body = entry.read(Math.min(entry.size, 1_048_576));
    if (!body) continue;
    for (const file of installHookFiles(entry.path, Buffer.from(body).toString("utf8"))) hooks.add(file);
  }
  return hooks;
}

/** Scan files already in memory. */
export function scanFiles(files: readonly VirtualFile[], options: ScanOptions = {}): ThreatScanResult {
  const bytes = (content: string | Uint8Array) => (typeof content === "string" ? Buffer.from(content, "utf8") : content);
  const raw = files.map((file) => {
    const data = bytes(file.content);
    return { path: file.path.replace(/\\/g, "/").replace(/^\.?\/+/, ""), size: data.length, context: "other" as FileContext, read: (limit: number) => data.subarray(0, limit), fixed: file.context };
  });
  const hooks = hookFilesOf(raw);
  const entries = raw.map((entry) => ({ ...entry, context: entry.fixed ?? classifyPath(entry.path, hooks) }));
  return run(entries, options, options.target ?? "files");
}

/** Scan a folder on this machine. Symbolic links are never followed, and
 * nothing in the folder is run. */
export function scanDirectory(root: string, options: ScanOptions = {}): ThreatScanResult {
  const entries: Entry[] = [];
  const stack: string[] = [""];
  let walked = 0;
  let unwalked = 0;
  while (stack.length) {
    const relative = stack.pop()!;
    let names: string[];
    try {
      names = readdirSync(join(root, relative));
    } catch {
      unwalked++;
      continue;
    }
    for (const name of names) {
      if (++walked > MAX_WALK) {
        unwalked++;
        continue;
      }
      const path = relative ? `${relative}/${name}` : name;
      let stat;
      try {
        stat = lstatSync(join(root, path));
      } catch {
        unwalked++;
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue;
        if (!options.includeDependencies && DEPENDENCY_DIRS.has(name)) continue;
        stack.push(path);
        continue;
      }
      if (!stat.isFile()) continue;
      const absolute = join(root, path);
      entries.push({
        path,
        size: stat.size,
        context: "other",
        read(limit: number) {
          let fd: number | null = null;
          try {
            fd = openSync(absolute, "r");
            const buffer = Buffer.alloc(limit);
            const length = readSync(fd, buffer, 0, limit, 0);
            return buffer.subarray(0, length);
          } catch {
            return null;
          } finally {
            if (fd !== null) closeSync(fd);
          }
        },
      });
    }
  }
  const hooks = hookFilesOf(entries);
  for (const entry of entries) entry.context = classifyPath(entry.path, hooks);
  const result = run(entries, options, options.target ?? root);
  if (unwalked) {
    result.coverage.skipped += unwalked;
    result.coverage.partial = true;
  }
  return result;
}

/** A result made of findings a caller established itself. */
export function resultFromFindings(target: string, findings: ThreatFinding[], coverage: Partial<ThreatScanResult["coverage"]> = {}): ThreatScanResult {
  const counts = Object.fromEntries(THREAT_SEVERITIES.map((severity) => [severity, findings.filter((finding) => finding.severity === severity).length])) as Record<ThreatSeverity, number>;
  return {
    target,
    verdict: threatVerdict(findings),
    score: threatScore(findings),
    counts,
    findings: findings.map((finding) => ({ ...finding, snippet: cleanSnippet(finding.snippet) })),
    omitted: 0,
    coverage: { files: 0, bytes: 0, skipped: 0, partial: false, ...coverage },
  };
}

/** Several results as one (a server's command line plus its package, for
 * example), findings re-ranked and re-capped. */
export function mergeResults(target: string, results: readonly ThreatScanResult[], maxFindings = DEFAULTS.maxFindings): ThreatScanResult {
  const findings = results.flatMap((result) => result.findings);
  const hidden = results.reduce((sum, result) => sum + result.omitted, 0);
  const sorted = findings.sort((a, b) =>
    SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || CONFIDENCE_ORDER[a.confidence] - CONFIDENCE_ORDER[b.confidence]);
  const counts = Object.fromEntries(THREAT_SEVERITIES.map((severity) => [severity, results.reduce((sum, result) => sum + result.counts[severity], 0)])) as Record<ThreatSeverity, number>;
  const verdicts = [...results.map((result) => result.verdict), threatVerdict(sorted)];
  return {
    target,
    verdict: verdicts.includes("block") ? "block" : verdicts.includes("review") ? "review" : "clean",
    score: Math.min(100, results.reduce((sum, result) => sum + result.score, 0)),
    counts,
    findings: sorted.slice(0, maxFindings),
    omitted: hidden + Math.max(0, sorted.length - maxFindings),
    coverage: {
      files: results.reduce((sum, result) => sum + result.coverage.files, 0),
      bytes: results.reduce((sum, result) => sum + result.coverage.bytes, 0),
      skipped: results.reduce((sum, result) => sum + result.coverage.skipped, 0),
      partial: results.some((result) => result.coverage.partial),
    },
  };
}
