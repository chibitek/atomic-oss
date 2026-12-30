import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseBotPackage } from "./bot-package.ts";
import { parseTeamCatalog } from "./team-library.ts";

const fixture = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, "testing", name), "utf8"));

const legacy = () => ({
  format: "openmaus.package",
  version: 1,
  package: {
    id: "research-desk",
    release: "1.0.0",
    name: "Research Desk",
    tagline: "Turn a question into a sourced brief.",
    summary: "A small research team.",
    category: "Research",
    author: { name: "Atomic" },
    license: "MIT",
    outcomes: ["Produce a sourced brief."],
    setupMinutes: 3,
    requirements: { apps: [], capabilities: [] },
    agents: [{ key: "lead", name: "Ada", appearance: { color: "purple" } }],
  },
});

describe("bot package template block", () => {
  it("keeps packages without a template block exactly as before", () => {
    const parsed = parseBotPackage(legacy());
    expect(parsed).not.toHaveProperty("template");
    expect(parsed.package.id).toBe("research-desk");
  });

  it("does not scan packages without a template block for personal data", () => {
    const doc = legacy();
    doc.package.summary = "Write to person" + "@" + "chibitek-mail.com.";
    expect(parseBotPackage(doc).package.summary).toContain("chibitek-mail.com");
  });

  it("parses a sample mail template manifest", () => {
    const parsed = parseBotPackage(fixture("oss-template-fixture.json"));
    expect(parsed.package.id).toBe("sample-mail-helper");
    expect(parsed.template?.kind).toBe("starter");
    expect(parsed.template?.safety).toEqual({ outbound: "drafts-only", hitl: true });
    expect(parsed.template?.ui).toEqual({ badgeCap: 10, staleQueueDays: 30, maxOptions: 3 });
    expect(parsed.template?.connectors[0]).toMatchObject({ id: "google-direct", via: "atomic-accounts", required: true });
    expect(parsed.package.routines?.every((routine) => routine.enabledAfterInstall === false)).toBe(true);
    expect(parsed.package.routines?.every((routine) => routine.prompt.startsWith("[HITL approval gate]"))).toBe(true);
    const soul = parsed.package.agents[0]!.soul ?? "";
    expect(soul).toContain("reply drafts");
    expect(JSON.stringify(parsed)).not.toMatch(/chieos/i);
  });

  it("matches the catalog entry to the manifest", () => {
    const catalog = fixture("oss-template-catalog-fixture.json");
    const manifest = parseBotPackage(fixture("oss-template-fixture.json"));
    const entry = catalog.templates[0];
    expect(entry.manifest).toBe(manifest.package.id + ".json");
    expect(entry.name).toBe(manifest.package.name);
    expect(entry.tagline).toBe(manifest.package.tagline);
    expect(entry.release).toBe(manifest.package.release);
    // A templates catalog that also lists no teams still reads as a team catalog.
    expect(parseTeamCatalog({ ...catalog, teams: [] }).teams).toEqual([]);
  });

  it("strips unknown fields, ids, grants and credentials inside the template block", () => {
    const doc = fixture("oss-template-fixture.json");
    doc.template.publisher = "community";
    doc.template.grants = ["mail.send"];
    doc.template.credentials = { apiKey: "placeholder" };
    doc.credentials = { token: "placeholder" };
    const parsed = parseBotPackage(doc);
    expect(parsed).not.toHaveProperty("credentials");
    expect(parsed.template).not.toHaveProperty("publisher");
    expect(parsed.template).not.toHaveProperty("grants");
    expect(parsed.template).not.toHaveProperty("credentials");
  });

  it("rejects an invalid template block", () => {
    const doc = fixture("oss-template-fixture.json");
    doc.template.ui.badgeCap = 25;
    expect(() => parseBotPackage(doc)).toThrow(/badgeCap/);
  });

  it("rejects a gated template whose routine lacks the approval-gate marker", () => {
    const doc = fixture("oss-template-fixture.json");
    doc.package.routines[1].prompt = "Review the inbox.";
    expect(() => parseBotPackage(doc)).toThrow(/afternoon-sweep must start with \[HITL approval gate\]/);
  });

  it("rejects an email template that is not drafts-only", () => {
    const doc = fixture("oss-template-fixture.json");
    doc.template.safety.outbound = "none";
    expect(() => parseBotPackage(doc)).toThrow(/drafts-only/);
  });

  it("rejects a routine that would start enabled", () => {
    const doc = fixture("oss-template-fixture.json");
    doc.package.routines[0].enabledAfterInstall = true;
    expect(() => parseBotPackage(doc)).toThrow();
  });

  it("rejects a template that carries an email address", () => {
    const doc = fixture("oss-template-fixture.json");
    doc.template.setup.questions[1].prompt = "Always include erick" + "@" + "chibitek-mail.com?";
    expect(() => parseBotPackage(doc)).toThrow(/secret or personal data/);
  });
});
