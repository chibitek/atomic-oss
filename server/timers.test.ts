import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AtomicTimer } from "../shared/timers.ts";
import { answerTimerCommand, MAX_TIMERS, TimerBook } from "./timers.ts";

const START = new Date("2026-12-27T14:00").getTime();
let file: string;
let seen: AtomicTimer[][];
let book: TimerBook;
const open = () => { const made = new TimerBook({ file, changed: (timers) => seen.push(timers) }); made.start(); return made; };

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  file = join(mkdtempSync(join(tmpdir(), "timers-")), "timers.json");
  seen = [];
  book = open();
});
afterEach(() => { book.stop(); vi.useRealTimers(); });

const say = (text: string, remind: (title: string, at: number | null) => Promise<boolean> = async () => false) => answerTimerCommand(text, { book, remind });

describe("timers", () => {
  it("rings an 11 minute timer on time, then goes quiet by itself", async () => {
    expect(await say("Set a timer for 11 minutes.")).toBe("Timer set for 11 minutes. It rings at 2:11 PM.");
    vi.advanceTimersByTime(11 * 60_000 - 1);
    expect(book.list()[0].ringingSince).toBeNull();
    vi.advanceTimersByTime(1);
    expect(book.list()[0].ringingSince).toBe(START + 11 * 60_000);
    vi.advanceTimersByTime(2 * 60_000);
    expect(book.list()).toEqual([]);
  });

  it("rings soon after the computer wakes past the time", async () => {
    await say("set a timer for 11 minutes");
    vi.setSystemTime(START + 60 * 60_000);
    vi.advanceTimersByTime(5_000);
    expect(book.list()[0].ringingSince).not.toBeNull();
  });

  it("survives a restart, and rings what came due while closed", async () => {
    await say("set an alarm for 3 pm");
    await say("set a timer for 5 minutes");
    book.stop();
    vi.setSystemTime(START + 10 * 60_000);
    book = open();
    expect(book.list().map((t) => [t.kind, t.ringingSince !== null])).toEqual([["timer", true], ["alarm", false]]);
  });

  it("starts empty from a damaged file", () => {
    book.stop();
    writeFileSync(file, "{nope");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    book = open();
    expect(book.list()).toEqual([]);
  });

  it("answers questions and cancels the right one", async () => {
    expect(await say("how long is left?")).toBeNull();
    expect(await say("how much time is left on my timer")).toBe("No timers are running.");
    await say("set a pasta timer for 8 minutes");
    await say("set a timer for 10 minutes");
    vi.advanceTimersByTime(60_000);
    expect(await say("how long is left?")).toBe("- Pasta timer: 7 minutes left.\n- 10 minute timer: 9 minutes left.");
    expect(await say("cancel the timer")).toMatch(/^Which one\?/);
    expect(await say("cancel the pasta timer")).toBe("Pasta timer cancelled.");
    expect(await say("cancel the tea timer")).toMatch(/^There is no timer like that\./);
    expect(await say("cancel all timers")).toBe("10 minute timer cancelled.");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([]);
  });

  it("takes stop and snooze only while something rings", async () => {
    expect(await say("stop")).toBeNull();
    expect(await say("snooze")).toBeNull();
    await say("set a tea timer for 1 minute");
    expect(await say("stop")).toBeNull();
    vi.advanceTimersByTime(60_000);
    expect(await say("snooze for 5 minutes")).toBe("Snoozed for 5 minutes.");
    expect(book.list()).toMatchObject([{ label: "tea", ringingSince: null, endsAt: START + 6 * 60_000 }]);
    vi.advanceTimersByTime(5 * 60_000);
    expect(await say("stop")).toBe("Stopped.");
    expect(book.list()).toEqual([]);
  });

  it("refuses more than it can keep", async () => {
    for (let i = 0; i < MAX_TIMERS; i++) await say("set a timer for 5 minutes");
    expect(await say("set a timer for 5 minutes")).toMatch(/^You already have 50/);
  });

  it("adds a reminder when that is on, says why when it fails, and leaves it to the bot when off", async () => {
    const remind = vi.fn(async () => true);
    expect(await say("remind me to call Jason at 3", remind)).toBe("Added to your Apple Reminders for 3:00 PM: Call Jason.");
    expect(remind).toHaveBeenCalledWith("Call Jason", START + 60 * 60_000);
    expect(await say("remind me to buy milk", async () => { throw new Error("Reminders did not save it."); })).toBe("Reminders did not save it.");
    expect(await say("remind me to buy milk")).toBeNull();
  });
});
