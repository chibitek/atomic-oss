import { describe, expect, it } from "vitest";

import { classifyApproval, gateAction, isBlanketStage, stopCategories } from "./approval-gate.ts";

describe("classifyApproval", () => {
  it.each(["yes", "Yes, go ahead.", "Approved", "LGTM", "ship it", "Go for it!", "ok, proceed", "proceed", "confirmed", "no problem, go ahead"])(
    "%j is approval",
    (reply) => {
      expect(classifyApproval(reply).verdict).toBe("approved");
    },
  );

  it.each(["sure, maybe", "I think so", "Looks reasonable", "yes I guess", "probably fine", "Sounds good", "yes?", "should be fine", "up to you"])(
    "%j is hedged, not approval",
    (reply) => {
      expect(classifyApproval(reply).verdict).toBe("hedged");
    },
  );

  it.each(["no", "not yet", "wait, hold off", "don't deploy", "stop"])("%j is declined", (reply) => {
    expect(classifyApproval(reply).verdict).toBe("declined");
  });

  it.each(["", "ok", "sure", "hmm", "interesting plan"])("%j is unclear", (reply) => {
    expect(classifyApproval(reply).verdict).toBe("unclear");
  });
});

describe("stopCategories", () => {
  it.each([
    ["Add OAuth login for the admin panel", ["auth"]],
    ["Run the prisma migrate deploy on staging", ["migration", "deploy"]],
    ["Wire Stripe checkout", ["payment"]],
    ["rm -rf build/ and delete old records", ["delete"]],
    ["vercel --prod", ["deploy"]],
    ["Set the API key in .env", ["secret"]],
    ["Rename a helper and add a unit test", []],
  ])("%j touches %j", (action, categories) => {
    expect(stopCategories(action)).toEqual(categories);
  });
});

describe("gateAction", () => {
  it("lets an ordinary step run after one explicit plan approval", () => {
    expect(gateAction({ action: "Add a unit test for the parser", planReply: "yes" })).toMatchObject({ proceed: true, categories: [] });
  });

  it("does not run on a hedged plan approval", () => {
    const decision = gateAction({ action: "Add a unit test", planReply: "sure, maybe" });
    expect(decision.proceed).toBe(false);
    expect(decision.plan.verdict).toBe("hedged");
  });

  it.each(["Deploy to production", "Drop table users", "Rotate the signing keys", "Change login roles", "Refund the invoice", "Add a migration"])(
    "always stops for %j even with the plan approved",
    (action) => {
      const decision = gateAction({ action, planReply: "approved" });
      expect(decision.proceed).toBe(false);
      expect(decision.reason).toMatch(/^stop: /);
    },
  );

  it("runs a stop step only with its own explicit approval", () => {
    expect(gateAction({ action: "Deploy to production", planReply: "yes", actionReply: "I think so" }).proceed).toBe(false);
    expect(gateAction({ action: "Deploy to production", planReply: "yes", actionReply: "yes, deploy" }).proceed).toBe(true);
  });
});

describe("isBlanketStage", () => {
  it.each(["git add -A", "git add .", "git add --all", "git add -u", "git commit -am 'x'", "git commit -a -m x", "cd x && git add . && git commit -m y"])(
    "%j stages everything",
    (command) => {
      expect(isBlanketStage(command)).toBe(true);
    },
  );

  it.each(["git add server/a.ts server/a.test.ts", "git commit -m 'add parser'", "git add ./server/a.ts", "git commit --amend -m x"])("%j is fine", (command) => {
    expect(isBlanketStage(command)).toBe(false);
  });
});
