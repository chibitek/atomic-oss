import { describe, expect, it } from "vitest";
import { BOT_ROLES, foundationDefaults, recommendedBotRoles } from "./bot-roles";

describe("generic starter bots", () => {
  it("uses work and needs, with a general fallback and at most three suggestions", () => {
    expect(recommendedBotRoles({ role: "Software developer" }).map(role => role.id)).toEqual(["coder"]);
    expect(recommendedBotRoles({ role: "Teacher", goals: "Plan tasks and research lessons" }).map(role => role.id)).toEqual(["research", "ops"]);
    expect(recommendedBotRoles({ role: "Baker" }).map(role => role.id)).toEqual(["assistant"]);
    expect(recommendedBotRoles({ goals: "Email, code, research, community and tasks" })).toHaveLength(3);
  });
  it("starts with generic instructions and empty memory, skills, routines and grants", () => {
    for (const role of BOT_ROLES) {
      const draft = foundationDefaults(role);
      expect(draft).toEqual({ profile: { name: role.name, title: role.title, description: role.description, soul: role.soul, approvalMode: "auto" }, memory: {}, skills: [], routines: [] });
      expect(JSON.stringify(draft)).not.toMatch(/chibitek|erick|@|\/Users\/|client.?id/i);
    }
  });
});
