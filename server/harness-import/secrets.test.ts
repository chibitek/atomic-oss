import { describe, expect, it } from "vitest";

import { createSecretReferencer, isSecretFinding, maskedHint, scanFields, scanText, type FindingType } from "./secrets.ts";
import { FAKE } from "./test-fixtures.ts";

describe("secret scanner", () => {
  for (const [type, value] of Object.entries(FAKE) as Array<[FindingType, string]>) {
    it(`catches ${type}`, () => {
      expect(scanText(`Before the value ${value} after.`)).toContain(type);
    });
  }

  it("catches an international phone number", () => {
    expect(scanText("Call +44 20 7946 0958 tomorrow")).toContain("phone");
  });

  it("catches camelCase and lowercase credential assignments", () => {
    expect(scanText(`apiKey: "${"q9W3eR".repeat(4)}"`)).toContain("secret-assignment");
    expect(scanText(`client_secret=${"Zx81".repeat(5)}`)).toContain("secret-assignment");
  });

  it("returns finding types only, never the matched value", () => {
    const text = Object.values(FAKE).join("\n");
    const serialized = JSON.stringify([scanText(text), scanFields({ persona: text })]);
    for (const value of Object.values(FAKE)) expect(serialized).not.toContain(value);
  });

  it("replaces every credential with an environment variable reference", () => {
    const referencer = createSecretReferencer();
    const secrets = Object.entries(FAKE).filter(([type]) => isSecretFinding(type as FindingType));
    const text = secrets.map(([type, value]) => `${type}: ${value}`).join("\n");
    const { text: out, refs, remaining } = referencer.redact(`${text}\nMail ${FAKE.email} or call ${FAKE.phone}.`);
    expect(remaining).toEqual([]);
    for (const [, value] of secrets) expect(out).not.toContain(value);
    expect(out).toContain(FAKE.email); // personal details are reported, not replaced
    expect(out).toContain(FAKE.phone);
    expect(scanText(out).filter(isSecretFinding)).toEqual([]);
    expect(out).toContain("${GITHUB_TOKEN}");
    expect(out).toContain("Authorization: Bearer ${API_BEARER_TOKEN}");
    expect(out).toContain("DEPLOY_TOKEN=${DEPLOY_TOKEN}");
    expect(out).not.toMatch(/https:\/\/\$\{/);
    expect(refs.map((ref) => ref.type).sort()).toEqual(secrets.map(([type]) => type).sort());
    expect(JSON.stringify(refs)).not.toMatch(new RegExp(secrets.map(([, v]) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")));
  });

  it("maps one value to one name and numbers distinct values", () => {
    const referencer = createSecretReferencer();
    const other = FAKE["github-token"].replace(/b/g, "c");
    const a = referencer.redact(`use ${FAKE["github-token"]}`);
    const b = referencer.redact(`again ${FAKE["github-token"]} and ${other}`);
    expect(a.text).toBe("use ${GITHUB_TOKEN}");
    expect(b.text).toBe("again ${GITHUB_TOKEN} and ${GITHUB_TOKEN_2}");
  });

  it("masks from the type only", () => {
    expect(maskedHint("github-token")).toBe("gh••••••••");
    expect(maskedHint("secret-assignment", "DEPLOY_TOKEN")).toBe("DEPLOY_TOKEN=••••••••");
    expect(maskedHint("email")).toBe("••••••••");
  });

  it("does not flag ordinary prose, placeholders, cron or dates", () => {
    const clean = [
      "Run at 0 9 * * 1-5 in America/New_York on 2026-09-23.",
      "Set SUPABASE_SERVICE_ROLE_KEY=<your key> in the environment.",
      "API_KEY=${API_KEY} and TOKEN=$(op read $OP_ITEM)",
      "Email the contact at someone@example.com for the demo.",
      "Use the keyword-handoff-comment-watch skill; the monkey is fine.",
      "Version 1.2.3 shipped; see issue #245.",
      "key: engineering-nightly-check",
      "keyword: deploy-2026-check",
    ].join("\n");
    expect(scanText(clean)).toEqual([]);
  });
});
