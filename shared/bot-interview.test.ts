import { describe, expect, it } from "vitest";

import {
  botFromAnswers, defaultAnswers, draftKey, freeName, nameProblem, nameSuggestions, normalizeTime, parseDraft,
  personaFromAnswers, routinesFromAnswers, sanitizeAnswers, toolSelection, type BotInterviewTool,
} from "./bot-interview.ts";

const TOOLS: BotInterviewTool[] = [
  { id: "mcp:mochii", kind: "mcp", name: "mochii", status: "ready" },
  { id: "mcp:work-tasks", kind: "mcp", name: "mochii", status: "signIn" },
  { id: "mcp:nexus", kind: "mcp", name: "nexus", status: "unavailable", reason: "not for your company yet" },
  { id: "account:g1", kind: "account", name: "google", detail: "kevin@example.com", status: "ready" },
  { id: "mcp:notes", kind: "mcp", name: "notes", status: "signIn" },
];
const OPTIONS = { mode: "team" as const, ownerName: "Kevin", timeZone: "America/Chicago", tools: TOOLS };

describe("defaults", () => {
  it("make a working bot when every question is skipped", () => {
    const answers = defaultAnswers({ tools: TOOLS });
    expect(answers.name).toBe("Max");
    expect(answers.tone).toBe("friendly");
    // only tools that work right now are picked for the person
    expect(answers.tools).toEqual(["mcp:mochii", "account:g1"]);
    expect(routinesFromAnswers(answers).map((routine) => routine.name)).toEqual(["Morning brief", "Weekly review"]);
  });

  it("start from what Chibi already learned", () => {
    const answers = defaultAnswers({ tools: [] }, { purpose: "inbox", purposeDetail: "  keep Acme   happy ", focus: "Acme, Globex" });
    expect(answers.name).toBe("Inbox Helper");
    expect(answers.purposeDetail).toBe("keep Acme happy");
    expect(answers.focus).toBe("Acme, Globex");
  });
});

describe("names", () => {
  it("never allow Chibi, an empty name, a second line or a taken name", () => {
    expect(nameProblem("chibi ")).toBe("reserved");
    expect(nameProblem("   ")).toBe("empty");
    expect(nameProblem("Max\nEvil")).toBe("tooLong");
    expect(nameProblem("x".repeat(61))).toBe("tooLong");
    expect(nameProblem("max", ["Max"])).toBe("taken");
    expect(nameProblem("Morgan", ["Max"])).toBeUndefined();
  });

  it("offer a free name close to the wanted one, and only free suggestions", () => {
    expect(freeName("Max", ["Max", "Max 2"])).toBe("Max 3");
    expect(freeName("Chibi", [])).toBe("Chibi 2");
    expect(nameSuggestions("research", ["Scout"])).toEqual(["Researcher", "Sage"]);
  });
});

describe("times", () => {
  it("accept the ways people type a time", () => {
    expect(normalizeTime("8")).toBe("08:00");
    expect(normalizeTime("8:30")).toBe("08:30");
    expect(normalizeTime("0830")).toBe("08:30");
    expect(normalizeTime("5pm")).toBe("17:00");
    expect(normalizeTime("12 am")).toBe("00:00");
    expect(normalizeTime("12:15 PM")).toBe("12:15");
  });

  it("refuse what is not a time", () => {
    for (const bad of ["25:00", "8:75", "13pm", "noon", "", "8:3:0"]) expect(normalizeTime(bad)).toBeUndefined();
  });
});

describe("persona generation", () => {
  it("writes the instructions from the answers, in plain words", () => {
    const answers = { ...defaultAnswers({ tools: TOOLS }, { purpose: "clients" as const, focus: "Acme renewals" }), tone: "direct" as const, name: "Morgan" };
    const soul = personaFromAnswers(answers, OPTIONS);
    expect(soul).toContain("# Morgan");
    expect(soul).toContain("You are Morgan, Kevin's client and project assistant in Atomic.");
    expect(soul).toContain("Accounts, clients and projects to focus on: Acme renewals");
    expect(soul).toContain("Mochii: the person's tasks and projects.");
    expect(soul).toContain("Google account: Gmail, Google Calendar and Drive (kevin@example.com).");
    expect(soul).toContain("Morning brief at 08:00 on weekdays (America/Chicago).");
    expect(soul).toContain("Weekly review every Friday at 15:00 (America/Chicago).");
    expect(soul).toContain("Be brief and direct");
    expect(soul).toContain("Never paste technical error messages.");
    // an unavailable tool is never described, even if a draft still picked it
    expect(personaFromAnswers({ ...answers, tools: ["mcp:nexus"] }, OPTIONS)).not.toContain("Nexus");
  });

  it("says when no tool is connected, and names the Personal Bot's limits", () => {
    const soul = personaFromAnswers({ ...defaultAnswers(), tools: [] }, { ...OPTIONS, mode: "personal", ownerName: undefined });
    expect(soul).toContain("the person's work assistant");
    expect(soul).toContain("You are their Private Bot");
    expect(soul).toContain("No connected tools yet.");
  });

  it("quotes the person's own words once, on one line", () => {
    const soul = personaFromAnswers({ ...defaultAnswers(), purposeDetail: "chase\nlate invoices" }, OPTIONS);
    expect(soul).toContain("In Kevin's words: \"chase late invoices\"");
  });

  it("builds the bot: name, title, colour (never Chibi's teal) and description", () => {
    const bot = botFromAnswers({ ...defaultAnswers(), purpose: "calendar", name: "  Tempo " }, OPTIONS);
    expect(bot).toMatchObject({ name: "Tempo", title: "Calendar assistant", color: "purple" });
    expect(bot.soul.startsWith("# Tempo\n")).toBe(true);
    for (const purpose of ["assistant", "inbox", "calendar", "clients", "writing", "research", "other"] as const) {
      expect(botFromAnswers({ ...defaultAnswers(), purpose }, OPTIONS).color).not.toBe("teal");
    }
  });
});

describe("routines", () => {
  it("become daily schedules with self-contained prompts", () => {
    const answers = defaultAnswers();
    answers.routines.wrapUp = { on: true, time: "17:30" };
    answers.routines.weekly = { on: true, time: "09:00", day: 1 };
    answers.focus = "Acme";
    const routines = routinesFromAnswers(answers);
    expect(routines.map((routine) => [routine.name, routine.schedule])).toEqual([
      ["Morning brief", { type: "daily", time: "08:00", weekdays: [1, 2, 3, 4, 5] }],
      ["End-of-day wrap-up", { type: "daily", time: "17:30", weekdays: [1, 2, 3, 4, 5] }],
      ["Weekly review", { type: "daily", time: "09:00", weekdays: [1] }],
    ]);
    expect(routines.every((routine) => routine.prompt.includes("Focus on: Acme."))).toBe(true);
  });

  it("drop a routine whose time is broken instead of failing the whole bot", () => {
    const answers = defaultAnswers();
    answers.routines.morning.time = "8am";
    expect(routinesFromAnswers(answers).map((routine) => routine.key)).toEqual(["weekly"]);
  });
});

describe("tools", () => {
  it("split the picks into MCP servers and accounts, never an unavailable one", () => {
    expect(toolSelection({ ...defaultAnswers(), tools: ["mcp:mochii", "mcp:nexus", "account:g1", "mcp:notes", "mcp:work-tasks"] }, TOOLS))
      .toEqual({ mcpServers: ["mochii", "work-tasks", "notes"], accounts: ["g1"] });
  });
});

describe("resuming", () => {
  it("restores a saved draft and repairs broken answers", () => {
    const saved = JSON.stringify({
      version: 1, mode: "team", step: "routines", savedAt: 1_000,
      answers: { purpose: "inbox", name: "Ivy", tone: "loud", routines: { morning: { on: false, time: "99:99" }, weekly: { day: 9 } }, tools: ["mcp:mochii", 7] },
      card: { botId: "b1", threadId: "t1", messageId: "m1" },
    });
    const draft = parseDraft(saved, "team", 2_000)!;
    expect(draft.step).toBe("routines");
    expect(draft.answers).toMatchObject({ purpose: "inbox", name: "Ivy", tone: "friendly", tools: ["mcp:mochii"] });
    expect(draft.answers.routines.morning).toEqual({ on: false, time: "08:00" });
    expect(draft.answers.routines.weekly.day).toBe(5);
    expect(draft.card).toEqual({ botId: "b1", threadId: "t1", messageId: "m1" });
  });

  it("ignores another mode's draft, a stale one and garbage", () => {
    const saved = JSON.stringify({ version: 1, mode: "personal", step: "name", savedAt: 1_000, answers: {} });
    expect(parseDraft(saved, "team", 2_000)).toBeUndefined();
    expect(parseDraft(saved, "personal", 1_000 + 15 * 24 * 60 * 60_000)).toBeUndefined();
    expect(parseDraft("{nope", "team")).toBeUndefined();
    expect(parseDraft(null, "team")).toBeUndefined();
    expect(draftKey("personal")).toBe("atomic.botInterview.v1.personal");
  });

  it("forgets tools that are no longer offered", () => {
    expect(sanitizeAnswers({ tools: ["mcp:gone", "mcp:mochii", "mcp:nexus"] }, { tools: TOOLS }).tools).toEqual(["mcp:mochii"]);
  });
});
