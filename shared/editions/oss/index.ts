import type { EditionId, TemplateCatalogEntryLike } from "../types.ts";

export { CHIEOS_MCP_SERVERS } from "./mcp-featured.ts";
export { BUNDLED_TEMPLATE_CATALOG, BUNDLED_TEMPLATE_MANIFESTS } from "./bundled-templates.ts";
export { CHIEOS_NOTES, CHIEOS_URL } from "./chieos-notes.ts";

export const EDITION: EditionId = "oss";
export const IS_OSS_EDITION = true;

/** Drop templates whose required connector is Biggie (chieOS-only). */
export function filterEditionTemplates<T extends TemplateCatalogEntryLike>(templates: readonly T[]): T[] {
  return templates.filter((entry) => !(entry.connectors ?? []).some((c) => c.id === "biggie" && c.required !== false));
}
