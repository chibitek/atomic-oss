import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHIEF_OF_STAFF_LOCKED, hasChiefOfStaffIdentity } from "../shared/chief-of-staff.ts";
import { CHIBI_AVATAR_URL } from "../shared/bot-avatar.ts";
import { CHIBI_PROFILE, builtinChibiPatchRefusal, builtinChibiViolation } from "./builtin-chibi.ts";

const chibi = {
  id: "chibi", name: "Chibi", builtin: "chibi", color: "teal", chiefOfStaff: true, pinned: true,
  avatarUrl: CHIBI_AVATAR_URL, avatarCrop: "circle",
};
const helper = { id: "helper", name: "Helper", color: "blue" };
const lead = { id: "lead", name: "Lead", color: "red", section: "Sales", chiefOfStaff: true };

describe("Chibi's locked identity", () => {
  it("refuses any request that changes Chibi's name, look or role", () => {
    for (const body of [
      { name: "Chibbers" }, { name: 7 }, { color: "purple" }, { avatarUrl: null }, { avatarUrl: "/api/attachments/a.png" },
      { avatarCrop: "mascot" }, { mascotBody: "shield" }, { mascotExpression: "wink" },
      { chiefOfStaff: false }, { hidden: true }, { pinned: false }, { section: "Sales" },
    ]) {
      expect(builtinChibiPatchRefusal(chibi, body, chibi), JSON.stringify(body)).toBe(CHIEF_OF_STAFF_LOCKED);
    }
  });

  it("lets through the fixed values and everything that is not identity", () => {
    for (const body of [
      { name: "Chibi" }, { name: " Chibi " }, { color: "teal" }, { avatarCrop: "circle" }, { mascotBody: null }, { mascotExpression: null },
      { title: "Lead orchestrator" }, { soul: "Plan first." }, { description: "Runs the team." }, { chiefOfStaff: true }, { section: null },
      { modelSelection: { instanceId: "codex", model: "gpt" } }, { unread: true },
    ]) {
      expect(builtinChibiPatchRefusal(chibi, body, chibi), JSON.stringify(body)).toBeUndefined();
    }
  });

  it("keeps General's Chief of Staff role for Chibi alone; team chiefs stay in their team", () => {
    expect(builtinChibiPatchRefusal(helper, { chiefOfStaff: true }, chibi)).toBe(CHIEF_OF_STAFF_LOCKED);
    expect(builtinChibiPatchRefusal(lead, { section: null }, chibi)).toBe(CHIEF_OF_STAFF_LOCKED);
    expect(builtinChibiPatchRefusal(lead, { section: "Design" }, chibi)).toBeUndefined();
    expect(builtinChibiPatchRefusal({ ...helper, section: "Design" }, { chiefOfStaff: true }, chibi)).toBeUndefined();
    expect(builtinChibiPatchRefusal(helper, { name: "Chibi", color: "teal" }, chibi)).toBeUndefined();
  });

  it("refuses a staged roster that restyles Chibi or seats another General chief", () => {
    expect(builtinChibiViolation(chibi, [chibi, helper, lead])).toBeUndefined();
    expect(builtinChibiViolation(chibi, [{ ...chibi, color: "purple" }])).toBe(CHIEF_OF_STAFF_LOCKED);
    expect(builtinChibiViolation(chibi, [{ ...chibi, mascotBody: "shield" }])).toBe(CHIEF_OF_STAFF_LOCKED);
    expect(builtinChibiViolation(chibi, [{ ...chibi, name: "Boss" }])).toBe(CHIEF_OF_STAFF_LOCKED);
    expect(builtinChibiViolation(chibi, [chibi, { ...helper, chiefOfStaff: true }])).toBe(CHIEF_OF_STAFF_LOCKED);
    expect(builtinChibiViolation(chibi, [helper])).toBe(CHIEF_OF_STAFF_LOCKED);
  });

  it("recognises exactly the fixed look", () => {
    expect(hasChiefOfStaffIdentity(chibi)).toBe(true);
    expect(hasChiefOfStaffIdentity({ ...chibi, mascotExpression: "wink" })).toBe(false);
    expect(hasChiefOfStaffIdentity({ ...chibi, avatarCrop: "square" })).toBe(false);
  });
});

describe("Chibi's default profile", () => {
  it("logs every feature request in Mochii and matches the Atomic Team package", () => {
    expect(CHIBI_PROFILE.soul).toContain("Every new feature the person asks for is logged as a Mochii task with the full requirements");
    expect(CHIBI_PROFILE.soul).toContain("send the person the task link");
    expect(CHIBI_PROFILE.soul).toContain("add it to that feature's task as a comment");
    const markdown = readFileSync(join(import.meta.dirname, "..", "docs", "chibitek", "atomic-team.md"), "utf8");
    const chibi = markdown.split("  - key: chibi\n")[1].split("  - key: ")[0];
    expect(chibi).toContain(`    soul: ${JSON.stringify(CHIBI_PROFILE.soul)}\n`);
  });
});
