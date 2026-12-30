import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { assertTemplateManifestSafe, scanTemplateManifest } from "./template-safety.ts";

const manifest = () => JSON.parse(readFileSync(join(import.meta.dirname, "..", "server", "testing", "oss-template-fixture.json"), "utf8"));

describe("template secret and personal-data check", () => {
  it("passes a clean sample template manifest", () => {
    expect(scanTemplateManifest(manifest())).toEqual([]);
    expect(() => assertTemplateManifestSafe(manifest())).not.toThrow();
  });

  it("rejects an API key in a routine prompt without repeating it", () => {
    const doc = manifest();
    const key = "sk-" + "proj-" + "Ab1".repeat(10);
    doc.package.routines[0].prompt += "\n" + key;
    const findings = scanTemplateManifest(doc);
    expect(findings).toEqual([{ field: "package.routines[0].prompt", types: ["openai-style-key"] }]);
    expect(() => assertTemplateManifestSafe(doc)).toThrow(/package\.routines\[0\]\.prompt \(openai-style-key\)/);
    try { assertTemplateManifestSafe(doc); } catch (error) { expect(String(error)).not.toContain(key); }
  });

  it("rejects a 1Password reference in the template block", () => {
    const doc = manifest();
    doc.template.setup.questions[0].prompt = "Use op:" + "//Vault/Item/credential";
    expect(scanTemplateManifest(doc)).toEqual([{ field: "template.setup.questions[0].prompt", types: ["secret-manager-reference"] }]);
  });

  it("rejects an email address in agent instructions", () => {
    const doc = manifest();
    doc.package.agents[0].soul += " Always copy erick.grau" + "@" + "chibitek-mail.com.";
    expect(scanTemplateManifest(doc)).toEqual([{ field: "package.agents[0].soul", types: ["email"] }]);
  });

  it("rejects a phone number and a home address in a skill body", () => {
    const doc = manifest();
    doc.package.skills.entries[0].instructions += "\nCall (201) 555-0142 at 120 Example Street.";
    const findings = scanTemplateManifest(doc);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.field).toBe("package.skills.entries[0].instructions");
    expect(findings[0]!.types).toContain("phone");
    expect(findings[0]!.types).toContain("home-address");
  });

  it("allows reserved example addresses", () => {
    const doc = manifest();
    doc.package.agents[0].soul += " Write to person@example.com in samples.";
    expect(scanTemplateManifest(doc)).toEqual([]);
  });
});
