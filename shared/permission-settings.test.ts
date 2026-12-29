import { describe, expect, it } from "vitest";

import {
  DEFAULT_PERMISSION_SETTINGS,
  loosensPermissions,
  parsePermissionSettings,
  suggestRuleFromText,
  textMatches,
  type PermissionRule,
  type PermissionSettings,
} from "./permission-settings.ts";

const rule = (patch: Partial<PermissionRule> = {}): PermissionRule => ({
  id: "r1", decision: "block", description: "Never force push", action: "shell", match: "git push --force", app: "", enabled: true, ...patch,
});
const settings = (patch: Partial<PermissionSettings> = {}): PermissionSettings => ({ ...DEFAULT_PERMISSION_SETTINGS, ...patch });

describe("parsePermissionSettings", () => {
  it("normalizes a valid document and fills defaults", () => {
    const parsed = parsePermissionSettings({ rules: [{ id: "a", decision: "ask", description: "  Ask\nbefore   edits ", action: "edit" }] });
    expect(parsed).toEqual({
      version: 1,
      localExecution: "approval-level",
      rules: [{ id: "a", decision: "ask", description: "Ask before edits", action: "edit", match: "", app: "", enabled: true }],
    });
  });

  it("refuses unknown fields, bad decisions, duplicate ids and empty descriptions", () => {
    expect(parsePermissionSettings({ rules: [], extra: 1 })).toBe("unknown field: extra");
    expect(parsePermissionSettings({ rules: [{ ...rule(), decision: "maybe" }] })).toMatch(/Allow, Ask or Block/);
    expect(parsePermissionSettings({ rules: [rule(), rule()] })).toMatch(/unique id/);
    expect(parsePermissionSettings({ rules: [rule({ description: "   " })] })).toMatch(/describe/);
    expect(parsePermissionSettings({ rules: [{ ...rule(), surprise: true }] })).toMatch(/unknown field surprise/);
    expect(parsePermissionSettings({ localExecution: "sometimes" })).toMatch(/This computer/);
    expect(parsePermissionSettings([])).toMatch(/object/);
    expect(parsePermissionSettings({ version: 2 })).toMatch(/version/);
  });

  it("caps the rule count", () => {
    const many = Array.from({ length: 101 }, (_, index) => rule({ id: "r" + index }));
    expect(parsePermissionSettings({ rules: many })).toMatch(/at most 100/);
  });
});

describe("loosensPermissions", () => {
  const base = settings({ rules: [rule(), rule({ id: "r2", decision: "allow", description: "Allow reads", action: "read", match: "" })] });

  it("treats added Block and Ask rules, stricter This computer and removed Allows as tightening", () => {
    expect(loosensPermissions(base, { ...base, rules: [...base.rules, rule({ id: "r3", decision: "ask" })] })).toBe(false);
    expect(loosensPermissions(base, { ...base, rules: [base.rules[0]] })).toBe(false);
    expect(loosensPermissions(base, { ...base, rules: [base.rules[0], { ...base.rules[1], enabled: false }] })).toBe(false);
    expect(loosensPermissions(base, { ...base, localExecution: "ask" })).toBe(false);
    expect(loosensPermissions(base, { ...base, localExecution: "never" })).toBe(false);
    expect(loosensPermissions(base, { ...base, rules: [...base.rules].reverse() })).toBe(false);
  });

  it("treats new or edited Allows, removed Block or Ask rules and Always allow as loosening", () => {
    expect(loosensPermissions(base, { ...base, rules: [...base.rules, rule({ id: "r3", decision: "allow" })] })).toBe(true);
    expect(loosensPermissions(base, { ...base, rules: [base.rules[0], { ...base.rules[1], match: "" , action: "any" }] })).toBe(true);
    expect(loosensPermissions(base, { ...base, rules: [base.rules[1]] })).toBe(true);
    expect(loosensPermissions(base, { ...base, rules: [{ ...base.rules[0], enabled: false }, base.rules[1]] })).toBe(true);
    expect(loosensPermissions(base, { ...base, rules: [{ ...base.rules[0], match: "git push" }, base.rules[1]] })).toBe(true);
    expect(loosensPermissions(base, { ...base, localExecution: "always" })).toBe(true);
    expect(loosensPermissions({ ...base, localExecution: "never" }, { ...base, localExecution: "approval-level" })).toBe(true);
  });

  it("does not count turning a disabled Allow back on as unchanged", () => {
    const off = { ...base, rules: [base.rules[0], { ...base.rules[1], enabled: false }] };
    expect(loosensPermissions(off, base)).toBe(true);
  });
});

describe("textMatches", () => {
  it("is a case-insensitive contains with * wildcards", () => {
    expect(textMatches("", "anything")).toBe(true);
    expect(textMatches("git push", "Bash $ GIT PUSH origin main")).toBe(true);
    expect(textMatches("git * --force", "git push origin --force")).toBe(true);
    expect(textMatches("git * --force", "git push origin")).toBe(false);
    expect(textMatches("rm -rf", "ls -la")).toBe(false);
  });
});

describe("suggestRuleFromText", () => {
  it("prefills the decision, kind of action and words from the sentence", () => {
    expect(suggestRuleFromText("Never run git push --force")).toEqual({ decision: "block", action: "shell", match: "git push --force", app: "" });
    expect(suggestRuleFromText("Always ask before editing files")).toMatchObject({ decision: "ask", action: "edit" });
    expect(suggestRuleFromText("Allow reading files")).toMatchObject({ decision: "allow", action: "read" });
    expect(suggestRuleFromText("Don't post in Slack")).toMatchObject({ decision: "block", action: "app", app: "slack" });
    expect(suggestRuleFromText("Block anything with \"prod\"")).toMatchObject({ decision: "block", match: "prod" });
    expect(suggestRuleFromText("Ask before clicking on my screen")).toMatchObject({ decision: "ask", action: "computer" });
    expect(suggestRuleFromText("Something vague")).toEqual({ decision: "ask", action: "any", match: "", app: "" });
  });
});
