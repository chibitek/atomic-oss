import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";

// The store module touches window/localStorage at import time.
vi.hoisted(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
});
afterAll(() => vi.unstubAllGlobals());

const { PersonalBadge } = await import("./PersonalBadge");
const { EngineOwnerTag } = await import("./PersonalBot");
const { PayPerUseNoticeCard } = await import("./PayPerUseNotice");
const { offersPersonalBot } = await import("@/lib/personal-bot");
const { planOwnerChoice } = await import("@/lib/setup-wizard");
const { payPerUseScope } = await import("@/lib/pay-per-use");
const en = (await import("@/locales/en.json")).default as Record<string, string>;

describe("the Private Bot on the desktop", () => {
  it("shows a small Private badge", () => {
    const html = renderToStaticMarkup(createElement(PersonalBadge));
    expect(html).toContain("data-personal-badge");
    expect(html).toContain(">Private<");
  });

  it("explains the sidebar entry on hover, without an em dash", () => {
    const hint = "Your Private Bot is just for you. Your company can't read it, and nothing you say here is shared with your work bots.";
    expect(en["personalBot.create"]).toBe("Create your Private Bot");
    expect(en["personalBot.createHint"]).toBe(hint);
    expect(hint).not.toMatch(/[\u2013\u2014]/);
  });

  it("does not offer to create one when the workspace's Private Bot is someone else's", () => {
    expect(offersPersonalBot({ allowed: true, managed: false, useLocalModels: false, readWorkMemory: true, chibiLink: true, chibiLinkAllowed: true, chibiLinkManaged: false, personalAccounts: 0, ownedByAnother: true }, false)).toBe(false);
  });

  it("offers Create your Private Bot only when allowed, not yet created, and not on a paired phone", () => {
    const view = { allowed: true, managed: false, useLocalModels: false, readWorkMemory: true, chibiLink: true, chibiLinkAllowed: true, chibiLinkManaged: false, personalAccounts: 0 };
    expect(offersPersonalBot(view, false)).toBe(true);
    expect(offersPersonalBot({ ...view, botId: "b1" }, false)).toBe(false);
    expect(offersPersonalBot({ ...view, allowed: false }, false)).toBe(false);
    expect(offersPersonalBot(view, true)).toBe(false);
    expect(offersPersonalBot(null, false)).toBe(false);
  });

  it("tags each account Company or Personal, and locks one the organisation manages", () => {
    const open = renderToStaticMarkup(createElement(EngineOwnerTag, { instanceId: "codex-2", owner: "personal" }));
    expect(open).toContain('data-engine-owner="personal"');
    expect(open).toContain('role="radiogroup"');
    expect(open).toMatch(/aria-checked="true"[^>]*>Personal</);
    const locked = renderToStaticMarkup(createElement(EngineOwnerTag, { instanceId: "gateway", owner: "company", locked: true }));
    expect(locked).toContain('data-engine-owner="company"');
    expect(locked).not.toContain('role="radiogroup"');
    expect(renderToStaticMarkup(createElement(EngineOwnerTag, { instanceId: "x", owner: undefined }))).toBe("");
  });

  it("asks before spending the person's own key on its own notice, and explains company fallback separately", () => {
    const html = renderToStaticMarkup(createElement(PayPerUseNoticeCard, {
      episode: { id: "ppu-personal-1", startedAt: 1, scope: "personal" }, busy: null, error: null, onKeepGoing: () => {}, onChoose: () => {},
    }));
    expect(html).toContain("Your Private Bot is waiting");
    expect(html).toContain("Use my key");
    expect(html).toContain("Mezcal requires company-cost confirmation.");
    const company = renderToStaticMarkup(createElement(PayPerUseNoticeCard, {
      episode: { id: "ppu-personal-2", startedAt: 1, scope: "personal", company: true }, busy: null, error: null, onKeepGoing: () => {}, onChoose: () => {},
    }));
    expect(company).toContain("Use company key");
    expect(company).toContain("which the company pays for per request");
    expect(company).not.toContain("Use my key");
    expect(payPerUseScope({ id: "a", startedAt: 1, scope: "personal" }).base).toBe("/api/personal-bot/pay-per-use");
    expect(payPerUseScope({ id: "a", startedAt: 1 }).base).toBe("/api/engine-tiers/pay-per-use");
  });

  it("settles a plan's owner in the wizard: the Chibitek company path is Company, the rest is asked once", () => {
    expect(planOwnerChoice("claude", true)).toEqual({ fixed: true, personal: false });
    expect(planOwnerChoice("gemini", true)).toEqual({ fixed: true, personal: false });
    expect(planOwnerChoice("grok", true)).toEqual({ fixed: false, personal: true });
    expect(planOwnerChoice("claude", false)).toEqual({ fixed: false, personal: false });
  });

  it("writes every new string plainly: no em dashes, no emojis", () => {
    const keys = Object.keys(en).filter((key) => /^(personalBot|owner|setup\.owner|payPerUse\.personal)\./.test(key) || key === "settings.section.personalBot");
    expect(keys.length).toBeGreaterThan(40);
    for (const key of keys) {
      expect(en[key], key).not.toMatch(/\u2014/);
      expect(en[key], key).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
