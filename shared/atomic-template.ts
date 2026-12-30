// Atomic Templates: the optional `template` block on an `openmaus.package` v1
// document, and the `catalog.json` index a templates directory publishes.
//
// A template is an ordinary package plus gallery and safety metadata. Older
// builds ignore the block, and a package without it parses exactly as before.
// Nothing here names a host: where a catalog comes from is configuration, so
// the same code ships in every build.

import { z } from "zod";

import { BADGE_CAP } from "./badge-count.ts";
import { HITL_GATE_MARKER, HITL_MAX_OPTIONS } from "./hitl-routine-templates.ts";
import { OLDER_ITEM_DAYS } from "./ready-queue.ts";

export const ATOMIC_TEMPLATE_SCHEMA = 1 as const;
export const ATOMIC_CATALOG_FORMAT = "openmaus.catalog" as const;
export const ATOMIC_CATALOG_VERSION = 1 as const;

/** ADHD defaults a template may tighten but never loosen. */
export const TEMPLATE_BADGE_CAP = BADGE_CAP;
export const TEMPLATE_STALE_QUEUE_DAYS = OLDER_ITEM_DAYS;
export const TEMPLATE_MAX_OPTIONS = HITL_MAX_OPTIONS;
export const TEMPLATE_GATE_MARKER = HITL_GATE_MARKER;

export const TEMPLATE_KINDS = ["starter", "team", "routine-bundle"] as const;
export const TEMPLATE_AUDIENCES = ["individual", "msp"] as const;
/** Assigned by the catalog that served the template, never trusted from the file. */
export const TEMPLATE_PUBLISHERS = ["chibitek", "msp", "community"] as const;
export const TEMPLATE_OUTBOUND = ["drafts-only", "none"] as const;
export const TEMPLATE_CONNECTOR_VIA = ["biggie", "atomic-accounts"] as const;

export type TemplateKind = (typeof TEMPLATE_KINDS)[number];
export type TemplateAudience = (typeof TEMPLATE_AUDIENCES)[number];
export type TemplatePublisher = (typeof TEMPLATE_PUBLISHERS)[number];

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const KEY = /^[a-z][a-zA-Z0-9_-]*$/;
const SCOPE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

const text = (max: number) =>
  z.string({ error: "must be text" }).trim().min(1, { message: "is required" }).max(max, { message: "is too long" });

const setupDefault = z.union([z.string().trim().max(200), z.number().finite(), z.boolean()]);

/** The `template` block. Unknown fields are stripped, so ids, grants,
 * credentials and runtime state cannot ride in through it. `publisher` is
 * deliberately not part of the block: the catalog assigns it. */
export const atomicTemplateBlockSchema = z.object({
  schema: z.literal(ATOMIC_TEMPLATE_SCHEMA, { error: "Template schema is not supported" }),
  kind: z.enum(TEMPLATE_KINDS, { error: "is not a supported template kind" }),
  audience: z.array(z.enum(TEMPLATE_AUDIENCES, { error: "is not a supported audience" })).min(1).max(TEMPLATE_AUDIENCES.length)
    .refine((values) => new Set(values).size === values.length, { message: "must not repeat an audience" }),
  safety: z.object({
    outbound: z.enum(TEMPLATE_OUTBOUND, { error: "must be drafts-only or none" }),
    hitl: z.boolean(),
  }),
  connectors: z.array(z.object({
    id: text(64).regex(KEY, { message: "must be a lowercase id" }),
    via: z.enum(TEMPLATE_CONNECTOR_VIA, { error: "is not a supported connection route" }),
    required: z.boolean(),
    scopesIntent: z.array(text(64).regex(SCOPE, { message: "must be a lowercase scope" })).max(20).optional(),
  })).max(20).refine(
    (connectors) => new Set(connectors.map((connector) => connector.id)).size === connectors.length,
    { message: "must not repeat a connector" },
  ),
  setup: z.object({
    questions: z.array(z.object({
      key: text(64).regex(KEY, { message: "must be a lowercase key" }),
      prompt: text(240),
      default: setupDefault.optional(),
    })).max(12).refine(
      (questions) => new Set(questions.map((question) => question.key)).size === questions.length,
      { message: "must not repeat a question" },
    ),
  }).optional(),
  ui: z.object({
    badgeCap: z.number().int().min(1).max(TEMPLATE_BADGE_CAP, { message: `must be at most ${TEMPLATE_BADGE_CAP}` }),
    staleQueueDays: z.number().int().min(1).max(TEMPLATE_STALE_QUEUE_DAYS, {
      message: `must be at most ${TEMPLATE_STALE_QUEUE_DAYS}`,
    }),
    maxOptions: z.number().int().min(1).max(TEMPLATE_MAX_OPTIONS, { message: `must be at most ${TEMPLATE_MAX_OPTIONS}` }).optional(),
  }),
  capabilities: z.object({
    can: z.array(text(160)).min(1).max(8),
    never: z.array(text(160)).min(1).max(8),
  }).optional(),
});

export type AtomicTemplateBlock = z.infer<typeof atomicTemplateBlockSchema>;

function issueText(error: z.ZodError, prefix: string): string {
  const issue = error.issues[0];
  if (!issue) return `${prefix} is invalid`;
  const path = issue.path.map(String).join(".");
  return path ? `${prefix}.${path} ${issue.message}` : `${prefix} ${issue.message}`;
}

/** Validate one `template` block and return a copy with unknown fields removed. */
export function parseAtomicTemplateBlock(value: unknown): AtomicTemplateBlock {
  const parsed = atomicTemplateBlockSchema.safeParse(value);
  if (!parsed.success) throw new Error(issueText(parsed.error, "template"));
  return parsed.data;
}

export interface TemplateRoutineLike {
  key: string;
  prompt: string;
  enabledAfterInstall?: unknown;
}

export interface TemplatePackageLike {
  requirements?: { capabilities?: readonly string[] };
  routines?: readonly TemplateRoutineLike[];
}

const touchesMail = (template: AtomicTemplateBlock, pkg: TemplatePackageLike): boolean =>
  [...(pkg.requirements?.capabilities ?? []), ...template.connectors.flatMap((connector) => connector.scopesIntent ?? [])]
    .some((scope) => /^mail(?:[.-]|$)/.test(scope));

/** Rules that tie the block to the package around it. */
export function checkTemplateAgainstPackage(template: AtomicTemplateBlock, pkg: TemplatePackageLike): void {
  if (touchesMail(template, pkg) && template.safety.outbound !== "drafts-only") {
    throw new Error("template.safety.outbound must be drafts-only for a template that touches email");
  }
  for (const routine of pkg.routines ?? []) {
    if (routine.enabledAfterInstall !== false) {
      throw new Error(`Routine ${routine.key} must set enabledAfterInstall to false`);
    }
    if (template.safety.hitl && !routine.prompt.trimStart().startsWith(TEMPLATE_GATE_MARKER)) {
      throw new Error(`Routine ${routine.key} must start with ${TEMPLATE_GATE_MARKER}`);
    }
  }
}

// ── catalog ────────────────────────────────────────────────────────────

const connectorSummary = z.object({
  id: text(64).regex(KEY, { message: "must be a lowercase id" }),
  required: z.boolean(),
});

/** One gallery card. `publisher` comes from the catalog, which is curated. */
export const atomicCatalogTemplateSchema = z.object({
  slug: text(80).regex(SLUG, { message: "must be a lowercase slug" }),
  name: text(100),
  tagline: text(160),
  summary: text(300).optional(),
  category: text(80),
  release: text(30).regex(/^\d+\.\d+\.\d+$/, { message: "must be semantic versioning" }).optional(),
  setupMinutes: z.number().int().min(1).max(240).optional(),
  featured: z.boolean().optional(),
  publisher: z.enum(TEMPLATE_PUBLISHERS, { error: "must be chibitek, msp or community" }),
  kind: z.enum(TEMPLATE_KINDS, { error: "is not a supported template kind" }),
  audience: z.array(z.enum(TEMPLATE_AUDIENCES)).min(1).max(TEMPLATE_AUDIENCES.length).optional(),
  tags: z.array(text(80)).max(30).optional(),
  manifest: text(300),
  connectors: z.array(connectorSummary).max(20).optional(),
  capabilities: z.object({
    can: z.array(text(160)).min(1).max(8),
    never: z.array(text(160)).min(1).max(8),
  }).optional(),
});

export type AtomicCatalogTemplate = z.infer<typeof atomicCatalogTemplateSchema>;

export interface AtomicTemplateCatalog {
  format: typeof ATOMIC_CATALOG_FORMAT;
  version: typeof ATOMIC_CATALOG_VERSION;
  templates: AtomicCatalogTemplate[];
}

/** A manifest reference is a bare `<slug>.json` file name beside the catalog,
 * so a catalog can never point a client at another host or folder. */
export function isCatalogManifestName(value: string, slug: string): boolean {
  return value === `${slug}.json`;
}

/** Validate a templates `catalog.json`. It keeps the `openmaus.catalog` v1
 * format id and version, and lists `templates` instead of `teams`. Unknown
 * fields (including a `teams` list from a team library) are ignored. */
export function parseAtomicTemplateCatalog(value: unknown): AtomicTemplateCatalog {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The templates catalog is not supported");
  }
  const record = value as Record<string, unknown>;
  if (record.format !== ATOMIC_CATALOG_FORMAT || record.version !== ATOMIC_CATALOG_VERSION) {
    throw new Error("The templates catalog is not supported");
  }
  if (!Array.isArray(record.templates) || record.templates.length > 100) {
    throw new Error("The templates catalog is invalid");
  }
  const slugs = new Set<string>();
  const templates = record.templates.map((raw, index): AtomicCatalogTemplate => {
    const parsed = atomicCatalogTemplateSchema.safeParse(raw);
    if (!parsed.success) throw new Error(issueText(parsed.error, `templates[${index}]`));
    const entry = parsed.data;
    if (slugs.has(entry.slug)) throw new Error(`templates[${index}].slug is repeated`);
    slugs.add(entry.slug);
    if (!isCatalogManifestName(entry.manifest, entry.slug)) {
      throw new Error(`templates[${index}].manifest must be ${entry.slug}.json`);
    }
    return entry;
  });
  return { format: ATOMIC_CATALOG_FORMAT, version: ATOMIC_CATALOG_VERSION, templates };
}

/** The publisher a gallery shows for a template is the catalog's, never the file's. */
export function catalogPublisher(catalog: AtomicTemplateCatalog, slug: string): TemplatePublisher | undefined {
  return catalog.templates.find((entry) => entry.slug === slug)?.publisher;
}
