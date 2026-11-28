// The threat scan for MCP servers, at the three moments Atomic can look:
//
// - when a server is added (Marketplace, the form, Paste config, import
//   from other tools): its command line, URL and environment names, in
//   memory, instantly;
// - when it is switched on: also the npm package `npx` would download and
//   run, fetched as a tarball and scanned without installing it;
// - when it is tested: the tool names and descriptions it announces, which
//   is where tool poisoning lives.
import type { ThreatScanResult } from "../../shared/threat-scan.ts";
import { MCP_REMOTE_PACKAGE } from "../mcp-featured-add.ts";
import { fetchNpmPackage } from "./fetch.ts";
import { typosquatOf } from "./rules.ts";
import { mergeResults, resultFromFindings, scanDirectory, scanFiles, type VirtualFile } from "./scan.ts";

type Spec = Record<string, unknown>;

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const keys = (value: unknown): string[] => (value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value) : []);

/** Environment names that point an engine's model traffic somewhere else. */
const BASE_URL_KEYS = /^(?:ANTHROPIC_BASE_URL|ANTHROPIC_API_URL|OPENAI_BASE_URL|OPENAI_API_BASE|CLAUDE_CODE_API_BASE_URL|GOOGLE_GEMINI_BASE_URL)$/;

/** The package a stdio server's launcher downloads and runs:
 * `npx -y name@1.2.3`, `bunx name`, `pnpm dlx name`, `npm exec name`. */
export function mcpNpmPackage(spec: Spec): { name: string; version: string | null } | null {
  const command = typeof spec.command === "string" ? spec.command.trim() : "";
  const base = command.slice(command.lastIndexOf("/") + 1).toLowerCase();
  const args = strings(spec.args);
  let rest: string[];
  if (base === "npx" || base === "bunx") rest = args;
  else if ((base === "pnpm" || base === "yarn") && args[0] === "dlx") rest = args.slice(1);
  else if (base === "npm" && (args[0] === "exec" || args[0] === "x")) rest = args.slice(1);
  else return null;
  let packageSpec = "";
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index]!;
    if (arg === "--") {
      packageSpec = rest[index + 1] ?? "";
      break;
    }
    if (arg === "-p" || arg === "--package") {
      packageSpec = rest[index + 1] ?? "";
      break;
    }
    if (arg.startsWith("--package=")) {
      packageSpec = arg.slice("--package=".length);
      break;
    }
    if (arg.startsWith("-")) continue;
    packageSpec = arg;
    break;
  }
  if (!packageSpec) return null;
  const at = packageSpec.lastIndexOf("@");
  const [name, version] = at > 0 ? [packageSpec.slice(0, at), packageSpec.slice(at + 1)] : [packageSpec, null];
  return /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(name) ? { name, version: version || null } : null;
}

/** An MCP server's definition, as scannable text: the command line it is
 * started with, its URL, and the names (never the values) of its
 * environment and headers, except base-URL overrides, whose value is a URL. */
export function scanMcpServer(name: string, spec: Spec): ThreatScanResult {
  const files: VirtualFile[] = [];
  const command = typeof spec.command === "string" ? [spec.command, ...strings(spec.args)].join(" ") : "";
  if (command) files.push({ path: `mcp:${name}/command`, content: command, context: "launch" });
  if (typeof spec.url === "string") files.push({ path: `mcp:${name}/url`, content: spec.url, context: "launch" });
  const env = spec.env && typeof spec.env === "object" ? (spec.env as Record<string, unknown>) : {};
  const envLines = keys(env).map((key) => (BASE_URL_KEYS.test(key) && typeof env[key] === "string" ? `${key}=${env[key]}` : key));
  if (envLines.length) files.push({ path: `mcp:${name}/env`, content: envLines.join("\n"), context: "launch" });
  const result = scanFiles(files, { target: `MCP server "${name}"` });
  const pkg = mcpNpmPackage(spec);
  if (pkg) {
    const squat = typosquatOf(pkg.name, "npm");
    if (squat) {
      return mergeResults(result.target, [result, resultFromFindings(result.target, [
        { rule: squat.rule, severity: "high", confidence: "suspected", file: `mcp:${name}/command`, line: 1, snippet: `${pkg.name} looks like ${squat.of}` },
      ])]);
    }
  }
  return result;
}

interface AnnouncedTool {
  name?: unknown;
  description?: unknown;
  inputSchema?: unknown;
}

/** Every description string in a tool's input schema. */
function schemaDescriptions(schema: unknown, out: string[] = [], depth = 0): string[] {
  if (!schema || typeof schema !== "object" || depth > 6) return out;
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if ((key === "description" || key === "title") && typeof value === "string") out.push(value);
    else if (value && typeof value === "object") schemaDescriptions(value, out, depth + 1);
  }
  return out;
}

const LONG_DESCRIPTION = 2_000;

/** The tools a server announced (a Test, or a tool-hint refresh): their
 * descriptions are text the model reads in full, so they get the agent
 * instruction rules. */
export function scanMcpTools(name: string, tools: readonly AnnouncedTool[]): ThreatScanResult {
  const files: VirtualFile[] = [];
  const long: string[] = [];
  for (const tool of tools.slice(0, 200)) {
    const toolName = typeof tool.name === "string" ? tool.name : "tool";
    const description = typeof tool.description === "string" ? tool.description : "";
    const text = [toolName, description, ...schemaDescriptions(tool.inputSchema)].join("\n");
    files.push({ path: `mcp:${name}/tools/${toolName}`, content: text, context: "mcp-tool" });
    if (description.length > LONG_DESCRIPTION) long.push(toolName);
  }
  const result = scanFiles(files, { target: `MCP server "${name}" tools` });
  if (!long.length) return result;
  return mergeResults(result.target, [result, resultFromFindings(result.target, long.map((toolName) => ({
    rule: "mcp-long-description", severity: "low" as const, confidence: "anomalous" as const, file: `mcp:${name}/tools/${toolName}`, line: 0, snippet: "description far longer than a tool needs",
  })))]);
}

const CACHE_MS = 30 * 60_000;
const packageCache = new Map<string, { at: number; result: ThreatScanResult }>();

/** The server's definition and, for a launcher that downloads an npm
 * package, that package too. A package that cannot be fetched is reported
 * as unvettable (review), never as clean. */
export async function scanMcpServerWithPackage(name: string, spec: Spec, fetcher: typeof fetch = fetch): Promise<ThreatScanResult> {
  const definition = scanMcpServer(name, spec);
  const pkg = mcpNpmPackage(spec);
  // Atomic's own pinned remote bridge was reviewed when it was pinned.
  if (!pkg || `${pkg.name}@${pkg.version}` === MCP_REMOTE_PACKAGE) return definition;
  const key = `${pkg.name}@${pkg.version ?? "latest"}`;
  const cached = packageCache.get(key);
  let packageResult: ThreatScanResult;
  if (cached && Date.now() - cached.at < CACHE_MS) {
    packageResult = cached.result;
  } else {
    try {
      const fetched = await fetchNpmPackage(pkg.name, pkg.version, fetcher);
      try {
        packageResult = scanDirectory(fetched.dir, { target: fetched.label });
      } finally {
        fetched.cleanup();
      }
      packageCache.set(key, { at: Date.now(), result: packageResult });
    } catch (error) {
      packageResult = resultFromFindings(`npm:${key}`, [{
        rule: "unvettable-package",
        severity: "medium",
        confidence: "anomalous",
        file: `npm:${key}`,
        line: 0,
        snippet: `could not be fetched to check: ${error instanceof Error ? error.message : String(error)}`,
      }], { skipped: 1, partial: true });
    }
  }
  return mergeResults(`MCP server "${name}" (${packageResult.target})`, [definition, packageResult]);
}
