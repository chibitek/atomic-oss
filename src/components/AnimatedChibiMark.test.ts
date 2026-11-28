import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/state/store", () => ({ api: vi.fn(), useStore: () => ({ state: {}, dispatch: vi.fn() }) }));
// The real mascot needs a browser; a marker is enough to tell it apart.
vi.mock("./Avatar", () => ({
  BotAvatar: ({ bot }: { bot: { name?: string } }) => createElement("span", { "data-bot-avatar": bot.name ?? "" }),
}));

import { AnimatedChibiMark, CHIBI_MARK_RINGS } from "./AnimatedChibiMark";
import { StartingScreen } from "./StartingScreen";
import { ThinkingAvatar } from "./ThinkingAvatar";
import { WelcomeStep } from "./setup/steps/WelcomeStep";
import { CHIEF_OF_STAFF_AVATAR_URL } from "../../shared/chief-of-staff";

const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);
const reduceMotion = (reduce: boolean) =>
  vi.stubGlobal("window", {
    matchMedia: (query: string) => ({
      matches: reduce && query === "(prefers-reduced-motion: reduce)",
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });

afterEach(() => vi.unstubAllGlobals());

describe("AnimatedChibiMark", () => {
  it("orbits three particles around Chibi's official mark, with the iOS rings", () => {
    const markup = html(createElement(AnimatedChibiMark, { size: 100 }));
    expect(markup).toContain('data-chibi-mark="animated"');
    expect(markup).toContain(`href="${CHIEF_OF_STAFF_AVATAR_URL}"`);
    expect(markup.match(/<ellipse/g)).toHaveLength(3);
    expect(markup.match(/<circle/g)).toHaveLength(3);
    expect(CHIBI_MARK_RINGS.map((ring) => [ring.rotation, ring.period, ring.phase])).toEqual([
      [-18, 4.6, 0],
      [46, 5.4, 0.33],
      [108, 5, 0.66],
    ]);
    for (const ring of CHIBI_MARK_RINGS) {
      expect(markup).toContain(`rotate(${ring.rotation})`);
      expect(markup).toContain(`animation-duration:${ring.period}s`);
      expect(markup).toContain(`fill="${ring.color}"`);
    }
    // decorative: the text beside it says what is happening
    expect(markup).toContain('aria-hidden="true"');
  });

  it("places each particle on the iOS wall-clock timeline", () => {
    vi.spyOn(Date, "now").mockReturnValue(4600 * 10 + 2300);
    const markup = html(createElement(AnimatedChibiMark));
    vi.restoreAllMocks();
    // ring 1: (48.3 s / 4.6 s + 0) mod 1 = 0.5, so halfway round: -2.3 s
    const delays = [...markup.matchAll(/animation-delay:(-[\d.]+)s/g)].map((match) => Number(match[1]));
    expect(delays[0]).toBeCloseTo(-2.3, 6);
    // ring 2 (spin and counter-spin share it): (48.3 / 5.4 + 0.33) mod 1
    expect(delays[2]).toBeCloseTo(-(((48.3 / 5.4 + 0.33) % 1) * 5.4), 6);
  });

  it("shows the static mark alone under reduced motion", () => {
    reduceMotion(true);
    const markup = html(createElement(AnimatedChibiMark, { size: 100 }));
    expect(markup).toContain('data-chibi-mark="static"');
    expect(markup).toContain(`href="${CHIEF_OF_STAFF_AVATAR_URL}"`);
    expect(markup).not.toContain("<ellipse");
    expect(markup).not.toContain("<circle");
    expect(markup).not.toContain("animation");
  });

  it("animates when motion is allowed", () => {
    reduceMotion(false);
    expect(html(createElement(AnimatedChibiMark))).toContain('data-chibi-mark="animated"');
  });
});

describe("where the animated mark shows", () => {
  it("is above the text while Atomic starts, and not once it is connected", () => {
    const starting = html(createElement(StartingScreen, { connected: false }));
    expect(starting).toContain("data-chibi-mark");
    expect(starting).toContain("Starting Atomic");
    expect(starting.indexOf("data-chibi-mark")).toBeLessThan(starting.indexOf("Starting Atomic"));
    expect(starting).not.toContain("pnpm dev:server");
    expect(html(createElement(StartingScreen, { connected: false, devHint: true }))).toContain("pnpm dev:server");

    const connected = html(createElement(StartingScreen, { connected: true }));
    expect(connected).not.toContain("data-chibi-mark");
    expect(connected).toContain("No bots yet");
  });

  it("is at the top of the setup wizard's welcome screen", () => {
    const markup = html(createElement(WelcomeStep, { name: "", chibitek: undefined, onName: () => {}, onChibitek: () => {} }));
    expect(markup).toContain("data-chibi-mark");
    expect(markup.indexOf("data-chibi-mark")).toBeLessThan(markup.indexOf("What should your bots call you?"));
  });

  it("is Chibi's thinking avatar, and only Chibi's", () => {
    const chibi = html(createElement(ThinkingAvatar, { bot: { name: "Chibi", color: "teal", builtin: "chibi" }, state: "thinking" }));
    expect(chibi).toContain("data-chibi-mark");
    expect(chibi).not.toContain("data-bot-avatar");

    for (const state of ["thinking", "working"] as const) {
      const other = html(createElement(ThinkingAvatar, { bot: { name: "Scout", color: "green" }, state }));
      expect(other).not.toContain("data-chibi-mark");
      expect(other).toContain('data-bot-avatar="Scout"');
    }
  });

  it("is what the chat and rooms show beside Thinking", () => {
    for (const file of ["./ChatView.tsx", "./GroupView.tsx"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      const presence = source.slice(source.indexOf("<TurnPresence"), source.indexOf("visible={presenceVisible}", source.indexOf("<TurnPresence")));
      expect(presence, file).toContain("<ThinkingAvatar");
      expect(presence, file).not.toContain("<BotAvatar");
    }
  });
});

describe("the startup window's animated mark", () => {
  it("rides the same rings as the app's mark", async () => {
    const splash = await import("../../electron/animated-chibi-mark.mjs");
    expect(splash.CHIBI_MARK_RINGS).toEqual(CHIBI_MARK_RINGS.map((ring) => ({ ...ring })));
  });

  it("animates with CSS only and drops the rings when motion is reduced", async () => {
    const splash = await import("../../electron/animated-chibi-mark.mjs");
    const svg: string = splash.animatedChibiMarkSvg({ size: 110, artHref: "data:image/png;base64,AA==", now: 0 });
    expect(svg.match(/class="chibi-mark-orbit"/g)).toHaveLength(3);
    expect(svg).toContain('href="data:image/png;base64,AA=="');
    expect(splash.ANIMATED_CHIBI_MARK_CSS).toMatch(/prefers-reduced-motion:reduce\)\{\.chibi-mark-orbit\{display:none\}/);
    expect(svg).not.toMatch(/<script/);
  });
});
