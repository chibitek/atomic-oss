import { describe, expect, it } from "vitest";

import { rowNote, type WatchAlongSettingsView } from "./WatchAlongSettings";
import { watchLinkIn } from "./start-watch";
import { SETTINGS_GROUPS } from "@/lib/settings-map";

describe("watchLinkIn", () => {
  it("offers Watch-Along only when the text is one YouTube video link", () => {
    expect(watchLinkIn(" https://youtu.be/dQw4w9WgXcQ?t=90 ")).toEqual({ videoId: "dQw4w9WgXcQ", startS: 90 });
    expect(watchLinkIn("youtube.com/watch?v=dQw4w9WgXcQ")).toEqual({ videoId: "dQw4w9WgXcQ", startS: 0 });
    for (const text of ["", "watch this https://youtu.be/dQw4w9WgXcQ", "https://youtube.com/playlist?list=PL123", "https://example.com/dQw4w9WgXcQ", "hello"]) {
      expect(watchLinkIn(text), text).toBeNull();
    }
  });
});

const view = (patch: Partial<WatchAlongSettingsView> = {}): WatchAlongSettingsView => ({
  settings: {},
  effective: { publicTranscript: true, allowAppClient: true, onDeviceSpeech: true },
  managed: {},
  remote: {},
  hipaa: false,
  access: { allowed: true, via: "organization" },
  ...patch,
});

describe("Watch-Along settings rows", () => {
  it("says nothing for an Administrator with every switch free", () => {
    for (const id of ["publicTranscript", "allowAppClient", "onDeviceSpeech"] as const) expect(rowNote(view(), id, true)).toBeNull();
  });

  it("leaves the MDM badge to speak for a managed switch", () => {
    expect(rowNote(view({ managed: { onDeviceSpeech: false } }), "onDeviceSpeech", false)).toBeNull();
  });

  it("explains a remote off, HIPAA mode, a missing page switch and a person who is not an Administrator", () => {
    expect(rowNote(view({ remote: { publicTranscript: false } }), "publicTranscript", true)).toBe("watch.settings.remoteOff");
    expect(rowNote(view({ hipaa: true }), "publicTranscript", true)).toBe("watch.settings.hipaa");
    expect(rowNote(view({ hipaa: true }), "onDeviceSpeech", true)).toBeNull();
    expect(rowNote(view({ effective: { publicTranscript: false, allowAppClient: false, onDeviceSpeech: true } }), "allowAppClient", true)).toBe("watch.settings.needsPage");
    expect(rowNote(view(), "onDeviceSpeech", false)).toBe("watch.settings.adminOnly");
  });

  it("has its own Settings tab after Dictation and Voice", () => {
    const general = SETTINGS_GROUPS.find((group) => group.id === "general")!;
    const ids = general.tabs.map((tab) => tab.id);
    expect(ids.indexOf("clipboard")).toBe(ids.indexOf("dictation") + 1);
    expect(ids.indexOf("voice")).toBe(ids.indexOf("clipboard") + 1);
    expect(ids.indexOf("watchAlong")).toBe(ids.indexOf("voice") + 1);
  });
});
