import { describe, expect, it } from "vitest";

import { badgeText } from "./badge-count.ts";
import {
  HITL_GATE_MARKER,
  HITL_MAX_OPTIONS,
  HITL_ROUTINE_TEMPLATES,
  hitlBadge,
  hitlOptionsHeadline,
  hitlOutboundKind,
  hitlRoutineTemplate,
  hitlTemplateSeed,
  isHitlGatedPrompt,
  parseHitlOptions,
} from "./hitl-routine-templates.ts";

describe("HITL routine template bundle", () => {
  it("ships the four approved templates", () => {
    expect(HITL_ROUTINE_TEMPLATES.map((template) => template.id)).toEqual([
      "daily-source-scan",
      "noon-improvement-options",
      "daily-seo-aeo-suggestions",
      "newsletter-presend-review",
    ]);
    expect(hitlRoutineTemplate("noon-improvement-options")?.time).toBe("12:00");
    expect(hitlRoutineTemplate("missing")).toBeUndefined();
  });

  it("starts every prompt with the gate marker and the approval rules", () => {
    for (const template of HITL_ROUTINE_TEMPLATES) {
      expect(template.prompt.startsWith(HITL_GATE_MARKER)).toBe(true);
      expect(isHitlGatedPrompt(template.prompt)).toBe(true);
      expect(template.prompt).toContain("Wait for my explicit approval");
      expect(template.prompt).toContain("at most 3 options");
      expect(template.prompt.length).toBeLessThan(20_000);
      expect(template.name.length).toBeLessThanOrEqual(80);
      expect(template.gatedActions.length).toBeGreaterThan(0);
    }
    expect(hitlRoutineTemplate("newsletter-presend-review")?.gatedActions).toContain("send");
  });

  it("does not treat ordinary routines as gated", () => {
    expect(isHitlGatedPrompt("Summarize overnight news")).toBe(false);
    expect(isHitlGatedPrompt(undefined)).toBe(false);
    expect(isHitlGatedPrompt(`Notes\n${HITL_GATE_MARKER}`)).toBe(false);
  });

  it("uses no em dashes in template copy", () => {
    for (const template of HITL_ROUTINE_TEMPLATES) {
      expect(`${template.name} ${template.summary} ${template.prompt}`).not.toMatch(/\u2014/);
    }
  });

  it("seeds a paused daily routine at the template time", () => {
    const template = hitlRoutineTemplate("newsletter-presend-review")!;
    const seed = hitlTemplateSeed(template, Date.now(), (day, time) => day + time.length);
    expect(seed.startPaused).toBe(true);
    expect(seed.schedule).toEqual({ type: "daily", time: "07:30", weekdays: [1, 2, 3, 4, 5] });
    expect(seed.description).toBe(template.prompt);
    expect(seed.name).toBe(template.name);
  });
});

describe("HITL outbound detection", () => {
  it("recognises sends, publishes and deploys", () => {
    expect(hitlOutboundKind("mcp__resend__send_email", "")).toBe("send");
    expect(hitlOutboundKind("send_newsletter", "")).toBe("send");
    expect(hitlOutboundKind("Bash", "curl -X POST https://api.resend.com/emails -d @draft.json")).toBe("send");
    expect(hitlOutboundKind("Bash", "pnpm publish")).toBe("publish");
    expect(hitlOutboundKind("mcp__x__publish_post", "")).toBe("publish");
    expect(hitlOutboundKind("Bash", "vercel deploy --prod")).toBe("deploy");
    expect(hitlOutboundKind("Bash", "gh pr merge 12 --squash")).toBe("deploy");
  });

  it("leaves reads and drafts alone", () => {
    expect(hitlOutboundKind("Read", "draft.md")).toBeNull();
    expect(hitlOutboundKind("mcp__resend__list_emails", "")).toBeNull();
    expect(hitlOutboundKind("Write", "newsletters/draft-2026-12-24.md")).toBeNull();
    expect(hitlOutboundKind("WebFetch", "https://example.com/seo")).toBeNull();
  });
});

describe("HITL ranked options and badge cap", () => {
  const report = [
    "Here are today's options:",
    "1. Fix the broken pricing link",
    "2) Add FAQ schema to /features",
    "**3.** Rewrite the homepage title",
    "4. Compress hero images",
    "5. Update the footer",
  ].join("\n");

  it("keeps at most three ranked options", () => {
    expect(HITL_MAX_OPTIONS).toBe(3);
    expect(parseHitlOptions(report)).toEqual([
      { rank: 1, text: "Fix the broken pricing link" },
      { rank: 2, text: "Add FAQ schema to /features" },
      { rank: 3, text: "Rewrite the homepage title" },
    ]);
    expect(parseHitlOptions(report, 10)).toHaveLength(3);
    expect(parseHitlOptions("")).toEqual([]);
  });

  it("never shows a badge count above 10", () => {
    expect(hitlBadge(4)).toBe("4");
    expect(hitlBadge(10)).toBe("10");
    expect(hitlBadge(11)).toBe("10+");
    expect(hitlBadge(250)).toBe(badgeText(250));
    expect(hitlOptionsHeadline(3, "improvement options")).toBe("3 improvement options ready for you");
    expect(hitlOptionsHeadline(1, "findings")).toBe("1 finding ready for you");
    expect(hitlOptionsHeadline(12)).toBe("10+ options ready for you");
    expect(hitlOptionsHeadline(0)).toBe("Nothing needs you");
  });
});
