// The instant command grammar: common requests run with no model at all.
import { describe, expect, it } from "vitest";
import { normalizeUtterance, parseChord, parseInstantCommand, stripLeadIns, stripTrailers } from "./instant-commands.ts";

const mac = { platform: "darwin" };
const win = { platform: "win32" };

describe("normalizeUtterance", () => {
  it("drops wake words, politeness and punctuation", () => {
    expect(normalizeUtterance("Hey Atomic, please scroll down.")).toBe("scroll down");
    expect(normalizeUtterance("  Could you   reload please? ")).toBe("reload");
  });
});

describe("parseChord", () => {
  it("parses chords and aliases", () => {
    expect(parseChord("cmd+shift+t")).toEqual({ type: "key", key: "t", modifiers: ["cmd", "shift"] });
    expect(parseChord("control shift tab")).toEqual({ type: "key", key: "tab", modifiers: ["ctrl", "shift"] });
    expect(parseChord("enter")).toEqual({ type: "key", key: "return", modifiers: [] });
    expect(parseChord("the escape key")).toEqual({ type: "key", key: "escape", modifiers: [] });
  });

  it("rejects what is not a key", () => {
    expect(parseChord("shift")).toBeNull();
    expect(parseChord("make me a sandwich")).toBeNull();
  });
});

describe("parseInstantCommand", () => {
  it("scrolls", () => {
    expect(parseInstantCommand("scroll down", mac)?.steps).toEqual([{ type: "scroll", direction: "down", amount: 5 }]);
    expect(parseInstantCommand("scroll up a little", mac)?.steps).toEqual([{ type: "scroll", direction: "up", amount: 2 }]);
    expect(parseInstantCommand("scroll down 99", mac)?.steps).toEqual([{ type: "scroll", direction: "down", amount: 20 }]);
    expect(parseInstantCommand("Scroll.", mac)?.label).toBe("Scrolled down");
  });

  it("uses the platform's shortcut modifier", () => {
    expect(parseInstantCommand("new tab", mac)?.steps).toEqual([{ type: "key", key: "t", modifiers: ["cmd"] }]);
    expect(parseInstantCommand("new tab", win)?.steps).toEqual([{ type: "key", key: "t", modifiers: ["ctrl"] }]);
    expect(parseInstantCommand("copy", win)?.steps).toEqual([{ type: "key", key: "c", modifiers: ["ctrl"] }]);
  });

  it("repeats the last command", () => {
    const first = parseInstantCommand("scroll down", mac)!;
    expect(parseInstantCommand("again", { ...mac, last: first })?.steps).toEqual(first.steps);
    expect(parseInstantCommand("again", mac)).toBeNull();
  });

  it("presses named chords", () => {
    expect(parseInstantCommand("press cmd+shift+t", mac)?.steps).toEqual([{ type: "key", key: "t", modifiers: ["cmd", "shift"] }]);
  });

  it("searches the page only when asked to", () => {
    expect(parseInstantCommand("find on page Quarterly Report", mac)?.steps).toEqual([
      { type: "key", key: "f", modifiers: ["cmd"] },
      { type: "type", text: "Quarterly Report" },
    ]);
    expect(parseInstantCommand("find the cheapest flight to Miami", mac)).toBeNull();
  });

  it("types text verbatim", () => {
    expect(parseInstantCommand("type Hello World", mac)?.steps).toEqual([{ type: "type", text: "Hello World" }]);
  });

  it("opens apps natively (launch + bring to front, no Spotlight typing) on a Mac only", () => {
    expect(parseInstantCommand("open Safari", mac)?.steps).toEqual([{ type: "open-app", app: "Safari" }]);
    expect(parseInstantCommand("open Safari", win)).toBeNull();
  });

  it("leaves open-ended requests for the planner", () => {
    expect(parseInstantCommand("book me a flight to Miami on Friday", mac)).toBeNull();
    expect(parseInstantCommand("summarize this page", mac)).toBeNull();
  });
});

describe("spoken phrasing", () => {
  const spotlight = (app: string) => [{ type: "open-app", app }];

  it("drops spoken lead-ins and fillers", () => {
    expect(normalizeUtterance("All right, open up calendar.")).toBe("open up calendar");
    expect(normalizeUtterance("Alright scroll down")).toBe("scroll down");
    expect(normalizeUtterance("Okay, um, so go ahead and reload the page.")).toBe("reload the page");
    expect(normalizeUtterance("Hey, just go back, please.")).toBe("go back");
    expect(normalizeUtterance("Uh, can you close this tab for me?")).toBe("close this tab");
    expect(normalizeUtterance("I want you to scroll down now")).toBe("scroll down");
    expect(normalizeUtterance("Let\u2019s open Safari")).toBe("open safari");
    expect(normalizeUtterance("Um.")).toBe("");
  });

  it("keeps case and words that are part of the request", () => {
    expect(stripLeadIns("All right, open up Calendar.")).toBe("open up Calendar.");
    expect(stripLeadIns("Sort by date")).toBe("Sort by date");
    expect(stripLeadIns("Hey Atomic Live, open up Calendar.")).toBe("open up Calendar.");
    expect(stripLeadIns("Source control")).toBe("Source control");
    expect(stripTrailers("Calendar for me, please.")).toBe("Calendar");
  });

  it("opens apps from natural phrasing on a Mac", () => {
    expect(parseInstantCommand("All right, open up calendar.", mac)?.steps).toEqual(spotlight("calendar"));
    expect(parseInstantCommand("Open up Codex", mac)?.steps).toEqual(spotlight("Codex"));
    expect(parseInstantCommand("Launch Safari.", mac)?.steps).toEqual(spotlight("Safari"));
    expect(parseInstantCommand("Okay switch to Notes", mac)?.steps).toEqual(spotlight("Notes"));
    expect(parseInstantCommand("go to Messages", mac)?.steps).toEqual(spotlight("Messages"));
    expect(parseInstantCommand("open the Calendar app", mac)?.steps).toEqual(spotlight("Calendar"));
    expect(parseInstantCommand("Open up Visual Studio Code, please", mac)?.label).toBe("Opened Visual Studio Code");
  });

  it("sends app-like requests that are not app names to the bot", () => {
    expect(parseInstantCommand("go to google.com", mac)).toBeNull();
    expect(parseInstantCommand("go to my inbox", mac)).toBeNull();
    expect(parseInstantCommand("open it", mac)).toBeNull();
    expect(parseInstantCommand("open the settings page", mac)).toBeNull();
    expect(parseInstantCommand("start over", mac)).toBeNull();
    expect(parseInstantCommand("open up the file I was working on yesterday afternoon", mac)).toBeNull();
    expect(parseInstantCommand("open up calendar", win)).toBeNull();
  });

  it("keeps tab and page phrases ahead of opening an app", () => {
    expect(parseInstantCommand("Open up a new tab", mac)?.id).toBe("new-tab");
    expect(parseInstantCommand("switch to the next tab", mac)?.id).toBe("next-tab");
    expect(parseInstantCommand("go to tab 3", mac)?.id).toBe("tab-number");
    expect(parseInstantCommand("go to the top", mac)?.id).toBe("jump");
    expect(parseInstantCommand("Okay go back.", mac)?.id).toBe("back");
  });

  it("understands spoken scrolling and navigation", () => {
    expect(parseInstantCommand("Scroll down a bit.", mac)?.steps).toEqual([{ type: "scroll", direction: "down", amount: 2 }]);
    expect(parseInstantCommand("scroll down a little more", mac)?.steps).toEqual([{ type: "scroll", direction: "down", amount: 2 }]);
    expect(parseInstantCommand("scroll the page up some", mac)?.steps).toEqual([{ type: "scroll", direction: "up", amount: 2 }]);
    expect(parseInstantCommand("scroll down a lot", mac)?.steps).toEqual([{ type: "scroll", direction: "down", amount: 10 }]);
    expect(parseInstantCommand("scroll all the way down", mac)?.steps).toEqual([{ type: "key", key: "down", modifiers: ["cmd"] }]);
    expect(parseInstantCommand("scroll up all the way", win)?.steps).toEqual([{ type: "key", key: "home", modifiers: ["ctrl"] }]);
    expect(parseInstantCommand("go back a page", mac)?.id).toBe("back");
    expect(parseInstantCommand("go to the previous page", mac)?.id).toBe("back");
    expect(parseInstantCommand("Close this tab.", mac)?.steps).toEqual([{ type: "key", key: "w", modifiers: ["cmd"] }]);
    expect(parseInstantCommand("close the current tab", win)?.steps).toEqual([{ type: "key", key: "w", modifiers: ["ctrl"] }]);
    expect(parseInstantCommand("reload it", mac)?.id).toBe("reload");
    expect(parseInstantCommand("open a new window", mac)?.id).toBe("new-window");
  });

  it("types only the words after type, with spoken lead-ins dropped", () => {
    expect(parseInstantCommand("Okay, type Hello there, now", mac)?.steps).toEqual([{ type: "type", text: "Hello there, now" }]);
  });
});
