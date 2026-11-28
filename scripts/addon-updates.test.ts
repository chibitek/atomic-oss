import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { ADDONS } from "../shared/addons.ts";
import { TITLE_PREFIX, planIssue } from "./addon-updates.ts";

const ponytail = ADDONS[0];
const newer = { version: "4.10.0", url: "https://github.com/DietrichGebert/ponytail/releases/tag/v4.10.0" };

describe("add-on update issues", () => {
  it("opens one issue for a newer release, with the review checklist", () => {
    const plan = planIssue(ponytail, newer, []);
    expect(plan).toMatchObject({ action: "create", title: `${TITLE_PREFIX}Ponytail 4.10.0` });
    const body = plan.action === "create" ? plan.body : "";
    expect(body).toContain(newer.url);
    expect(body).toContain("Atomic ships 4.8.4 (commit 14a0d79)");
    for (const step of ["threat review", "resources/plugins/ponytail", "shared/addons.ts", "NOTICE", "server/addons.test.ts"]) expect(body).toContain(step);
  });

  it("does nothing when upstream is not newer or unknown", () => {
    expect(planIssue(ponytail, { ...newer, version: "4.8.4" }, [])).toEqual({ action: "none" });
    expect(planIssue(ponytail, { ...newer, version: "4.8.0" }, [])).toEqual({ action: "none" });
    expect(planIssue(ponytail, null, [])).toEqual({ action: "none" });
  });

  it("updates the open issue instead of opening another, and leaves an identical one alone", () => {
    const open = [{ number: 7, title: `${TITLE_PREFIX}Ponytail 4.9.0`, body: "old" }];
    expect(planIssue(ponytail, newer, open)).toMatchObject({ action: "update", number: 7, title: `${TITLE_PREFIX}Ponytail 4.10.0` });
    const current = planIssue(ponytail, newer, []);
    if (current.action !== "create") throw new Error("expected a new issue");
    expect(planIssue(ponytail, newer, [{ number: 7, title: current.title, body: current.body }])).toEqual({ action: "none" });
  });

  it("runs weekly and on demand with only issue write access and pinned actions", () => {
    const workflow = parse(readFileSync(new URL("../.github/workflows/addon-updates.yml", import.meta.url), "utf8"));
    expect(workflow.on.schedule).toHaveLength(1);
    expect(workflow.on).toHaveProperty("workflow_dispatch");
    expect(workflow.permissions).toEqual({ contents: "read", issues: "write" });
    for (const step of workflow.jobs.check.steps) if (step.uses) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
  });
});
