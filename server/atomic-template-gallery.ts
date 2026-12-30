// The in-app Templates gallery catalog (Atomic Templates Gallery, Phase 2).
//
// Serves the curated templates bundled with Atomic, starting with Email Inbox
// Manager, even when no community library is configured, and merges a
// configured remote catalog on top when OMB_TEAM_LIBRARY_REPOSITORY is set.
// Nothing here names a host: the remote catalog is configuration, so the same
// code ships in every build.
import { BUNDLED_TEMPLATE_CATALOG, BUNDLED_TEMPLATE_MANIFESTS, filterEditionTemplates } from "../shared/editions/current.ts";

import {
  parseAtomicTemplateCatalog,
  type AtomicCatalogTemplate,
  type TemplatePublisher,
} from "../shared/atomic-template.ts";
import { parseBotPackage, type ParsedBotPackage } from "./bot-package.ts";
import { parseJson, type JsonValue } from "./schema.ts";
import { fetchTeamCatalog, teamLibraryRawRoot, type TeamCatalog } from "./team-library.ts";

export type ConnectorStatus = "connected" | "not-connected" | "unknown";

/** What the server can tell about connections right now. Each field is left
 * out when that source could not be read, and the status stays "unknown". */
export interface ConnectorConnections {
  /** Names of enabled MCP servers. */
  mcpServers?: readonly string[];
  /** Providers with at least one signed-in account (google, microsoft). */
  accountProviders?: readonly string[];
}

export interface GalleryConnector {
  id: string;
  label: string;
  /** Plain words for why the template needs it. */
  reason: string;
  required: boolean;
  status: ConnectorStatus;
}

export interface GalleryTemplate {
  slug: string;
  name: string;
  tagline: string;
  summary?: string;
  category: string;
  release?: string;
  setupMinutes?: number;
  featured: boolean;
  /** Assigned by the catalog that served the template, never by the file. */
  publisher: TemplatePublisher;
  kind: AtomicCatalogTemplate["kind"];
  tags: string[];
  connectors: GalleryConnector[];
  capabilities?: { can: string[]; never: string[] };
  source: "bundled" | "remote";
  /** A bot installed from this template already exists. */
  installed: boolean;
  installedRelease?: string;
}

export interface TemplateGalleryCatalog {
  format: "openmaus.catalog";
  version: 1;
  repositoryUrl: string;
  /** Community team library entries, unchanged from the team library. */
  teams: TeamCatalog["teams"];
  templates: GalleryTemplate[];
  /** Set when a configured remote catalog could not be loaded; bundled templates still show. */
  remoteError?: string;
}

const CONNECTOR_LABELS: Record<string, string> = {
  biggie: "Biggie",
  "google-direct": "Google",
  "microsoft-direct": "Microsoft",
};

const CONNECTOR_APP_SLUGS: Record<string, string> = {
  biggie: "biggie",
  "google-direct": "google",
  "microsoft-direct": "microsoft",
};

const BUNDLED_MANIFESTS: Readonly<Record<string, unknown>> = BUNDLED_TEMPLATE_MANIFESTS;

function titleCase(id: string): string {
  return id.split(/[-_]/).filter(Boolean).map((part) => part[0]!.toUpperCase() + part.slice(1)).join(" ");
}

/** Bundled catalog and manifests, validated once with the same parsers a
 * remote catalog goes through. A broken bundled file is a build mistake, so
 * it throws in tests rather than shipping a half gallery. */
export function bundledTemplates(): { entries: AtomicCatalogTemplate[]; manifests: Map<string, ParsedBotPackage> } {
  const catalog = parseAtomicTemplateCatalog(BUNDLED_TEMPLATE_CATALOG);
  const manifests = new Map<string, ParsedBotPackage>();
  for (const entry of catalog.templates) {
    const raw = BUNDLED_MANIFESTS[entry.slug];
    if (raw === undefined) throw new Error(`Bundled template ${entry.slug} has no manifest`);
    const manifest = parseBotPackage(raw as JsonValue);
    if (manifest.package.id !== entry.slug) throw new Error(`Bundled template ${entry.slug} does not match its manifest`);
    manifests.set(entry.slug, manifest);
  }
  return { entries: filterEditionTemplates(catalog.templates), manifests };
}

export function connectorStatus(id: string, connections: ConnectorConnections): ConnectorStatus {
  if (id === "biggie") {
    if (!connections.mcpServers) return "unknown";
    return connections.mcpServers.some((name) => /^(?:biggie|skippy)$/i.test(name)) ? "connected" : "not-connected";
  }
  const provider = id === "google-direct" ? "google" : id === "microsoft-direct" ? "microsoft" : "";
  if (!provider) return "unknown";
  if (!connections.accountProviders) return "unknown";
  return connections.accountProviders.includes(provider) ? "connected" : "not-connected";
}

function connectorsFor(
  entry: AtomicCatalogTemplate,
  manifest: ParsedBotPackage | undefined,
  connections: ConnectorConnections,
): GalleryConnector[] {
  const apps = manifest?.package.requirements.apps ?? [];
  const listed = entry.connectors ?? manifest?.template?.connectors.map(({ id, required }) => ({ id, required })) ?? [];
  return listed.map((connector) => {
    const appSlug = CONNECTOR_APP_SLUGS[connector.id] ?? connector.id;
    const app = apps.find((candidate) => candidate.slug === appSlug);
    return {
      id: connector.id,
      label: app?.label ?? CONNECTOR_LABELS[connector.id] ?? titleCase(connector.id),
      reason: app?.reason ?? "",
      required: connector.required,
      status: connectorStatus(connector.id, connections),
    };
  });
}

export interface InstalledPackageRef {
  id: string;
  release?: string;
}

function toGalleryTemplate(
  entry: AtomicCatalogTemplate,
  manifest: ParsedBotPackage | undefined,
  source: GalleryTemplate["source"],
  connections: ConnectorConnections,
  installed: readonly InstalledPackageRef[],
): GalleryTemplate {
  const match = installed.find((item) => item.id === entry.slug);
  const capabilities = entry.capabilities ?? manifest?.template?.capabilities;
  return {
    slug: entry.slug,
    name: entry.name,
    tagline: entry.tagline,
    ...(entry.summary ? { summary: entry.summary } : {}),
    category: entry.category,
    ...(entry.release ? { release: entry.release } : manifest ? { release: manifest.package.release } : {}),
    ...(entry.setupMinutes ? { setupMinutes: entry.setupMinutes } : {}),
    featured: entry.featured === true,
    publisher: entry.publisher,
    kind: entry.kind,
    tags: [...(entry.tags ?? [])],
    connectors: connectorsFor(entry, manifest, connections),
    ...(capabilities ? { capabilities: { can: [...capabilities.can], never: [...capabilities.never] } } : {}),
    source,
    installed: Boolean(match),
    ...(match?.release ? { installedRelease: match.release } : {}),
  };
}

/** Featured first, and Email Inbox Manager leads the featured row. */
export function orderGalleryTemplates(templates: readonly GalleryTemplate[]): GalleryTemplate[] {
  const rank = (template: GalleryTemplate) =>
    template.slug === "email-inbox-manager" && template.featured ? 0 : template.featured ? 1 : 2;
  return templates
    .map((template, index) => ({ template, index }))
    .sort((a, b) => rank(a.template) - rank(b.template) || a.index - b.index)
    .map(({ template }) => template);
}

type Fetcher = typeof fetch;

const MAX_CATALOG_BYTES = 256_000;
const MAX_MANIFEST_BYTES = 1_000_000;

async function fetchRemoteJson(url: string, maxBytes: number, fetcher: Fetcher): Promise<JsonValue> {
  const response = await fetcher(url, {
    headers: { accept: "application/json, text/plain;q=0.9" },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw Object.assign(new Error(`GitHub returned HTTP ${response.status}`), { status: response.status });
  const raw = await response.text();
  if (Buffer.byteLength(raw) > maxBytes) throw new Error("The remote team file is too large");
  try {
    return parseJson(raw);
  } catch {
    throw new Error("GitHub did not return valid JSON");
  }
}

interface RemoteCatalog {
  raw: JsonValue;
  root: string;
}

async function fetchRemoteCatalog(fetcher: Fetcher): Promise<RemoteCatalog | null> {
  const root = teamLibraryRawRoot();
  if (!root) return null;
  return { raw: await fetchRemoteJson(`${root}/catalog.json`, MAX_CATALOG_BYTES, fetcher), root };
}

function remoteTemplateEntries(raw: JsonValue): AtomicCatalogTemplate[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Array.isArray((raw as { templates?: unknown }).templates)) return [];
  return parseAtomicTemplateCatalog(raw).templates;
}

function remoteHasTeams(raw: JsonValue): boolean {
  return Boolean(raw) && typeof raw === "object" && !Array.isArray(raw) && Array.isArray((raw as { teams?: unknown }).teams);
}

export interface GalleryOptions {
  fetcher?: Fetcher;
  connections?: ConnectorConnections;
  installed?: readonly InstalledPackageRef[];
  env?: NodeJS.ProcessEnv;
}

/** The gallery catalog: bundled curated templates plus whatever a configured
 * remote catalog adds. A remote failure never hides the bundled templates. */
export async function loadTemplateGallery(options: GalleryOptions = {}): Promise<TemplateGalleryCatalog> {
  const fetcher = options.fetcher ?? fetch;
  const connections = options.connections ?? {};
  const installed = options.installed ?? [];
  const bundled = bundledTemplates();
  const templates = bundled.entries.map((entry) =>
    toGalleryTemplate(entry, bundled.manifests.get(entry.slug), "bundled", connections, installed),
  );
  const seen = new Set(templates.map((template) => template.slug));
  let teams: TeamCatalog["teams"] = [];
  let repositoryUrl = "";
  let remoteError: string | undefined;

  if (teamLibraryRawRoot(options.env)) {
    try {
      const remote = await fetchRemoteCatalog(fetcher);
      if (remote) {
        repositoryUrl = teamLibraryRepositoryUrl();
        if (remoteHasTeams(remote.raw)) teams = (await fetchTeamCatalog(fetcher)).teams;
        for (const entry of remoteTemplateEntries(remote.raw)) {
          if (seen.has(entry.slug)) continue;
          let manifest: ParsedBotPackage | undefined;
          try {
            manifest = parseBotPackage(await fetchRemoteJson(`${remote.root}/${entry.manifest}`, MAX_MANIFEST_BYTES, fetcher));
          } catch {
            // The card still shows from the catalog; opening it reports the problem.
            manifest = undefined;
          }
          seen.add(entry.slug);
          templates.push(toGalleryTemplate(entry, manifest, "remote", connections, installed));
        }
      }
    } catch (error) {
      remoteError = error instanceof Error ? error.message : "The team library is unavailable";
    }
  }

  return {
    format: "openmaus.catalog",
    version: 1,
    repositoryUrl,
    teams,
    templates: orderGalleryTemplates(templates),
    ...(remoteError ? { remoteError } : {}),
  };
}

function teamLibraryRepositoryUrl(): string {
  const root = teamLibraryRawRoot();
  return root ? root.replace("https://raw.githubusercontent.com/", "https://github.com/").replace(/\/main$/, "") : "";
}

/** A bundled template's manifest, or a remote template's, for the preview. */
export async function loadGalleryTemplateManifest(slug: string, fetcher: Fetcher = fetch): Promise<ParsedBotPackage | null> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new Error("That team name is invalid");
  const bundled = bundledTemplates();
  const local = bundled.manifests.get(slug);
  if (local) return local;
  const remote = await fetchRemoteCatalog(fetcher);
  if (!remote) return null;
  const entry = remoteTemplateEntries(remote.raw).find((candidate) => candidate.slug === slug);
  if (!entry) return null;
  return parseBotPackage(await fetchRemoteJson(`${remote.root}/${entry.manifest}`, MAX_MANIFEST_BYTES, fetcher));
}


/** Connection snapshot from the server's own config and account list. */
export function templateGalleryConnections(
  mcpServers: Record<string, unknown> | undefined,
  accounts: ReadonlyArray<{ provider: string; status?: string }>,
): ConnectorConnections {
  const names = Object.entries(mcpServers ?? {}).flatMap(([name, value]) => {
    if (value && typeof value === "object" && (value as { enabled?: unknown }).enabled === false) return [];
    return [name];
  });
  const providers = [...new Set(accounts.filter((account) => account.status !== "reauth").map((account) => account.provider))];
  return { mcpServers: names, accountProviders: providers };
}
