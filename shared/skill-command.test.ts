import { expect, it } from "vitest";
import { expandSkillCommand } from "./skill-command.ts";

it("lists real available skills without executing one", () => {
  expect(expandSkillCommand("/skills")).toContain("do not invent skills or execute one");
  expect(expandSkillCommand("/skills review")).toContain("Filter the list for this request: review");
  expect(expandSkillCommand("/skill")).toBe(expandSkillCommand("/skills"));
});
it("preserves the requested skill and task without granting permissions", () => {
  const text = expandSkillCommand("/SKILL ct-review-architect\nReview these changes");
  expect(text).toContain("ct-review-architect\nReview these changes");
  expect(text).toContain("Existing permissions and approval requirements still apply");
  expect(text).toContain("Read its instructions before acting");
});
it("does not rewrite prose, code or other commands", () => {
  for (const text of ["Use /skill later", "```\n/skill review\n```", "/skillful", "/learn review", "/skills-extra"]) {
    expect(expandSkillCommand(text)).toBe(text);
  }
});
