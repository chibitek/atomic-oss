import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Bot, ConfigStatus } from "@/state/store";
import { AddonsSettings } from "./AddonsSettings";
import { AddonsSection } from "./bot-settings/AddonsSection";

const fixture = vi.hoisted(() => ({ config: null as Partial<ConfigStatus> | null }));
vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  useStore: () => ({ state: fixture, dispatch: () => {} }),
}));

const settings = (config: Partial<ConfigStatus> | null) => {
  fixture.config = config;
  return renderToStaticMarkup(createElement(AddonsSettings));
};
const botSettings = (bot: Partial<Bot>, config: Partial<ConfigStatus> | null = null) => {
  fixture.config = config;
  return renderToStaticMarkup(createElement(AddonsSection, { bot: { id: "b1", tier: "engineering", ...bot } as Bot }));
};

describe("Settings → Add-ons", () => {
  it("lists Ponytail with its source, version and licence, switched on by default", () => {
    const html = settings(null);
    expect(html).toContain("Ponytail");
    expect(html).toContain("Version 4.8.4 · MIT license");
    expect(html).toContain('href="https://github.com/DietrichGebert/ponytail"');
    expect(html).toContain('aria-label="Use Ponytail" type="button" role="switch" aria-checked="true"');
    expect(html).toContain("bots whose tier is Engineering");
    expect(html).not.toContain("is available");
  });

  it("shows the saved switch and a newer upstream release without installing it", () => {
    const html = settings({ addons: { ponytail: { enabled: false, update: { version: "4.10.0", url: "https://github.com/DietrichGebert/ponytail/releases/tag/v4.10.0" } } } });
    expect(html).toContain('aria-label="Use Ponytail" type="button" role="switch" aria-checked="false"');
    expect(html).toContain("Ponytail 4.10.0 is available. Atomic will include it in a future update after it is reviewed.");
    expect(html).toContain('href="https://github.com/DietrichGebert/ponytail/releases/tag/v4.10.0"');
  });
});

describe("Settings → Add-ons, bundled batch", () => {
  it("lists every add-on with its own switch and the owner's defaults", () => {
    const html = settings(null);
    for (const [name, on] of [["Ponytail", true], ["RTK", true], ["GitHub threat review", true], ["UI design skills", false], ["Reticle", false], ["SkillSpector", false], ["Impeccable", false]] as const) {
      expect(html, name).toContain(`aria-label="Use ${name}" type="button" role="switch" aria-checked="${on}"`);
    }
    expect(html).toContain("Scan skills before install (SkillSpector)");
    expect(html).toContain('href="https://github.com/rtk-ai/rtk"');
    expect(html).toContain("Version 1.2.0 · made by Chibitek");
    expect(html).toContain("When on, every bot can use it.");
    expect(html).not.toMatch(/—/);
  });

  it("says what RTK does to approvals, and when this build lacks it", () => {
    expect(settings(null)).toContain("Approvals always show the command as the bot wrote it");
    expect(settings({ addons: { rtk: { enabled: true, available: false } } })).toContain("does not include the RTK program");
  });

  it("walks Reticle through its on-demand install", () => {
    expect(settings(null)).toContain("Turning it on installs the official Reticle 3.3.0 package on this Mac");
    expect(settings({ addons: { reticle: { enabled: true, install: { state: "installing" } } } })).toContain("Installing Reticle 3.3.0 on this Mac...");
    expect(settings({ addons: { reticle: { enabled: true, install: { state: "installed", version: "3.3.0" } } } })).toContain("Reticle 3.3.0 is installed on this Mac. It works with web and Electron apps only.");
    const failed = settings({ addons: { reticle: { enabled: true, install: { state: "failed", error: "npm is not installed." } } } });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("Reticle could not be installed: npm is not installed.");
  });

  it("tells the person SkillSpector needs a one-time install that is not bundled yet", () => {
    expect(settings(null)).toContain("When it is ready, skills are scanned on this Mac");
    expect(settings({ addons: { skillspector: { enabled: true } } })).toContain("one-time install of about 200 MB that is not included in Atomic yet");
  });
});

describe("bot settings → Add-ons", () => {
  it("offers Default, On and Off for every add-on", () => {
    const html = botSettings({});
    for (const name of ["Ponytail", "RTK", "GitHub threat review", "UI design skills", "Reticle", "SkillSpector"]) expect(html).toContain(`role="radiogroup" aria-label="${name}"`);
  });

  it("says what Default means for this bot", () => {
    expect(botSettings({})).toContain("Default: on for this bot.");
    expect(botSettings({ tier: "writing" })).toContain("Default: off for this bot.");
    expect(botSettings({}, { addons: { ponytail: { enabled: false } } })).toContain("Default: off for this bot.");
  });

  it("marks the bot's own choice", () => {
    const html = botSettings({ addons: { ponytail: "on" } });
    expect(html).toContain('role="radio" aria-checked="true" class="rounded-full border px-2.5 py-1 text-[12px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 border-accent/60 bg-control text-ink">On<');
    expect(html).toContain("On for this bot, even when it is off in Settings &gt; Add-ons.");
    expect(botSettings({ addons: { ponytail: "off" } })).toContain("Off for this bot.");
  });
});
