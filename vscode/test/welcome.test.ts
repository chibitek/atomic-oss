import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  buildWelcome,
  clip,
  escapeHtml,
  firstSentence,
  pickGreeting,
  renderWelcome,
  showWhatsNew,
  welcomeTips,
  whatsNewHeadline,
} from "../src/welcome";
import { english, welcomeStrings, type Translate } from "../src/welcome-strings";
import { RELEASE_NOTES } from "../../src/lib/release-notes";

const strings = welcomeStrings(english);

const NOTES = [
  { version: "1.2.9", added: ["Older thing."] },
  { version: "1.2.10", improved: ["Faster sync. Also smaller."], added: [] },
  { version: "1.2.3", fixed: ["Old fix."] },
];

describe("pickGreeting", () => {
  it("picks by the injected random number", () => {
    const list = ["a", "b", "c", "d"];
    expect(pickGreeting(list, () => 0)).toBe("a");
    expect(pickGreeting(list, () => 0.5)).toBe("c");
    expect(pickGreeting(list, () => 0.9999)).toBe("d");
  });

  it("clamps out-of-range randoms and handles an empty list", () => {
    expect(pickGreeting(["a", "b"], () => 1)).toBe("b");
    expect(pickGreeting(["a", "b"], () => -1)).toBe("a");
    expect(pickGreeting([], () => 0.3)).toBe("");
  });

  it("has 5 to 8 greetings without em dashes or emojis", () => {
    expect(strings.greetings.length).toBeGreaterThanOrEqual(5);
    expect(strings.greetings.length).toBeLessThanOrEqual(8);
    for (const greeting of strings.greetings) {
      expect(greeting).not.toMatch(/—/);
      expect(greeting).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});

describe("what's new headline", () => {
  it("takes the first sentence", () => {
    expect(firstSentence("Ask any bot to connect an app, like \"connect my QuickBooks\", and it checks. If not, it says so.")).toBe(
      "Ask any bot to connect an app, like \"connect my QuickBooks\", and it checks.",
    );
    expect(firstSentence("Settings > General > Basics shows it")).toBe("Settings > General > Basics shows it");
    expect(firstSentence("Version 0.1.2 is out. Enjoy.")).toBe("Version 0.1.2 is out.");
  });

  it("clips on a word boundary with an ellipsis", () => {
    const long = "word ".repeat(60).trim();
    const clipped = clip(long, 140);
    expect(clipped.length).toBeLessThanOrEqual(140);
    expect(clipped.endsWith("word…")).toBe(true);
    expect(clip("short", 140)).toBe("short");
    expect(clip("Pick Bug or Idea, describe it, and choose whether", 30)).toBe("Pick Bug or Idea, describe it…");
  });

  it("uses the newest version and falls back from added to improved to fixed", () => {
    expect(whatsNewHeadline(NOTES)).toEqual({ version: "1.2.10", headline: "Faster sync." });
    expect(whatsNewHeadline([{ version: "2.0.0", fixed: ["Fixed: a crash. More."] }])).toEqual({ version: "2.0.0", headline: "Fixed: a crash." });
    expect(whatsNewHeadline([])).toBeUndefined();
    expect(whatsNewHeadline([{ version: "1.0.0" }])).toBeUndefined();
  });

  it("derives a short headline from the real release notes", () => {
    const news = whatsNewHeadline(RELEASE_NOTES);
    expect(news?.version).toBe(RELEASE_NOTES[0]!.version);
    expect(news!.headline.length).toBeGreaterThan(10);
    expect(news!.headline.length).toBeLessThanOrEqual(140);
  });
});

describe("dismissal", () => {
  it("shows until dismissed, and again only for a newer version", () => {
    expect(showWhatsNew("0.1.126", undefined)).toBe(true);
    expect(showWhatsNew("0.1.126", "0.1.126")).toBe(false);
    expect(showWhatsNew("0.1.126", "0.1.127")).toBe(false);
    expect(showWhatsNew("0.1.127", "0.1.126")).toBe(true);
    expect(showWhatsNew("0.2.0", "0.1.999")).toBe(true);
  });

  it("drops the card from the model when dismissed", () => {
    expect(buildWelcome({ strings, notes: NOTES, platform: "darwin", random: () => 0 }).whatsNew?.version).toBe("1.2.10");
    expect(buildWelcome({ strings, notes: NOTES, dismissed: "1.2.10", platform: "darwin", random: () => 0 }).whatsNew).toBeUndefined();
  });
});

describe("tips", () => {
  it("offers dictation only on macOS", () => {
    expect(welcomeTips(strings, "darwin").map((tip) => tip.id)).toEqual(["bot", "selection", "dictate", "marketplace"]);
    expect(welcomeTips(strings, "win32").map((tip) => tip.id)).toEqual(["bot", "selection", "ask", "marketplace"]);
  });

  it("names only commands and shortcuts the extension defines", () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as {
      contributes: { commands: { command: string; title: string; category: string }[]; keybindings: { command: string; mac: string; key: string }[] };
    };
    const titles = pkg.contributes.commands.map((command) => command.title);
    expect(titles).toContain("Send Selection to Bot…");
    const ask = pkg.contributes.commands.find((command) => command.command === "atomic.askChibi")!;
    expect(`${ask.category}: ${ask.title}`).toBe("Atomic: Ask Chibi…");
    const dictate = pkg.contributes.keybindings.find((binding) => binding.command === "atomic.dictate")!;
    expect([dictate.mac, dictate.key]).toEqual(["cmd+d", "ctrl+d"]);
  });
});

describe("l10n bundles", () => {
  const keys: string[] = [];
  const recorder: Translate = (message, ...args) => {
    keys.push(message);
    return english(message, ...args);
  };
  const recorded = welcomeStrings(recorder);
  recorded.whatsNewTitle("1.0.0");

  for (const file of ["bundle.l10n.json", "bundle.l10n.es.json", "bundle.l10n.ja.json"]) {
    it(`${file} translates every welcome string and keeps the names`, () => {
      const bundle = JSON.parse(readFileSync(join(__dirname, "..", "l10n", file), "utf8")) as Record<string, string>;
      expect(Object.keys(bundle).sort()).toEqual([...new Set(keys)].sort());
      for (const [key, value] of Object.entries(bundle)) {
        for (const placeholder of key.match(/\{\d\}/g) ?? []) expect(value).toContain(placeholder);
        expect(value).not.toMatch(/—/);
      }
    });
  }
});

describe("renderWelcome", () => {
  const model = buildWelcome({ strings, notes: NOTES, platform: "darwin", random: () => 0 });

  it("escapes everything it prints", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
    const html = renderWelcome({ ...model, greeting: "<img src=x onerror=alert(1)>" });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("carries both marks by default and one for a fixed background", () => {
    expect(renderWelcome(model)).toContain("welcome-mark-dark");
    expect(renderWelcome(model)).toContain("welcome-mark-light");
    expect(renderWelcome(model, "light")).not.toContain("welcome-mark-dark");
  });

  it("omits the card when there is no news", () => {
    const html = renderWelcome({ ...model, whatsNew: undefined });
    expect(html).not.toContain("whats-new");
  });

  it("matches the light snapshot", () => {
    expect(renderWelcome(model, "light")).toMatchSnapshot();
  });

  it("matches the dark snapshot", () => {
    expect(renderWelcome(buildWelcome({ strings, notes: NOTES, platform: "linux", random: () => 0.99 }), "dark")).toMatchSnapshot();
  });
});
