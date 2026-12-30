// Pure helpers for the Templates gallery (Explore tab). Kept out of the
// panel so filtering, ordering and the ADHD count cap are easy to test.
import { badgeText } from "../../shared/badge-count";

export type GalleryPublisher = "chibitek" | "msp" | "community";
export type GalleryConnectorStatus = "connected" | "not-connected" | "unknown";

export interface GalleryConnector {
  id: string;
  label: string;
  reason: string;
  required: boolean;
  status: GalleryConnectorStatus;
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
  publisher: GalleryPublisher;
  kind: string;
  tags: string[];
  connectors: GalleryConnector[];
  capabilities?: { can: string[]; never: string[] };
  source: "bundled" | "remote";
  installed: boolean;
  installedRelease?: string;
}

export interface GalleryCatalog {
  repositoryUrl: string;
  templates?: GalleryTemplate[];
  remoteError?: string;
}

export const ALL_CATEGORIES = "All";

const PUBLISHER_LABELS: Record<GalleryPublisher, string> = {
  chibitek: "Chibitek",
  msp: "MSP",
  community: "Community",
};

export function publisherLabel(publisher: string): string {
  return PUBLISHER_LABELS[publisher as GalleryPublisher] ?? "Community";
}

/** Every count the gallery shows goes through the shared cap, so it never reads above "10+". */
export function galleryCount(count: number): string {
  return badgeText(count);
}

/** Featured first, Email Inbox Manager leading, original order otherwise. */
export function orderGallery(templates: readonly GalleryTemplate[]): GalleryTemplate[] {
  const rank = (template: GalleryTemplate) =>
    template.slug === "email-inbox-manager" && template.featured ? 0 : template.featured ? 1 : 2;
  return templates
    .map((template, index) => ({ template, index }))
    .sort((a, b) => rank(a.template) - rank(b.template) || a.index - b.index)
    .map(({ template }) => template);
}

export interface CategoryChip {
  category: string;
  count: number;
  label: string;
}

/** "All" plus each category in first-seen order, with capped counts. */
export function categoryChips(templates: readonly GalleryTemplate[]): CategoryChip[] {
  const counts = new Map<string, number>();
  for (const template of templates) counts.set(template.category, (counts.get(template.category) ?? 0) + 1);
  return [
    { category: ALL_CATEGORIES, count: templates.length, label: galleryCount(templates.length) },
    ...[...counts].map(([category, count]) => ({ category, count, label: galleryCount(count) })),
  ];
}

export function matchesSearch(template: GalleryTemplate, search: string): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  return [template.name, template.tagline, ...template.tags].some((text) => text.toLowerCase().includes(needle));
}

export function filterGallery(
  templates: readonly GalleryTemplate[],
  options: { category?: string; search?: string },
): GalleryTemplate[] {
  const category = options.category ?? ALL_CATEGORIES;
  return orderGallery(templates).filter(
    (template) => (category === ALL_CATEGORIES || template.category === category) && matchesSearch(template, options.search ?? ""),
  );
}

export function setupTimeLabel(minutes: number | undefined): string {
  return minutes ? `~${minutes} min setup` : "";
}

export function connectorStatusLabel(status: GalleryConnectorStatus): string {
  if (status === "connected") return "Connected";
  if (status === "not-connected") return "Not connected";
  return "";
}

/** Short connector name for a card pill. */
export function connectorPillLabel(connector: Pick<GalleryConnector, "id" | "label">): string {
  if (connector.id === "biggie") return "Biggie";
  if (connector.id === "google-direct") return "Google";
  if (connector.id === "microsoft-direct") return "Microsoft";
  return connector.label;
}

interface ManifestLike {
  format?: unknown;
  package?: { id?: unknown; release?: unknown; requirements?: { apps?: unknown } };
  template?: {
    capabilities?: { can?: unknown; never?: unknown };
    connectors?: unknown;
  };
}

export interface PreviewConnector {
  id: string;
  label: string;
  reason: string;
  required: boolean;
  status: GalleryConnectorStatus;
}

export interface TemplatePreviewDetails {
  slug: string;
  release?: string;
  capabilities?: { can: string[]; never: string[] };
  connectors: PreviewConnector[];
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];

const APP_FOR_CONNECTOR: Record<string, string> = { biggie: "biggie", "google-direct": "google", "microsoft-direct": "microsoft" };

/** What the preview adds for a template package: can / never does, and what
 * it needs. Returns null for anything that is not a template. */
export function templatePreviewDetails(
  manifest: unknown,
  catalog: readonly GalleryTemplate[] = [],
): TemplatePreviewDetails | null {
  if (!manifest || typeof manifest !== "object") return null;
  const root = manifest as ManifestLike;
  if (root.format !== "openmaus.package" || !root.template || typeof root.template !== "object") return null;
  const slug = typeof root.package?.id === "string" ? root.package.id : "";
  const card = catalog.find((template) => template.slug === slug);
  const apps = Array.isArray(root.package?.requirements?.apps) ? (root.package!.requirements!.apps as unknown[]) : [];
  const appList = apps.flatMap((app) => {
    if (!app || typeof app !== "object") return [];
    const value = app as Record<string, unknown>;
    return typeof value.slug === "string" && typeof value.label === "string"
      ? [{ slug: value.slug, label: value.label, reason: typeof value.reason === "string" ? value.reason : "", optional: value.optional === true }]
      : [];
  });
  const declared = Array.isArray(root.template.connectors) ? root.template.connectors : [];
  const connectors: PreviewConnector[] = declared.flatMap((connector) => {
    if (!connector || typeof connector !== "object") return [];
    const value = connector as Record<string, unknown>;
    if (typeof value.id !== "string") return [];
    const app = appList.find((candidate) => candidate.slug === (APP_FOR_CONNECTOR[value.id as string] ?? value.id));
    const known = card?.connectors.find((candidate) => candidate.id === value.id);
    return [{
      id: value.id,
      label: known?.label ?? app?.label ?? value.id,
      reason: app?.reason ?? known?.reason ?? "",
      required: value.required === true,
      status: known?.status ?? "unknown",
    }];
  });
  const can = strings(root.template.capabilities?.can);
  const never = strings(root.template.capabilities?.never);
  const capabilities = can.length || never.length ? { can, never } : card?.capabilities;
  return {
    slug,
    ...(typeof root.package?.release === "string" ? { release: root.package.release } : {}),
    ...(capabilities ? { capabilities } : {}),
    connectors,
  };
}

/** When a newer release is available for an installed template, say so plainly. */
export function updateNote(card: GalleryTemplate | undefined, previewRelease: string | undefined): string {
  if (!card?.installed || !card.installedRelease || !previewRelease) return "";
  return card.installedRelease === previewRelease ? "" : `Installed ${card.installedRelease} · this release ${previewRelease}`;
}
