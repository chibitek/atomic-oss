// The composer's Goal control in each of its states, and the exact command
// each choice sends. Vitest runs in node, so the markup is rendered to a
// string; the clicks themselves are driven in scripts/verify-composer-layout.ts.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseGoalCommand } from "../../shared/personal-goal";
import {
  goalCapsuleLabel, goalFormBlock, goalFormCommand, goalFormFromComposer, goalRunActions, type GoalForm, type GoalRun,
} from "@/lib/composer-goal";
import { ComposerFullAccessBadge } from "./ComposerFullAccessBadge";
import { ComposerGoalControl } from "./ComposerGoalControl";
import { ComposerSessionControls, composerFullAccess, goalCommandSend } from "./ComposerSessionControls";

const store = vi.hoisted(() => ({ config: { godMode: { enabled: false } } as { godMode: { enabled: boolean } }, dispatch: vi.fn() }));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: { config: store.config }, dispatch: store.dispatch }) }));

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const RUN: GoalRun = {
  runId: "run-1", goal: "Ship the release", status: "working", coordinatorBotId: "bot-1", coordinatorName: "Scout",
  turnCount: 2, maxTurns: 20, startedAt: NOW - 65_000,
};
const TIMED: GoalRun = {
  ...RUN, runId: "run-2", maxTurns: 1000,
  godMode: { endsAt: NOW + (2 * 3600 + 5 * 60) * 1000, attempts: 1, log: [{ at: NOW - 1000, stop: "tool-permission", action: "approved", detail: "Ran the tests" }] },
};
const CONTEXT = { timedAvailable: true, busy: false, botName: "Scout" };
const FORM: GoalForm = { objective: "Ship the release", hours: null, turns: "20", criterion: "" };

const control = (props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(ComposerGoalControl, {
  botName: "Scout", busy: false, timedAvailable: true, draftText: "", onDraftText: () => {}, onSend: () => {}, ...props,
} as never));
const text = (html: string) => html.replace(/<svg.*?<\/svg>/gs, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); store.config = { godMode: { enabled: false } }; store.dispatch.mockClear(); });
afterEach(() => { vi.useRealTimers(); });

describe("Goal control with no goal", () => {
  it("is a labelled control that names its state and opens a dialog", () => {
    const html = control();
    expect(html).toContain('data-goal-state="idle"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-label="Goal: none set. Set a goal for this conversation"');
    expect(text(html)).toBe("Goal");
    expect(html).not.toContain('role="dialog"');
  });

  it("opens the start form with every input labelled", () => {
    const html = control({ defaultOpen: true, draftText: "Fix the login bug" });
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-expanded="true"');
    for (const label of ["What is the goal?", "How long?", "How many turns?", "Done when (optional)"]) expect(html).toContain(label);
    for (const choice of ["No time limit", "1 h", "2 h", "4 h", "8 h"]) expect(html).toContain(`>${choice}</span>`);
    // Every field is tied to its label.
    for (const [, id] of html.matchAll(/<(?:textarea|input) (?:[^>]* )?id="([^"]+)"/g)) expect(html).toContain(`for="${id}"`);
    // The composer's text is the goal, and the default is a turn limit.
    expect(html).toMatch(/<textarea[^>]*>Fix the login bug<\/textarea>/);
    expect(html).toMatch(/<input[^>]*type="number"[^>]*value="20"/);
    expect(html).toMatch(/<input[^>]*type="radio"[^>]*checked=""[^>]*\/><span[^>]*>No time limit/);
  });

  it("switches timed runs off, with the reason, when GOD MODE is off", () => {
    const html = control({ defaultOpen: true, timedAvailable: false });
    expect(html.match(/<input[^>]*type="radio"[^>]*disabled=""/g)).toHaveLength(4);
    expect(html).toContain("Timed runs need GOD MODE turned on in Settings.");
    expect(control({ defaultOpen: true, timedAvailable: true })).not.toContain("Timed runs need GOD MODE");
  });

  it("cannot start an empty goal", () => {
    expect(control({ defaultOpen: true })).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
    expect(control({ defaultOpen: true, draftText: "Fix it" })).not.toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
  });
});

describe("what Start sends", () => {
  it("sends /goal with the turn limit when there is no time limit", () => {
    expect(goalFormCommand(FORM, CONTEXT)).toBe("/goal --turns 20 Ship the release");
    expect(goalFormCommand({ ...FORM, turns: "7", criterion: "every test passes" }, CONTEXT)).toBe('/goal --turns 7 --done "every test passes" Ship the release');
  });

  it("sends /godmode with the hours for a timed run, and never a turn limit", () => {
    for (const hours of [1, 2, 4, 8]) expect(goalFormCommand({ ...FORM, hours, turns: "7" }, CONTEXT)).toBe(`/godmode --hours ${hours} Ship the release`);
    expect(goalFormCommand({ ...FORM, hours: 4, criterion: 'the "done" label is set' }, CONTEXT)).toBe(`/godmode --hours 4 --done 'the "done" label is set' Ship the release`);
  });

  it("builds a command the server reads back as the same goal", () => {
    const command = goalFormCommand({ objective: 'Rename "foo" to bar\nthen run the tests', hours: null, turns: "12", criterion: "CI is green" }, CONTEXT)!;
    expect(parseGoalCommand(command)).toEqual({ action: "start", objective: 'Rename "foo" to bar\nthen run the tests', maxTurns: 12, criteria: ["CI is green"] });
  });

  it("goes out as the send a typed message makes, to this bot and thread", () => {
    const onError = () => {};
    const action = goalCommandSend({ id: "bot-1", threadId: "thread-9" }, "/goal --turns 20 Ship the release", onError);
    expect(action).toEqual({ type: "send", botId: "bot-1", threadId: "thread-9", text: "/goal --turns 20 Ship the release", sendId: expect.any(String), onError });
  });

  it("sends nothing while a choice is unavailable, and says why in one line", () => {
    const blocked: Array<[GoalForm, typeof CONTEXT, string | null]> = [
      [{ ...FORM, hours: 2 }, { ...CONTEXT, timedAvailable: false }, "Timed runs need GOD MODE turned on in Settings."],
      [FORM, { ...CONTEXT, busy: true }, "Scout is still working. Start the goal when this reply finishes."],
      [{ ...FORM, turns: "0" }, CONTEXT, "Enter a whole number of turns from 1 to 1000."],
      [{ ...FORM, turns: "1001" }, CONTEXT, "Enter a whole number of turns from 1 to 1000."],
      [{ ...FORM, turns: "2.5" }, CONTEXT, "Enter a whole number of turns from 1 to 1000."],
      [{ ...FORM, objective: "--fast please" }, CONTEXT, "The goal cannot start with two dashes."],
      [{ ...FORM, criterion: `it's "done"` }, CONTEXT, '"Done when" can use single or double quotes, not both.'],
      [{ ...FORM, objective: "   " }, CONTEXT, null],
    ];
    for (const [form, context, reason] of blocked) {
      expect(goalFormCommand(form, context), JSON.stringify(form)).toBeNull();
      expect(goalFormBlock(form, context), JSON.stringify(form)).toBe(reason);
    }
    expect(goalFormBlock(FORM, CONTEXT)).toBeNull();
  });

  it("fills the form from what the composer holds", () => {
    expect(goalFormFromComposer("Fix the login bug", true)).toEqual({ objective: "Fix the login bug", hours: null, turns: "20", criterion: "" });
    expect(goalFormFromComposer('/goal --turns 5 --done "tests pass" Fix it', true)).toEqual({ objective: "Fix it", hours: null, turns: "5", criterion: "tests pass" });
    expect(goalFormFromComposer("/godmode --hours 4 Fix it", true)).toMatchObject({ objective: "Fix it", hours: 4 });
    // A timed length is not carried over where a timed run cannot start.
    expect(goalFormFromComposer("/godmode --hours 4 Fix it", false)).toMatchObject({ objective: "Fix it", hours: null });
    expect(goalFormFromComposer("/goal status", true).objective).toBe("");
  });
});

describe("Goal control with an open goal", () => {
  it("is a capsule with the turn it is on", () => {
    const html = control({ run: RUN });
    expect(html).toContain('data-goal-state="working"');
    expect(text(html)).toBe("Turn 3 of 20");
    expect(html).toContain('aria-label="Goal: Working. Turn 3 of 20. Show the goal and its controls"');
  });

  it("is a capsule with the countdown for a timed run", () => {
    const html = control({ run: TIMED });
    expect(text(html)).toBe("2:05:00");
    expect(html).toContain('aria-label="Goal: Working. 2:05:00 left. Show the goal and its controls"');
  });

  it("says why a goal is waiting instead of its progress", () => {
    expect(goalCapsuleLabel({ ...RUN, status: "paused" }, NOW)).toBe("Paused");
    expect(goalCapsuleLabel({ ...RUN, status: "needs-input" }, NOW)).toBe("Needs your input");
    expect(goalCapsuleLabel({ ...RUN, status: "limit-reached" }, NOW)).toBe("Turn limit reached");
    expect(goalCapsuleLabel({ ...TIMED, status: "limit-reached" }, NOW)).toBe("Time is up");
    expect(control({ run: { ...RUN, status: "paused" } })).toContain('data-goal-state="waiting"');
  });

  it("opens the goal with Pause and Stop while it works", () => {
    const html = control({ run: RUN, defaultOpen: true });
    const shown = text(html);
    expect(html).toContain('aria-label="Goal: Working. Turn 3 of 20"');
    expect(shown).toContain("Ship the release");
    expect(shown).toContain("Started 1m 5s ago");
    expect(shown).toContain("Pause goal");
    expect(shown).toContain("Stop goal");
    expect(shown).not.toContain("Resume goal");
    // The start form is not offered while a goal is open.
    expect(html).not.toContain("composer-goal-start");
  });

  it("opens a timed run with Stop and what it approved, and no Pause", () => {
    const shown = text(control({ run: TIMED, defaultOpen: true }));
    expect(shown).toContain("2:05:00 left");
    expect(shown).toContain("Attempt 2");
    expect(shown).toContain("Stop goal");
    expect(shown).not.toContain("Pause goal");
    expect(shown).toContain("What it approved for you");
    expect(shown).toContain("Approved Ran the tests");
  });

  it("holds Resume while the bot is answering something else, and says why", () => {
    const paused = { ...RUN, status: "paused" as const };
    const waiting = control({ run: paused, defaultOpen: true, busy: true });
    expect(waiting).toMatch(/<button[^>]*disabled=""[^>]*>(?:<svg.*?<\/svg>)? ?Resume goal/s);
    expect(text(waiting)).toContain("Scout is still working. Resume the goal when this reply finishes.");
    const ready = control({ run: paused, defaultOpen: true });
    expect(ready).not.toMatch(/<button[^>]*disabled=""/);
    expect(text(ready)).not.toContain("is still working");
    // Pause and Stop are never held: the server takes them mid-turn.
    expect(control({ run: RUN, defaultOpen: true, busy: true })).not.toMatch(/<button[^>]*disabled=""/);
  });

  it("sends the command each button stands for", () => {
    expect(goalRunActions(RUN)).toEqual({ pause: "/goal pause", stop: "/goal stop", confirmStop: true });
    expect(goalRunActions({ ...RUN, status: "paused" })).toEqual({ resume: "/goal resume", stop: "/goal stop", confirmStop: true });
    expect(goalRunActions({ ...RUN, status: "needs-input" }).resume).toBe("/goal resume");
    expect(goalRunActions({ ...RUN, status: "blocked" }).resume).toBe("/goal resume");
    expect(goalRunActions({ ...RUN, status: "limit-reached" })).toEqual({ moreTurns: { count: 20, command: "/goal resume --turns 40" }, stop: "/goal stop", confirmStop: true });
    expect(goalRunActions({ ...RUN, status: "limit-reached", maxTurns: 990 }).moreTurns).toEqual({ count: 10, command: "/goal resume --turns 1000" });
    expect(goalRunActions({ ...RUN, status: "limit-reached", maxTurns: 1000 }).moreTurns).toBeUndefined();
    // A timed run stops at once and has no pause; a paused one can go on.
    expect(goalRunActions(TIMED)).toEqual({ stop: "/godmode stop", confirmStop: false });
    expect(goalRunActions({ ...TIMED, status: "paused" })).toEqual({ resume: "/goal resume", stop: "/godmode stop", confirmStop: false });
    expect(goalRunActions({ ...TIMED, status: "limit-reached" })).toEqual({ stop: "/godmode stop", confirmStop: false });
    // Every one of them is a command the server knows.
    for (const command of ["/goal pause", "/goal resume", "/goal stop", "/goal resume --turns 40", "/godmode stop"]) expect(parseGoalCommand(command)).not.toBeNull();
  });
});

describe("full access in the composer", () => {
  const bot = { id: "bot-1", threadId: "thread-1", name: "Scout" };
  const controls = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(ComposerSessionControls, {
    goals: true, engine: { displayName: "Claude", driverKind: "claudeAgent" }, draftText: "", onDraftText: () => {}, onSelectMode: () => {}, trustedModesAvailable: true, ...props,
  } as never));

  it("follows the server's effective level for the thread", () => {
    expect(composerFullAccess({ workMode: "full", approvalMode: "ask" })).toBe(true);
    expect(composerFullAccess({ workMode: "ask", approvalMode: "full" })).toBe(false);
    expect(composerFullAccess({ approvalMode: "full" })).toBe(true);
    expect(composerFullAccess({ approvalMode: "ask" })).toBe(false);
  });

  it("shows a filled amber bolt, and no text, when full access is on", () => {
    const html = controls({ bot: { ...bot, workMode: "full", workModeWorkspaceOverride: true } });
    expect(html).toContain('data-testid="composer-full-access-badge"');
    // The name says it in full; the row itself spells nothing out.
    expect(html).toContain('aria-label="Full access (GOD MODE) is on for this conversation. Show what that means"');
    expect(text(html)).toBe("Goal");
    // A solid disc, where every other control in the row is an outline icon
    // and the Goal capsule is only tinted.
    const disc = /data-testid="composer-full-access-badge"[^>]*><span class="([^"]*)"/.exec(html)![1]!.split(" ");
    expect(disc).toEqual(expect.arrayContaining(["rounded-full", "bg-warning", "text-composer"]));
    expect(html).not.toContain("bg-warning/");
    // The level picker beside it stays a plain icon.
    expect(html).not.toContain("bg-accent/15");
  });

  it("keeps the bolt beside a running goal, whose capsule is tinted, never filled", () => {
    for (const run of [RUN, TIMED, { ...RUN, status: "paused" as const }]) {
      const html = controls({ bot: { ...bot, workMode: "full" }, goalRun: run });
      expect(html).toContain('data-testid="composer-full-access-badge"');
      const capsule = /data-testid="composer-goal-control"[^>]*class="([^"]*)"/.exec(html)![1]!.split(" ");
      expect(capsule.some((name) => name === "bg-accent/15" || name === "bg-warning/10")).toBe(true);
      expect(capsule).not.toContain("bg-warning");
    }
    expect(controls({ bot: { ...bot, workMode: "ask" }, goalRun: RUN })).not.toContain("composer-full-access-badge");
  });

  it("shows nothing about GOD MODE when full access is off", () => {
    const html = controls({ bot: { ...bot, workMode: "ask" } });
    expect(html).not.toContain("composer-full-access-badge");
    expect(html).not.toContain("GOD MODE");
    expect(html).not.toContain("Full access");
    expect(html).toContain('data-testid="composer-goal-control"');
  });

  it("explains where full access was turned on", () => {
    const badge = (workspaceOverride: boolean) => text(renderToStaticMarkup(createElement(ComposerFullAccessBadge, { botName: "Scout", workspaceOverride, defaultOpen: true })));
    expect(badge(true)).toBe("Full access is on Scout acts in this conversation without asking you first. GOD MODE is on for the whole workspace. Turn it off in Settings.");
    expect(badge(false)).toBe("Full access is on Scout acts in this conversation without asking you first. This is the level chosen for this bot. Change it with the level picker next to this badge.");
  });

  it("keeps the Goal control where the level cannot be changed, and drops it for Watch-Along", () => {
    const remote = controls({ bot: { ...bot, workMode: "ask" }, engine: undefined });
    expect(remote).toContain("composer-goal-control");
    expect(remote).not.toContain('aria-haspopup="menu"');
    expect(controls({ bot: { ...bot, workMode: "ask" }, goals: false })).not.toContain("composer-goal-control");
  });
});
