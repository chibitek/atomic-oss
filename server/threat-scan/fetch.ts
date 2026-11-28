// Remote targets for the threat scan: a GitHub repository (or a folder in
// one, or one SKILL.md) and an npm package. The code is downloaded as an
// archive and unpacked into a private temporary folder; nothing is cloned
// with git (no hooks), nothing is installed (no npm, no install scripts),
// and nothing in it is run. Links and devices in the archive are dropped.
//
// GitHub addresses are read with the same parser skill import uses
// (skill-fetch.ts), so "owner/repo", a tree URL and a SKILL.md URL mean the
// same thing in both places.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import * as tar from "tar";

import type { ThreatScanResult } from "../../shared/threat-scan.ts";
import { parseSkillSource } from "../skill-fetch.ts";
import { scanDirectory, scanFiles, type ScanOptions } from "./scan.ts";

const NPM_REGISTRY = "https://registry.npmjs.org";
const NPM_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;
const MAX_NPM_BYTES = 40 * 1_048_576;
const MAX_GITHUB_BYTES = 80 * 1_048_576;
const MAX_RAW_BYTES = 1_048_576;
const MAX_ENTRIES = 20_000;
const DOWNLOAD_TIMEOUT_MS = 45_000;

export type ScanTarget =
  | { kind: "local"; path: string }
  | { kind: "npm"; name: string; version: string | null }
  | { kind: "github"; owner: string; repo: string; ref: string | null; path: string }
  | { kind: "raw"; url: string };

/** What a person or a bot typed, as a target: a folder path, npm:<name>,
 * an @scope/name or bare package name, owner/repo, or a GitHub URL. */
export function parseScanTarget(input: string): ScanTarget | { error: string } {
  const text = input.trim();
  if (!text) return { error: "Give a folder path, a GitHub repository, or an npm package name." };
  if (text === "~" || text.startsWith("~/")) return { kind: "local", path: join(homedir(), text.slice(1)) };
  if (isAbsolute(text)) return { kind: "local", path: text };
  if (/^pypi:/i.test(text)) return { error: "PyPI packages are not fetched yet. Download the source and scan its folder instead." };
  const npm = /^npm:(.+)$/i.exec(text)?.[1]?.trim() ?? (text.startsWith("@") ? text : null);
  if (npm !== null) return npmTarget(npm);
  if (/^(?:https?:\/\/|github\.com\/)/i.test(text) || /^[\w.-]+\/[\w.-]+$/.test(text)) {
    const parsed = parseSkillSource(text.replace(/^github\.com\//i, "https://github.com/"));
    if ("error" in parsed) return { error: "That is not a GitHub repository, folder, or SKILL.md URL." };
    if ("rawUrl" in parsed) return { kind: "raw", url: parsed.rawUrl };
    return { kind: "github", owner: parsed.owner, repo: parsed.repo, ref: parsed.ref ?? null, path: parsed.path };
  }
  return npmTarget(text);
}

function npmTarget(spec: string): ScanTarget | { error: string } {
  const at = spec.lastIndexOf("@");
  const [name, version] = at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : [spec, null];
  if (!NPM_NAME.test(name) || name.length > 214) return { error: `"${spec}" is not an npm package name.` };
  if (version !== null && !/^[\w.+-]{1,64}$/.test(version)) return { error: `"${version}" is not an npm version or tag.` };
  return { kind: "npm", name, version };
}

export function describeTarget(target: ScanTarget): string {
  switch (target.kind) {
    case "local": return target.path;
    case "npm": return `npm:${target.name}${target.version ? `@${target.version}` : ""}`;
    case "github": return `github.com/${target.owner}/${target.repo}${target.ref ? `@${target.ref}` : ""}${target.path ? `/${target.path}` : ""}`;
    case "raw": return target.url;
  }
}

/** One download, read within `maxBytes` and a time limit, never
 * allocating past the cap first. */
async function boundedDownload(url: string, maxBytes: number, fetcher: typeof fetch, accept?: string): Promise<Buffer> {
  const response = await fetcher(url, {
    headers: { "user-agent": "Atomic-threat-scan", ...(accept ? { accept } : {}) },
    redirect: "follow",
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(response.status === 404 ? `not found (${url})` : `download failed with ${response.status} (${url})`);
  }
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`the download is larger than ${Math.round(maxBytes / 1_048_576)} MB`);
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes) throw new Error(`the download is larger than ${Math.round(maxBytes / 1_048_576)} MB`);
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}

/** Unpack a (gzipped) tarball into `dir`, top folder stripped. Only files
 * and folders are written; links, devices and absolute or `..` paths are
 * not (node-tar refuses the last two on its own). */
async function unpack(archive: Buffer, dir: string): Promise<void> {
  let entries = 0;
  await new Promise<void>((done, fail) => {
    const stream = tar.x({
      cwd: dir,
      strip: 1,
      preservePaths: false,
      noChmod: true,
      umask: 0o077,
      filter: (_path, entry) => {
        const type = (entry as { type?: string }).type;
        return ++entries <= MAX_ENTRIES && (type === "File" || type === "OldFile" || type === "ContiguousFile" || type === "Directory");
      },
    });
    stream.on("error", fail);
    stream.on("close", () => done());
    stream.end(archive);
  });
}

export interface FetchedTarget {
  dir: string;
  label: string;
  /** Removes the downloaded files. */
  cleanup(): void;
}

function privateDir(): string {
  return mkdtempSync(join(tmpdir(), "atomic-threat-scan-"));
}

/** The published tarball of an npm package, its integrity checked against
 * what the registry recorded. */
export async function fetchNpmPackage(name: string, version: string | null, fetcher: typeof fetch = fetch): Promise<FetchedTarget> {
  const encoded = name.startsWith("@") ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name);
  const manifestBody = await boundedDownload(`${NPM_REGISTRY}/${encoded}/${encodeURIComponent(version ?? "latest")}`, 4 * 1_048_576, fetcher, "application/json");
  let manifest: { version?: unknown; dist?: { tarball?: unknown; integrity?: unknown } };
  try {
    manifest = JSON.parse(manifestBody.toString("utf8")) as typeof manifest;
  } catch {
    throw new Error(`the npm registry sent an unreadable answer for ${name}`);
  }
  const tarball = typeof manifest.dist?.tarball === "string" ? manifest.dist.tarball : "";
  if (!tarball.startsWith(`${NPM_REGISTRY}/`)) throw new Error(`the npm registry gave no tarball for ${name}`);
  const archive = await boundedDownload(tarball, MAX_NPM_BYTES, fetcher);
  const integrity = typeof manifest.dist?.integrity === "string" ? manifest.dist.integrity : "";
  const sri = /^sha512-(.+)$/.exec(integrity);
  if (sri && createHash("sha512").update(archive).digest("base64") !== sri[1]) {
    throw new Error(`the ${name} tarball does not match the integrity the registry recorded`);
  }
  const dir = privateDir();
  try {
    await unpack(archive, dir);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  const resolved = typeof manifest.version === "string" ? manifest.version : version ?? "latest";
  return { dir, label: `npm:${name}@${resolved}`, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A repository snapshot from GitHub's archive endpoint: the files at one
 * ref, no git history and no git hooks. */
export async function fetchGithubRepo(target: Extract<ScanTarget, { kind: "github" }>, fetcher: typeof fetch = fetch): Promise<FetchedTarget> {
  const ref = target.ref ?? "HEAD";
  const archive = await boundedDownload(
    `https://codeload.github.com/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/tar.gz/${encodeURIComponent(ref)}`,
    MAX_GITHUB_BYTES,
    fetcher,
  );
  const dir = privateDir();
  try {
    await unpack(archive, dir);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  let scanDir = dir;
  if (target.path) {
    scanDir = resolve(dir, target.path);
    if (scanDir !== dir && !scanDir.startsWith(dir + sep)) {
      rmSync(dir, { recursive: true, force: true });
      throw new Error("that folder is outside the repository");
    }
  }
  return { dir: scanDir, label: describeTarget(target), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export interface ScanTargetOptions extends ScanOptions {
  fetch?: typeof fetch;
  /** Whether a local folder may be read; false answers with an error. */
  allowLocal?: (path: string) => boolean;
}

/** Scan whatever `input` names. Remote code is removed again afterwards. */
export async function scanTarget(input: string, options: ScanTargetOptions = {}): Promise<ThreatScanResult | { error: string }> {
  const target = parseScanTarget(input);
  if ("error" in target) return target;
  const fetcher = options.fetch ?? fetch;
  try {
    if (target.kind === "local") {
      let real: string;
      try {
        real = realpathSync(target.path);
      } catch {
        return { error: `There is no folder or file at ${target.path}.` };
      }
      if (options.allowLocal && !options.allowLocal(real)) {
        return { error: "That folder is outside what this bot can reach. Scan a folder in its workspace or a linked repo, or a GitHub or npm name." };
      }
      if (statSync(real).isFile()) {
        const name = real.slice(real.lastIndexOf(sep) + 1);
        return scanFiles([{ path: name, content: readFileSync(real) }], { ...options, target: target.path });
      }
      return scanDirectory(real, { ...options, target: target.path });
    }
    if (target.kind === "raw") {
      const text = await boundedDownload(target.url, MAX_RAW_BYTES, fetcher);
      return scanFiles([{ path: "SKILL.md", content: text }], { ...options, target: target.url });
    }
    const fetched = target.kind === "npm" ? await fetchNpmPackage(target.name, target.version, fetcher) : await fetchGithubRepo(target, fetcher);
    try {
      return scanDirectory(fetched.dir, { ...options, target: fetched.label });
    } finally {
      fetched.cleanup();
    }
  } catch (error) {
    return { error: `Could not fetch ${describeTarget(target)}: ${error instanceof Error ? error.message : String(error)}` };
  }
}
