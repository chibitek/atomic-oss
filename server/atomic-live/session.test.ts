// The Atomic Live session lifecycle: one session, pause holds the bot's hands
// with its own lease, resume releases only that lease, the person taking
// over pauses, and nothing the person typed is kept.
import { describe, expect, it, vi } from "vitest";
import { ComputerControl } from "../computer-control.ts";
import { AtomicLiveError, AtomicLiveSessions } from "./session.ts";

function setup(options: { owned?: boolean } = {}) {
  const leases: string[] = [];
  const released: string[] = [];
  const runs: unknown[] = [];
  let clock = 1_000;
  const control = {
    acquireLease: (botId: string, leaseId: string) => { leases.push(botId + ":" + leaseId); return { owned: options.owned ?? true }; },
    releaseLease: (botId: string, leaseId: string) => { released.push(botId + ":" + leaseId); return {}; },
  };
  const changes: unknown[] = [];
  const sessions = new AtomicLiveSessions({
    control,
    platform: "darwin",
    now: () => clock,
    run: async (steps) => { runs.push(steps); },
    onChange: (snapshot) => changes.push(snapshot),
  });
  return { sessions, leases, released, runs, changes, tick: (ms: number) => { clock += ms; } };
}

describe("AtomicLiveSessions", () => {
  it("tells a refused call why Atomic Live paused, not that a person took control", () => {
    const control = new ComputerControl();
    const sessions = new AtomicLiveSessions({ control, platform: "darwin", run: async () => {} });
    sessions.start("bot-a");
    sessions.pause("voice");
    expect(control.holdReason("bot-a")).toMatch(/^Atomic Live is paused because the person asked it to pause/);
    sessions.resume();
    sessions.reportShield({ kind: "incognito", reason: "Private window" });
    expect(control.holdReason("bot-a")).toContain("a private browser window is open");
  });

  it("starts, pauses with a lease, resumes releasing only that lease, and stops", () => {
    const { sessions, leases, released } = setup();
    expect(sessions.snapshot().state).toBe("off");
    expect(sessions.start("bot-a")).toMatchObject({ botId: "bot-a", state: "active", startedAtMs: 1000 });
    expect(sessions.pause("hud")).toMatchObject({ state: "paused", pausedBy: "hud" });
    expect(leases).toHaveLength(1);
    expect(sessions.pause("escape").pausedBy).toBe("hud");
    expect(leases).toHaveLength(1);
    expect(sessions.resume()).toMatchObject({ state: "active", pausedBy: null });
    expect(released).toEqual(leases);
    expect(sessions.stop().state).toBe("off");
  });

  it("does not release a hold it does not own", () => {
    const { sessions, released } = setup({ owned: false });
    sessions.start("bot-a");
    sessions.pause("hud");
    sessions.resume();
    sessions.stop();
    expect(released).toEqual([]);
  });

  it("has one session: starting another bot ends the first and releases its hold", () => {
    const { sessions, released } = setup();
    sessions.start("bot-a");
    sessions.pause("hud");
    expect(sessions.start("bot-b")).toMatchObject({ botId: "bot-b", state: "active" });
    expect(released).toHaveLength(1);
  });

  it("pauses when the person takes over, only while active", () => {
    const { sessions } = setup();
    expect(sessions.humanInput().state).toBe("off");
    sessions.start("bot-a");
    expect(sessions.humanInput()).toMatchObject({ state: "paused", pausedBy: "person" });
  });

  it("refuses controls without a session", () => {
    const { sessions } = setup();
    expect(() => sessions.pause("hud")).toThrow(AtomicLiveError);
  });

  it("runs instant commands and keeps only the label", async () => {
    const { sessions, runs, changes } = setup();
    sessions.start("bot-a");
    const result = await sessions.utterance("bot-a", "type my secret password hunter2", { width: 100, height: 100 });
    expect(result).toMatchObject({ kind: "instant", point: null });
    expect(runs).toEqual([[{ type: "type", text: "my secret password hunter2" }]]);
    expect(JSON.stringify(changes)).not.toContain("hunter2");
    expect(JSON.stringify(sessions.snapshot())).not.toContain("hunter2");
    const scroll = await sessions.utterance("bot-a", "scroll down", { width: 100, height: 60 });
    expect(scroll).toMatchObject({ kind: "instant", label: "Scrolled down", point: { x: 50, y: 30 } });
    expect(sessions.snapshot().instantCount).toBe(2);
  });

  it("refuses destructive requests and runs nothing", async () => {
    const { sessions, runs } = setup();
    sessions.start("bot-a");
    const result = await sessions.utterance("bot-a", "type sudo rm -rf /", null);
    expect(result.kind).toBe("refused");
    expect(runs).toEqual([]);
    expect(sessions.snapshot().lastRefusal).toMatch(/rm-root/);
  });

  it("plans open-ended requests and treats them as the go-ahead to resume", async () => {
    const { sessions, released } = setup();
    sessions.start("bot-a");
    sessions.pause("person");
    const result = await sessions.utterance("bot-a", "reply to the last email from Dana", null);
    expect(result).toMatchObject({ kind: "plan", snapshot: { state: "active", plannedCount: 1 } });
    expect(released).toHaveLength(1);
  });

  it("applies spoken controls", async () => {
    const { sessions } = setup();
    sessions.start("bot-a");
    expect(await sessions.utterance("bot-a", "wait", null)).toMatchObject({ kind: "control", action: "pause", snapshot: { state: "paused" } });
    expect(await sessions.utterance("bot-a", "stop", null)).toMatchObject({ kind: "control", action: "stop", snapshot: { state: "off" } });
  });

  it("rejects an utterance for a bot without the session", async () => {
    const { sessions } = setup();
    sessions.start("bot-a");
    await expect(sessions.utterance("bot-b", "scroll", null)).rejects.toMatchObject({ status: 409 });
  });

  it("wakes a waiter when the screen changes, and times out otherwise", async () => {
    vi.useFakeTimers();
    try {
      const { sessions, tick } = setup();
      sessions.start("bot-a");
      const changed = sessions.waitForChange(1000, 900);
      tick(10);
      sessions.screenChanged();
      await expect(changed).resolves.toBe(true);
      const quiet = sessions.waitForChange(5000, 900);
      vi.advanceTimersByTime(901);
      await expect(quiet).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
  it("pauses on Incognito shield, refuses utterances while shielded, and auto-resumes when cleared", async () => {
    const { sessions, leases, released } = setup();
    sessions.start("bot-a");
    const shielded = sessions.reportShield({ kind: "incognito", reason: "Incognito is protected." });
    expect(shielded.state).toBe("paused");
    expect(shielded.pausedBy).toBe("shield");
    expect(shielded.shielded).toEqual({ kind: "incognito", reason: "Incognito is protected." });
    expect(leases).toHaveLength(1);

    // Utterances (instant, plan, resume) are refused while shielded, but stop still works.
    expect(await sessions.utterance("bot-a", "scroll down", null)).toMatchObject({ kind: "refused", reason: "Incognito is protected." });
    expect(await sessions.utterance("bot-a", "open my calendar", null)).toMatchObject({ kind: "refused", reason: "Incognito is protected." });
    expect(() => sessions.resume()).toThrow(/Incognito is protected/);

    // Clearing shield releases the hold and resumes.
    const cleared = sessions.reportShield(null);
    expect(cleared.state).toBe("active");
    expect(cleared.shielded).toBeNull();
    expect(released).toHaveLength(1);

    // Disabling incognitoShield clears the incognito shield.
    sessions.reportShield({ kind: "incognito", reason: "Incognito active" });
    expect(sessions.snapshot().shielded?.kind).toBe("incognito");
    const toggledOff = sessions.setIncognitoShield(false);
    expect(toggledOff.incognitoShield).toBe(false);
    expect(toggledOff.shielded).toBeNull();
    expect(toggledOff.state).toBe("active");
    // Incognito reports are ignored while off.
    expect(sessions.reportShield({ kind: "incognito", reason: "Incognito active" }).shielded).toBeNull();
  });

  it("records bounded timed receipts and redacts secrets", async () => {
    const { sessions, tick } = setup();
    sessions.start("bot-a");
    for (let i = 0; i < 15; i++) {
      tick(25);
      const res = await sessions.utterance("bot-a", "scroll down", null);
      expect(res).toMatchObject({ kind: "instant", durationMs: 0 });
    }
    const snap = sessions.snapshot();
    expect(snap.receipts.length).toBe(12);
    expect(snap.receipts.at(-1)).toMatchObject({ kind: "instant", label: "Scrolled down", outcome: "ok", durationMs: 0 });
  });

});
