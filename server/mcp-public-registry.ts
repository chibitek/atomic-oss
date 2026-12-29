// Settings > Marketplace browsing of the public MCP Registry
// (https://registry.modelcontextprotocol.io, public, no key), restored at
// Erick's request on 2026-12-21 after its 2026-10-02 removal. This module
// fetches and normalizes registry pages and turns one entry into a
// config.json `mcpServers` entry: a remote address, or an npm, PyPI or Docker
// package with the launch arguments its author declared. Adding goes through the same rules as
// every other MCP server: the entry is saved switched off, the route runs
// Atomic's threat scan and the organisation policy check first, secrets are
// kept in its env or headers like any other server's, and nothing here logs
// a value. An entry whose remote URL is one of Atomic's featured servers is
// labelled Official and added the featured way; every other entry is
// Community: published by its author, not verified by Atomic.
import { featuredMcpIcon, MCP_FEATURED } from "../shared/mcp-featured.ts";
import { REMOVED_INTEGRATION_KEY } from "../shared/removed-integration.ts";
import { freeMcpName, MCP_REMOTE_PACKAGE } from "./mcp-featured-add.ts";
import { launcherArgs, npmTarget, serverEnvName, type LauncherKind } from "./mcp-registry-launch.ts";

export { MCP_REMOTE_PACKAGE };

export const MCP_REGISTRY_BASE = "https://registry.modelcontextprotocol.io";

const CACHE_MS = 60 * 60 * 1000;
const CACHE_MAX = 200;
const TIMEOUT_MS = 8_000;
const PAGE_SIZE = 30;
const WORD_PAGE_SIZE = 100;
const MAX_QUERY_WORDS = 4;
const OFFICIAL = "io.modelcontextprotocol.registry/official";
/** Removed from Atomic for good (docs/chibitek/marketplace-vendors.md). */
const REFUSED = new RegExp(REMOVED_INTEGRATION_KEY, "i");

export const REGISTRY_OFFLINE_MESSAGE = "The MCP Registry could not be reached. Check your internet connection and try again.";

export class RegistryUnavailableError extends Error {
  constructor() {
    super(REGISTRY_OFFLINE_MESSAGE);
    this.name = "RegistryUnavailableError";
  }
}

/** One value the person has to supply before a server can run: an
 * environment variable or a launch argument for a local package, a header or
 * a part of the address for a remote. */
export interface RegistryInput {
  kind: "env" | "header" | "url" | "arg";
  name: string;
  description?: string;
  required: boolean;
  secret: boolean;
  /** Filled in for the person, who may change it. */
  default?: string;
  choices?: string[];
}

export type RegistryInstallKind = "remote" | "npm" | "pypi" | "docker";

/** One launch argument. `value` is literal text, or a template whose
 * {placeholders} are named in `inputs`; an argument whose inputs were all
 * left empty is dropped, with its flag. */
export interface RegistryArgument {
  flag?: string;
  value?: string;
  inputs: RegistryInput[];
}

export interface RegistryRemote {
  type: "http" | "sse";
  /** May hold {placeholders}, each named in `variables`. */
  url: string;
  variables: RegistryInput[];
  headers: Array<RegistryInput & { template?: string; fixed?: string }>;
}

export interface RegistryPackage {
  registryType: string;
  identifier: string;
  version?: string;
  transport?: string;
  runtimeHint?: string;
  env: Array<RegistryInput & { fixed?: string }>;
  /** For the launcher (npx, uvx, docker run), before the package name. */
  runtimeArguments: RegistryArgument[];
  /** For the server itself, after the package name. */
  packageArguments: RegistryArgument[];
}

export interface RegistryServer {
  /** The registry name, e.g. com.notion/mcp */
  id: string;
  name: string;
  title: string;
  description: string;
  publisher: string;
  version: string;
  repositoryUrl?: string;
  websiteUrl?: string;
  remotes: RegistryRemote[];
  packages: RegistryPackage[];
  iconUrl?: string;
  /** Featured id when this entry is one of the featured services. */
  featured?: string;
  /** True when the entry is one of Atomic's featured, vendor-run servers
   * (matched by remote URL). Everything else is Community. */
  official: boolean;
  /** How Atomic would run it, or null when it cannot add it automatically. */
  install: RegistryInstallKind | null;
  /** What the install needs from the person (required ones first). */
  inputs: RegistryInput[];
}

export interface RegistryPage {
  servers: RegistryServer[];
  nextCursor?: string;
}

type Fetch = typeof fetch;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
function httpsUrl(value: unknown): string | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

const normUrl = (value: string) => value.replace(/\/+$/, "");
/** Featured services by their remote URL: the catalog carries no registry
 * names, and the URL is what Atomic actually connects to. */
const featuredByUrl = new Map(MCP_FEATURED.map((server) => [normUrl(server.url), server]));

/** "io.github.acme/thing" -> "acme", "com.notion/mcp" -> "notion.com". */
export function publisherFor(name: string): string {
  const namespace = name.split("/")[0] ?? name;
  if (namespace.startsWith("io.github.")) return namespace.slice("io.github.".length);
  return namespace.split(".").reverse().join(".");
}

/** "notion-mcp-server" -> "Notion Mcp Server" when the entry has no title. */
function titleFor(name: string): string {
  const leaf = name.split("/").pop() ?? name;
  return leaf.split(/[-_.]+/).filter(Boolean).map((word) => word[0]!.toUpperCase() + word.slice(1)).join(" ") || name;
}

function githubOwner(repositoryUrl: string | undefined): string | undefined {
  if (!repositoryUrl) return undefined;
  const match = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})(?:\/|$)/.exec(repositoryUrl);
  return match?.[1];
}

const PLACEHOLDER = /\{([^{}]+)\}/g;
const hasPlaceholder = (value: string) => /\{[^{}]+\}/.test(value);

function input(kind: RegistryInput["kind"], raw: unknown, fallbackName?: string): RegistryInput | null {
  const item = record(raw);
  const name = text(item.name) ?? fallbackName;
  if (!name) return null;
  const description = text(item.description);
  const choices = Array.isArray(item.choices) ? item.choices.filter((choice): choice is string => typeof choice === "string").slice(0, 50) : [];
  return {
    kind,
    name,
    ...(description ? { description: description.slice(0, 300) } : {}),
    required: item.isRequired === true,
    secret: item.isSecret === true || ((kind === "url" || kind === "arg") && SECRET_NAME.test(name)),
    ...(text(item.default) ? { default: text(item.default) } : {}),
    ...(choices.length ? { choices } : {}),
  };
}

/** The inputs behind a template's {placeholders}. One the entry does not
 * describe is still asked for: without it the value is not usable. */
function placeholders(kind: RegistryInput["kind"], template: string, variables: unknown): RegistryInput[] {
  const described = record(variables);
  return [...new Set([...template.matchAll(PLACEHOLDER)].map((match) => match[1]!))]
    .map((name) => input(kind, { isRequired: true, ...record(described[name]), name })!);
}
/** Authors often leave a key in an address or argument unmarked. */
const SECRET_NAME = /(?:^|api|access|private|secret|auth|license|service)[_-]?key$|token$|secret$|passw(?:or)?d$|credentials?$/i;

/** Values are shared by name, so a value that is secret in one place of an
 * entry is secret in all of them. */
function shareSecrets(names: string[], inputs: RegistryInput[]): void {
  for (const item of inputs) if (names.includes(item.name)) item.secret = true;
}

function remotes(raw: unknown): RegistryRemote[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const item = record(entry);
    const template = text(item.url);
    if (!template) return [];
    const variables = placeholders("url", template, item.variables);
    // Checked again with the person's own values before anything is saved.
    const url = variables.length ? (httpsUrl(template.replace(PLACEHOLDER, "1")) ? template : undefined) : httpsUrl(template);
    if (!url || (!variables.length && /[{}]|%7B|%7D/i.test(url))) return [];
    const type = item.type === "sse" ? "sse" : item.type === "streamable-http" ? "http" : null;
    if (!type) return [];
    const headers = Array.isArray(item.headers)
      ? item.headers.flatMap((header) => {
        const parsed = input("header", header);
        const value = text(record(header).value);
        return parsed ? [{ ...parsed, ...(value ? hasPlaceholder(value) ? { template: value } : { fixed: value } : {}) }] : [];
      })
      : [];
    shareSecrets(headers.filter((header) => header.secret).flatMap((header) => [header.name, ...[...("template" in header ? header.template ?? "" : "").matchAll(PLACEHOLDER)].map((match) => match[1]!)]), variables);
    return [{ type, url, variables, headers }];
  });
}

function launchArguments(raw: unknown): RegistryArgument[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): RegistryArgument[] => {
    const item = record(entry);
    const flag = item.type === "named" ? text(item.name) : undefined;
    if (item.type === "named" && !flag) return [];
    const value = text(item.value);
    if (value) return [{ ...(flag ? { flag } : {}), value, inputs: hasPlaceholder(value) ? placeholders("arg", value, item.variables) : [] }];
    const required = item.isRequired === true;
    if (flag && item.format === "boolean") return required || text(item.default) === "true" ? [{ flag, inputs: [] }] : [];
    // "-i", "--rm": a switch that takes nothing.
    if (flag && !required && !text(item.description) && !text(item.valueHint) && !text(item.default) && !text(item.format)) return [{ flag, inputs: [] }];
    // The program has its own default for an optional argument.
    if (!required && text(item.default)) return [];
    const name = flag ?? text(item.valueHint) ?? text(item.name) ?? "value";
    const asked = input("arg", { ...item, name })!;
    return [{ ...(flag ? { flag } : {}), value: `{${name}}`, inputs: [asked] }];
  });
}

function packages(raw: unknown): RegistryPackage[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const item = record(entry);
    const registryType = text(item.registryType);
    const identifier = text(item.identifier);
    if (!registryType || !identifier) return [];
    const env = Array.isArray(item.environmentVariables)
      ? item.environmentVariables.flatMap((variable) => {
        const parsed = input("env", variable);
        const value = text(record(variable).value);
        return parsed ? [{ ...parsed, ...(value && !hasPlaceholder(value) ? { fixed: value } : {}) }] : [];
      })
      : [];
    const [runtimeArguments, packageArguments] = [launchArguments(item.runtimeArguments), launchArguments(item.packageArguments)];
    const inputs = [...runtimeArguments, ...packageArguments].flatMap((argument) => argument.inputs);
    shareSecrets([...env, ...inputs].filter((value) => value.secret).map((value) => value.name), inputs);
    return [{
      registryType,
      identifier,
      ...(text(item.version) ? { version: text(item.version) } : {}),
      ...(text(record(item.transport).type) ? { transport: text(record(item.transport).type) } : {}),
      ...(text(item.runtimeHint) ? { runtimeHint: text(item.runtimeHint) } : {}),
      env,
      runtimeArguments,
      packageArguments,
    }];
  });
}

const SAFE_PACKAGE = /^(@[a-z0-9][\w.-]*\/)?[A-Za-z0-9][\w.-]*$/;
const SAFE_VERSION = /^[\w.+-]{1,64}$/;
const SAFE_IMAGE = /^[a-z0-9][a-z0-9._:/-]*[a-z0-9](?::[\w.-]{1,128})?(?:@sha256:[a-f0-9]{64})?$/i;
/** Atomic can start this package with the options its entry asks for, and
 * without a secret on a command line, where it would be saved in the clear. */
const launchable = (kind: LauncherKind, pkg: RegistryPackage) =>
  pkg.env.every((variable) => serverEnvName(kind, variable.name)) &&
  ![...pkg.runtimeArguments, ...pkg.packageArguments].some((argument) => needsSecret(argument.inputs)) &&
  launcherArgs(kind, pkg.runtimeArguments.flatMap((argument) => [argument.flag, argument.value?.replace(PLACEHOLDER, "x")]).filter((part) => part !== undefined), pkg.identifier, pkg.identifier) !== null;
const needsSecret = (inputs: RegistryInput[]) => inputs.some((item) => item.secret && item.required);

type Plan =
  | { kind: "remote"; remote: RegistryRemote; oauth: boolean }
  | { kind: "npm" | "pypi" | "docker"; pkg: RegistryPackage };

/** Remote first (nothing to install; one with a plain address before one that
 * needs parts filled in), then npm, then PyPI, then Docker, which only a
 * computer with Docker can run. A remote whose
 * headers are all optional is assumed to sign in with OAuth, so it runs
 * through the mcp-remote bridge; one that requires a header (an API key) is
 * kept as a plain URL entry with that header. */
function installPlan(server: Pick<RegistryServer, "remotes" | "packages">): Plan | null {
  const remote = server.remotes.filter((item) => !item.variables.some((variable) => variable.secret)).sort((a, b) =>
    Number(a.variables.length > 0) - Number(b.variables.length > 0) || Number(a.type === "sse") - Number(b.type === "sse"))[0];
  if (remote) return { kind: "remote", remote, oauth: !remote.headers.some((header) => header.required || header.fixed) };
  const stdio = (item: RegistryPackage) => !item.transport || item.transport === "stdio";
  const npm = server.packages.find((item) => item.registryType === "npm" && stdio(item) && SAFE_PACKAGE.test(item.identifier) && npmTarget(item.identifier, item.version) !== null && launchable("npm", item));
  if (npm) return { kind: "npm", pkg: npm };
  const pypi = server.packages.find((item) => item.registryType === "pypi" && stdio(item) && SAFE_PACKAGE.test(item.identifier) && launchable("pypi", item));
  if (pypi) return { kind: "pypi", pkg: pypi };
  const docker = server.packages.find((item) => (item.registryType === "oci" || item.registryType === "docker")
    && stdio(item) && SAFE_IMAGE.test(item.identifier) && launchable("docker", item));
  if (docker) return { kind: "docker", pkg: docker };
  return null;
}

function planInputs(plan: Plan | null): RegistryInput[] {
  if (!plan) return [];
  const list: RegistryInput[] = plan.kind === "remote"
    ? [...plan.remote.variables, ...(plan.oauth ? [] : plan.remote.headers.filter((header) => !header.fixed).map(({ template: _template, ...header }) => header))]
    : [
      ...[...plan.pkg.runtimeArguments, ...plan.pkg.packageArguments].flatMap((argument) => argument.inputs),
      ...plan.pkg.env.filter((variable) => !variable.fixed).map(({ fixed: _fixed, ...variable }) => variable),
    ];
  // One answer serves every place that names it.
  const byName = new Map<string, RegistryInput>();
  for (const item of list) {
    if (item.secret && (item.kind === "arg" || item.kind === "url")) continue; // optional: never on a command line or in an address
    const known = byName.get(item.name);
    byName.set(item.name, known ? { ...known, required: known.required || item.required, secret: known.secret || item.secret } : item);
  }
  return [...byName.values()].sort((a, b) => Number(b.required) - Number(a.required));
}

/** One registry list entry to the shape the renderer shows, or null when it
 * is not the latest version or not usable at all. */
export function normalizeRegistryEntry(raw: unknown): RegistryServer | null {
  const entry = record(raw);
  const server = record(entry.server);
  const meta = record(record(entry._meta)[OFFICIAL]);
  if (meta.isLatest === false) return null;
  if (typeof meta.status === "string" && meta.status !== "active") return null;
  const name = text(server.name);
  if (!name || REFUSED.test(JSON.stringify([name, server.remotes, server.packages]))) return null;
  const repositoryUrl = httpsUrl(record(server.repository).url);
  const websiteUrl = httpsUrl(server.websiteUrl);
  const remoteList = remotes(server.remotes);
  const selectedRemote = installPlan({ remotes: remoteList, packages: [] });
  const featured = selectedRemote?.kind === "remote" ? featuredByUrl.get(normUrl(selectedRemote.remote.url)) : undefined;
  const icons = Array.isArray(server.icons) ? server.icons : [];
  const registryIcon = icons.map((icon) => httpsUrl(record(icon).src)).find(Boolean);
  const owner = githubOwner(repositoryUrl);
  const iconUrl = featured
    ? featuredMcpIcon(featured.id)
    : registryIcon ?? (owner ? `https://github.com/${owner}.png?size=64` : undefined);
  const normalized = {
    id: name,
    name,
    title: text(server.title) ?? featured?.name ?? titleFor(name),
    description: (text(server.description) ?? "").slice(0, 400),
    publisher: publisherFor(name),
    version: text(server.version) ?? "",
    ...(repositoryUrl ? { repositoryUrl } : {}),
    ...(websiteUrl ? { websiteUrl } : {}),
    remotes: remoteList,
    packages: packages(server.packages),
    ...(iconUrl ? { iconUrl } : {}),
    ...(featured ? { featured: featured.id } : {}),
    official: Boolean(featured),
  };
  const plan = installPlan(normalized);
  return { ...normalized, install: plan?.kind ?? null, inputs: planInputs(plan) };
}

/** Normalize a page: latest versions only, one card per server name. */
export function normalizeRegistryPage(body: unknown): RegistryPage {
  const page = record(body);
  const seen = new Set<string>();
  const servers: RegistryServer[] = [];
  for (const raw of Array.isArray(page.servers) ? page.servers : []) {
    const server = normalizeRegistryEntry(raw);
    if (!server || seen.has(server.id)) continue;
    seen.add(server.id);
    servers.push(server);
  }
  const nextCursor = text(record(page.metadata).nextCursor);
  return { servers, ...(nextCursor ? { nextCursor } : {}) };
}

/** The registry matches a search against server names only, as one piece of
 * text, so "google drive" finds nothing. These are the words of a search,
 * and the names people write them as. */
function queryWords(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1))].slice(0, MAX_QUERY_WORDS);
}

const mentions = (server: RegistryServer, words: string[]) => {
  const all = `${server.name} ${server.title} ${server.description}`.toLowerCase();
  return words.filter((word) => all.includes(word)).length;
};

/** Entries that hold the most words first, then the ones whose own name (not
 * their author's) holds them, then the vendor's own server, then the ones
 * Atomic can add. */
function closestFirst(servers: RegistryServer[], words: string[]): RegistryServer[] {
  const score = (server: RegistryServer) => {
    const leaf = `${server.name.split("/").pop()} ${server.title}`.toLowerCase();
    return mentions(server, words) * 100 + words.filter((word) => leaf.includes(word)).length * 10 + Number(server.official) * 5 + Number(server.install !== null);
  };
  return servers.map((server) => ({ server, value: score(server) })).sort((a, b) => b.value - a.value).map((item) => item.server);
}

export interface McpPublicRegistry {
  search(query: { search?: string; cursor?: string }): Promise<RegistryPage>;
  get(id: string): Promise<RegistryServer | null>;
}

/** A registry client with a one-hour in-memory cache. Every failure (offline,
 * timeout, a registry error) becomes RegistryUnavailableError. */
export function createMcpPublicRegistry(options: { fetch?: Fetch; base?: string; now?: () => number } = {}): McpPublicRegistry {
  const doFetch = options.fetch ?? fetch;
  const base = options.base ?? MCP_REGISTRY_BASE;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { at: number; value: unknown }>();

  async function getJson(url: string): Promise<unknown> {
    const hit = cache.get(url);
    if (hit && now() - hit.at < CACHE_MS) return hit.value;
    let response: Response;
    try {
      response = await doFetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new RegistryUnavailableError();
    }
    if (response.status === 404) return null;
    if (!response.ok) throw new RegistryUnavailableError();
    let value: unknown;
    try {
      value = await response.json();
    } catch {
      throw new RegistryUnavailableError();
    }
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(url, { at: now(), value });
    return value;
  }

  async function searchWords(words: string[]): Promise<RegistryPage> {
    const searches = [words.join("-"), words.join(""), ...words];
    const pages = await Promise.all(searches.map(async (term) => normalizeRegistryPage(
      await getJson(`${base}/v0/servers?${new URLSearchParams({ limit: String(WORD_PAGE_SIZE), version: "latest", search: term })}`))));
    const found = new Map(pages.flatMap((page) => page.servers).map((server) => [server.id, server]));
    // With several words, an entry that holds only one of them is noise.
    return { servers: closestFirst([...found.values()].filter((server) => mentions(server, words) > 1), words).slice(0, WORD_PAGE_SIZE) };
  }

  return {
    async search({ search, cursor }) {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), version: "latest" });
      const query = search?.trim().slice(0, 100);
      const words = query ? queryWords(query) : [];
      if (words.length > 1 && !cursor) return searchWords(words);
      if (query) params.set("search", query);
      if (cursor) params.set("cursor", cursor.slice(0, 300));
      const page = normalizeRegistryPage(await getJson(`${base}/v0/servers?${params}`));
      return words.length === 1 && !cursor ? { ...page, servers: closestFirst(page.servers, words) } : page;
    },
    async get(id) {
      const body = await getJson(`${base}/v0/servers/${encodeURIComponent(id)}/versions/latest`);
      return body === null ? null : normalizeRegistryEntry(body);
    },
  };
}

// ── adding ────────────────────────────────────────────────────────────────

export type RegistryAddPlan =
  | { ok: true; name: string; entry: Record<string, unknown>; kind: RegistryInstallKind; oauth: boolean }
  | { ok: false; status: 400; error: string; code?: "needs_input" | "unsupported"; inputs?: RegistryInput[] };

function bridgeEntry(url: string): Record<string, unknown> {
  return { command: "npx", args: ["-y", MCP_REMOTE_PACKAGE, url], env: {} };
}

function cleanValues(values: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(record(values))) {
    if (typeof value === "string" && value.trim()) out[key] = value.trim();
  }
  return out;
}

const fillTemplate = (template: string, values: Record<string, string>) =>
  template.replace(PLACEHOLDER, (whole, name: string) => values[name] ?? whole);

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function launchArgs(list: RegistryArgument[], values: Record<string, string>): string[] {
  return list.flatMap((argument) => {
    if (argument.inputs.some((item) => item.secret || !values[item.name])) return [];
    const value = argument.value === undefined ? undefined : argument.inputs.length ? fillTemplate(argument.value, values) : argument.value;
    return [...(argument.flag ? [argument.flag] : []), ...(value === undefined ? [] : [value])];
  });
}

/** The config entry a registry server becomes, with the person's values for
 * its inputs. Required inputs that are missing are refused with the list, so
 * the renderer can ask for them. */
export function planRegistryAdd(server: RegistryServer, rawValues: unknown, taken: (name: string) => boolean): RegistryAddPlan {
  const typed = cleanValues(rawValues);
  const plan = installPlan(server);
  if (!plan) {
    return {
      ok: false,
      status: 400,
      code: "unsupported",
      error: `${server.title} doesn't offer a remote address or an npm, PyPI or Docker package that Atomic can run, so it can't be added for you. Add it by hand under MCP servers.`,
    };
  }
  const inputs = planInputs(plan);
  // A required value the author gave a default for is used as it is.
  const asked = new Set(inputs.map((item) => item.name));
  const values: Record<string, string> = {
    ...Object.fromEntries(inputs.flatMap((item) => (item.required && item.default ? [[item.name, item.default]] : []))),
    ...Object.fromEntries(Object.entries(typed).filter(([key]) => asked.has(key))),
  };
  const missing = inputs.filter((item) => item.required && !values[item.name]);
  if (missing.length) {
    return { ok: false, status: 400, code: "needs_input", inputs, error: `${server.title} needs ${missing.map((item) => item.name).join(", ")} before it can be added.` };
  }
  const name = freeMcpName(server.featured ?? server.name.split("/").pop() ?? server.title, taken);
  if (plan.kind === "remote") {
    const url = plan.remote.variables.length ? httpsUrl(fillTemplate(plan.remote.url, values)) : plan.remote.url;
    if (!url || hasPlaceholder(decodeURIComponentSafe(url))) {
      return { ok: false, status: 400, code: "needs_input", inputs, error: `Those details don't make a working address for ${server.title}. Check them and try again.` };
    }
    if (plan.oauth) return { ok: true, name, entry: bridgeEntry(url), kind: "remote", oauth: true };
    const headers: Record<string, string> = {};
    for (const header of plan.remote.headers) {
      if (header.fixed) headers[header.name] = header.fixed;
      const value = header.fixed ? undefined : values[header.name];
      if (!value) continue;
      // "Bearer {api_key}" -> "Bearer <value>" unless the value already is the whole header.
      headers[header.name] = header.template && /\{[^}]+\}/.test(header.template) && !/\s/.test(value)
        ? header.template.replace(/\{[^}]+\}/, value)
        : value;
    }
    return { ok: true, name, entry: { type: plan.remote.type, url, headers }, kind: "remote", oauth: false };
  }
  const env: Record<string, string> = {};
  for (const variable of plan.pkg.env) {
    const value = variable.fixed ?? values[variable.name];
    if (value) env[variable.name] = value;
  }
  const options = launchArgs(plan.pkg.runtimeArguments, values);
  const own = launchArgs(plan.pkg.packageArguments, values);
  const version = plan.pkg.version && SAFE_VERSION.test(plan.pkg.version) ? plan.pkg.version : undefined;
  const tagged = plan.kind === "docker" && /[:@]/.test(plan.pkg.identifier.split("/").pop()!);
  const target = plan.kind === "npm" ? npmTarget(plan.pkg.identifier, version)!
    : plan.kind === "docker" && version && !tagged ? `${plan.pkg.identifier}:${version}` : plan.pkg.identifier;
  const launch = launcherArgs(plan.kind, options, target, plan.pkg.identifier);
  if (!launch) return { ok: false, status: 400, code: "needs_input", inputs, error: `Those details don't make a working command for ${server.title}. Check them and try again.` };
  if (plan.kind === "docker") {
    // `-e NAME` without a value: Docker reads it from the entry's env, so a
    // secret never sits on a command line.
    return { ok: true, name, entry: { command: "docker", args: [...launch, ...Object.keys(env).flatMap((key) => ["-e", key]), target, ...own], env }, kind: "docker", oauth: false };
  }
  return { ok: true, name, entry: { command: plan.kind === "npm" ? "npx" : "uvx", args: [...launch, ...own], env }, kind: plan.kind, oauth: false };
}
