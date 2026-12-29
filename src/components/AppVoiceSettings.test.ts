// Settings > General > Voice: the voice picker is back in app Settings and
// opens on Chibi, the Primary Bot.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import en from "@/locales/en.json";
import { PRIMARY_BOT_BUILTIN } from "../../shared/primary-bot";
import { AppVoiceSettings } from "./AppVoiceSettings";

const bots = vi.hoisted(() => ({ list: [] as Array<{ id: string; name: string; builtin?: string }> }));

vi.mock("@/state/store", () => ({
  useStore: () => ({ state: { bots: bots.list, selectedId: "b1" }, dispatch: vi.fn() }),
}));
vi.mock("./VoiceSettings", () => ({
  VoiceSettings: ({ bot }: { bot: { id: string } }) => createElement("div", { "data-voice-for": bot.id }),
}));

describe("Settings > Voice", () => {
  it("opens on Chibi even when another bot is selected", () => {
    bots.list = [{ id: "b1", name: "Claude" }, { id: "chibi", name: "Chibi", builtin: PRIMARY_BOT_BUILTIN }];
    const markup = renderToStaticMarkup(createElement(AppVoiceSettings));
    expect(markup).toContain('data-voice-for="chibi"');
    expect(markup).toContain('<option value="chibi" selected="">Chibi</option>');
    expect(markup).toContain('<option value="b1">Claude</option>');
  });

  it("falls back to the selected bot without a Primary Bot, and explains an empty roster", () => {
    bots.list = [{ id: "b0", name: "Grok" }, { id: "b1", name: "Claude" }];
    expect(renderToStaticMarkup(createElement(AppVoiceSettings))).toContain('data-voice-for="b1"');
    bots.list = [];
    expect(renderToStaticMarkup(createElement(AppVoiceSettings))).toContain(en["settings.voice.noBots"]);
  });

  it("renders Gemini Live Cloud Voice opt-in toggle default OFF with privacy notice", () => {
    bots.list = [{ id: "chibi", name: "Chibi", builtin: PRIMARY_BOT_BUILTIN }];
    const markup = renderToStaticMarkup(createElement(AppVoiceSettings));
    expect(markup).toContain("data-gemini-live-section");
    expect(markup).toContain("data-gemini-live-toggle");
    expect(markup).not.toContain('data-gemini-live-toggle="" checked=""');
    expect(markup).toContain(en["settings.voice.geminiLive.badge"]);
    expect(markup.replaceAll("&#x27;", "'")).toContain(en["settings.voice.geminiLive.privacy"]);
    expect(markup).toContain("data-gemini-live-model");
    expect(markup).toContain("disabled");
  });
});
