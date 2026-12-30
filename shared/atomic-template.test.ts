import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  catalogPublisher,
  parseAtomicTemplateBlock,
  parseAtomicTemplateCatalog,
  TEMPLATE_BADGE_CAP,
  TEMPLATE_MAX_OPTIONS,
  TEMPLATE_STALE_QUEUE_DAYS,
} from "./atomic-template.ts";

const fixture = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, "atomic-templates", name), "utf8"));

const block = () => ({
  schema: 1,
  kind: "starter",
  audience: ["individual", "msp"],
  safety: { outbound: "drafts-only", hitl: true },
  connectors: [{ id: "biggie", via: "biggie", required: true, scopesIntent: ["mail.read", "mail.draft"] }],
  setup: { questions: [{ key: "followUpDays", prompt: "After how many business days?", default: 3 }] },
  ui: { badgeCap: 10, staleQueueDays: 30, maxOptions: 3 },
  capabilities: { can: ["Reads mail"], never: ["Never sends without your approval"] },
});

describe("atomic template block", () => {
  it("accepts the locked ADHD defaults", () => {
    expect(TEMPLATE_BADGE_CAP).toBe(10);
    expect(TEMPLATE_STALE_QUEUE_DAYS).toBe(30);
    expect(TEMPLATE_MAX_OPTIONS).toBe(3);
    expect(parseAtomicTemplateBlock(block())).toEqual(block());
  });

  it("strips unknown fields and an untrusted publisher from the file", () => {
    const parsed = parseAtomicTemplateBlock({ ...block(), publisher: "chibitek", credentials: { token: "x" }, id: "abc" });
    expect(parsed).not.toHaveProperty("publisher");
    expect(parsed).not.toHaveProperty("credentials");
    expect(parsed).not.toHaveProperty("id");
  });

  it.each([
    ["badge cap above 10", { ui: { badgeCap: 11, staleQueueDays: 30 } }],
    ["stale review later than 30 days", { ui: { badgeCap: 10, staleQueueDays: 31 } }],
    ["more than 3 options", { ui: { badgeCap: 10, staleQueueDays: 30, maxOptions: 4 } }],
    ["an unsupported schema", { schema: 2 }],
    ["an unknown kind", { kind: "plugin" }],
    ["an empty audience", { audience: [] }],
    ["sending allowed", { safety: { outbound: "send", hitl: true } }],
  ])("rejects %s", (_label, patch) => {
    expect(() => parseAtomicTemplateBlock({ ...block(), ...patch })).toThrow(/template/);
  });

  it("allows tighter ADHD limits", () => {
    const parsed = parseAtomicTemplateBlock({ ...block(), ui: { badgeCap: 5, staleQueueDays: 14, maxOptions: 2 } });
    expect(parsed.ui).toEqual({ badgeCap: 5, staleQueueDays: 14, maxOptions: 2 });
  });
});

describe("atomic templates catalog", () => {
  it("validates the sample catalog and assigns the publisher", () => {
    const catalog = parseAtomicTemplateCatalog(fixture("catalog.json"));
    expect(catalog.format).toBe("openmaus.catalog");
    expect(catalog.version).toBe(1);
    expect(catalog.templates.map((entry) => entry.slug)).toEqual(["email-inbox-manager"]);
    expect(catalogPublisher(catalog, "email-inbox-manager")).toBe("chibitek");
  });

  it("keeps the published JSON schema in step with the parser", () => {
    const schema = fixture("catalog.schema.json");
    expect(schema.properties.format.const).toBe("openmaus.catalog");
    expect(schema.properties.version.const).toBe(1);
    expect(schema.$defs.template.properties.publisher.enum).toEqual(["chibitek", "msp", "community"]);
    expect(schema.$defs.template.required).toEqual(["slug", "name", "tagline", "category", "publisher", "kind", "manifest"]);
  });

  it("ignores a team-library teams list", () => {
    const catalog = parseAtomicTemplateCatalog({ ...fixture("catalog.json"), teams: [] });
    expect(catalog).not.toHaveProperty("teams");
  });

  it("rejects a manifest that points anywhere but <slug>.json beside the catalog", () => {
    const sample = fixture("catalog.json");
    for (const manifest of ["../email-inbox-manager.json", "https://example.invalid/email-inbox-manager.json", "other.json", "/email-inbox-manager.json"]) {
      const bad = { ...sample, templates: [{ ...sample.templates[0], manifest }] };
      expect(() => parseAtomicTemplateCatalog(bad)).toThrow(/manifest/);
    }
  });

  it("rejects repeated slugs, a missing publisher and another format", () => {
    const sample = fixture("catalog.json");
    expect(() => parseAtomicTemplateCatalog({ ...sample, templates: [sample.templates[0], sample.templates[0]] })).toThrow(/repeated/);
    const { publisher: _publisher, ...withoutPublisher } = sample.templates[0];
    expect(() => parseAtomicTemplateCatalog({ ...sample, templates: [withoutPublisher] })).toThrow(/publisher/);
    expect(() => parseAtomicTemplateCatalog({ ...sample, version: 2 })).toThrow(/not supported/);
  });
});
