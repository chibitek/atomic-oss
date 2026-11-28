// Subscription bots wear their provider's official logo inside a Chibitek
// ring (docs/chibitek/provider-logos.md). The vendors forbid altering their
// marks, so these tests pin three things: every path we draw is the vendor's
// own file byte for byte, only the ring ever moves, and reduced motion stops
// even that.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(import("./CursorAvatar"), async (importOriginal) => ({
  ...(await importOriginal()),
  CursorAvatar: (() => createElement("span", { "data-mascot": "" })) as never,
}));

import { BotAvatar } from "./Avatar";
import { PROVIDER_LOGOS, providerLogo } from "./ProviderLogos";
import {
  PROVIDER_RING_MIN_SIZE,
  ProviderLogoAvatar,
  providerAvatarActivity,
} from "./ProviderLogoAvatar";
import {
  CLAUDE_SPARK_PATHS,
  CURSOR_CUBE_PATHS,
  GROK_MARK_PATHS,
  OPENAI_BLOSSOM_PATHS,
  QWEN_MARK_PATHS,
} from "./provider-logo-paths";
import { SUBSCRIPTION_PROVIDERS } from "../../shared/subscription-bots";

const here = dirname(fileURLToPath(import.meta.url));
const logoFile = (name: string) => readFileSync(join(here, "../../public/provider-logos", name), "utf8");
const pathsIn = (svg: string) => [...svg.matchAll(/<path[^>]* d="([^"]+)"/g)].map(([, d]) => d);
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

describe("official provider logos", () => {
  it("draws each vendor's own path data, unchanged, from the files in public/", () => {
    const pairs: [readonly string[], string[]][] = [
      [CLAUDE_SPARK_PATHS, ["claude.svg"]],
      [OPENAI_BLOSSOM_PATHS, ["openai-black.svg", "openai-white.svg"]],
      [GROK_MARK_PATHS, ["grok-black.svg", "grok-white.svg"]],
      [QWEN_MARK_PATHS, ["qwen.svg"]],
      [CURSOR_CUBE_PATHS, ["cursor-light.svg", "cursor-dark.svg"]],
    ];
    for (const [paths, files] of pairs) {
      expect(paths.length).toBeGreaterThan(0);
      // the light and dark files a vendor ships are the same shape
      for (const file of files) expect({ file, paths: pathsIn(logoFile(file)) }).toEqual({ file, paths: [...paths] });
    }
  });

  it("paints each mark only in the colours its vendor's files carry", () => {
    const markup = (provider: string) => html(createElement(ProviderLogoAvatar, { provider, size: 44, label: provider }));
    expect(markup("claude")).toContain('fill="#D97757"');
    expect(markup("qwen")).toContain('fill="#082DFF"');
    expect(markup("chatgpt")).toContain("fill:light-dark(black, white)");
    expect(markup("grok")).toContain("fill:light-dark(#050505, #FCFCFC)");
    expect(markup("cursor")).toContain("fill:light-dark(#26251e, #edecec)");
    expect(markup("gemini")).toContain('src="/provider-logos/gemini.png"');
    expect(markup("meta")).toContain('src="/provider-logos/meta.png"');
    // and those colours really are the vendor files' own
    expect(logoFile("claude.svg")).toContain('fill="#D97757"');
    expect(logoFile("openai-black.svg")).toContain('fill="black"');
    expect(logoFile("openai-white.svg")).toContain('fill="white"');
    expect(logoFile("cursor-light.svg")).toContain("#26251e");
    expect(logoFile("cursor-dark.svg")).toContain("#edecec");
  });
});

describe("provider logo mapping", () => {
  it("has an entry for every subscription provider", () => {
    expect(Object.keys(PROVIDER_LOGOS).sort()).toEqual(SUBSCRIPTION_PROVIDERS.map((p) => p.id).sort());
  });

  it.each([
    ["claude", "claude"],
    ["chatgpt", "chatgpt"],
    ["gemini", "gemini"],
    ["grok", "grok"],
    ["qwen", "qwen"],
    ["cursor", "cursor"],
    ["meta", "meta"],
    ["mistral", "mistral"],
  ])("%s wears its official logo", (provider, logo) => {
    expect(providerLogo(provider).kind).toBe("official");
    const markup = html(createElement(ProviderLogoAvatar, { provider, size: 44, label: "Bot" }));
    expect(markup).toContain(`data-provider-logo="${logo}"`);
    expect(markup).toContain('data-provider-logo-kind="official"');
  });

  it("gives Kimi a neutral monogram: Moonshot's terms do not cover a product UI", () => {
    const entry = providerLogo("kimi");
    expect(entry).toMatchObject({ kind: "monogram", letter: "K" });
    const markup = html(createElement(ProviderLogoAvatar, { provider: "kimi", size: 44, label: "Kimi" }));
    expect(markup).toContain('data-provider-logo="monogram"');
    expect(markup).not.toContain("#1783FF");
  });

  it("gives MiniMax and Z.ai monograms: neither publishes a brand kit or logo terms", () => {
    expect(providerLogo("minimax")).toMatchObject({ kind: "monogram", letter: "M" });
    expect(providerLogo("zai")).toMatchObject({ kind: "monogram", letter: "Z" });
  });

  it("falls back to a monogram of the first letter for an unknown provider", () => {
    expect(providerLogo("perplexity")).toMatchObject({ kind: "monogram", letter: "P" });
    expect(providerLogo("")).toMatchObject({ kind: "monogram", letter: "?" });
    const markup = html(createElement(ProviderLogoAvatar, { provider: "perplexity", size: 44, label: "Perplexity" }));
    expect(markup).toContain('data-provider-logo="monogram"');
    expect(markup).toContain(">P<");
  });
});

describe("ProviderLogoAvatar motion", () => {
  it("maps the bot's state to idle, thinking or speaking", () => {
    expect(providerAvatarActivity(undefined)).toBe("idle");
    expect(providerAvatarActivity("happy")).toBe("idle");
    expect(providerAvatarActivity("thinking")).toBe("thinking");
    expect(providerAvatarActivity("working")).toBe("thinking");
    expect(providerAvatarActivity("searching")).toBe("thinking");
    expect(providerAvatarActivity("sending")).toBe("speaking");
    expect(providerAvatarActivity("writing")).toBe("speaking");
  });

  it("moves only the ring: three particles while thinking, a breathing ring while speaking", () => {
    reduceMotion(false);
    const thinking = html(createElement(ProviderLogoAvatar, { provider: "claude", size: 44, label: "Claude", state: "working" }));
    expect(thinking).toContain('data-motion="animated"');
    expect(thinking).toContain('data-activity="thinking"');
    expect(thinking.match(/provider-ring-spin/g)).toHaveLength(3);
    const speaking = html(createElement(ProviderLogoAvatar, { provider: "claude", size: 44, label: "Claude", state: "sending" }));
    expect(speaking).toContain("provider-ring-breathe");
    const idle = html(createElement(ProviderLogoAvatar, { provider: "claude", size: 44, label: "Claude" }));
    expect(idle.match(/provider-ring-spin/g)).toHaveLength(1);
    // the logo's own svg carries no animation class and no transform
    for (const markup of [thinking, speaking, idle]) {
      const logo = markup.slice(markup.indexOf('data-provider-logo="claude"') - 200);
      expect(logo).not.toMatch(/data-provider-logo="claude"[^>]*(transform|animation|class="provider-ring)/);
    }
  });

  it("stills the ring under reduced motion, keeping the activity as its weight", () => {
    reduceMotion(true);
    const markup = html(createElement(ProviderLogoAvatar, { provider: "chatgpt", size: 44, label: "ChatGPT", state: "thinking" }));
    expect(markup).toContain('data-motion="static"');
    expect(markup).toContain('data-activity="thinking"');
    expect(markup).not.toContain("provider-ring-spin");
    expect(markup).not.toContain("provider-ring-breathe");
    expect(markup).toContain('stroke-opacity="0.5"');
  });

  it("holds still when the caller asks for a resting avatar", () => {
    reduceMotion(false);
    const markup = html(createElement(ProviderLogoAvatar, { provider: "grok", size: 44, label: "Grok", state: "working", animated: false }));
    expect(markup).toContain('data-motion="static"');
    expect(markup).not.toContain("provider-ring-spin");
  });

  it("drops the ring on a tile too small to carry one", () => {
    const markup = html(createElement(ProviderLogoAvatar, { provider: "claude", size: PROVIDER_RING_MIN_SIZE - 8, label: "Claude" }));
    expect(markup).not.toContain("provider-ring");
    expect(markup).toContain('data-provider-logo="claude"');
  });
});

describe("BotAvatar for a subscription bot", () => {
  const bot = { name: "Claude (Personal)", color: "orange" as const, subscription: { provider: "claude" } };

  it("wears the official logo avatar, labelled with the bot's name", () => {
    reduceMotion(false);
    const markup = html(createElement(BotAvatar, { bot, size: 44, state: "thinking" }));
    expect(markup).toContain('data-subscription-avatar="claude"');
    expect(markup).toContain('aria-label="Claude (Personal)"');
    expect(markup).toContain('data-activity="thinking"');
    expect(markup).not.toContain("data-mascot");
  });

  it("keeps the person's own mascot when they chose one", () => {
    const markup = html(createElement(BotAvatar, { bot: { ...bot, mascotBody: "cursor" as const }, size: 44 }));
    expect(markup).not.toContain("data-subscription-avatar");
  });
});
