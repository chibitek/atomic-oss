// The quota-limit fallback matrix, without a server (Erick, 2026-12-16): every
// failure shape a provider can deliver, on every engine the canonical ladders
// name, must move a turn; and the walk to the next engine must visit every
// ready engine once, for every tier and every class, ending only when none is
// left. Engines, tiers and classes are read from DEFAULT_LADDERS, BOT_TIERS and
// MODEL_CLASSES, so adding one to them adds it to this file's coverage. The
// real-server counterpart is quota-fallback-matrix.e2e.test.ts.
import { describe, expect, it } from "vitest";

import type { RuntimeEvent } from "./contracts.ts";
import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import { FailoverGate, type FailoverTurn } from "./engine-failover.ts";
import { classLadder, failoverClassOrder, resolveFailover, type ClassedModel } from "./engine-tiers.ts";
import type { LadderSkipReason } from "./engine-tiers.ts";
import { BOT_TIERS, DEFAULT_LADDERS, MODEL_CLASSES, type LadderEntry, type ModelClass } from "../shared/engine-tiers.ts";

const NOW = Date.parse("2026-12-16T20:38:00Z");
const QUOTA_PAGE = "Usage Limit Reached\n\nYou have reached your current quota for this period. Your limit will reset in 5 days, 12 hours.";
const RESET_AT = NOW + (5 * 24 + 12) * 3_600_000;

/** Every engine any tier's default ladder names, plus the ones every ladder starts with. */
const LADDER_ENGINES = [...new Set(BOT_TIERS.flatMap((tier) => DEFAULT_LADDERS[tier].map((rung) => rung.engine)))];

let counter = 0;
const ev = (instance: string, fields: Record<string, unknown>): RuntimeEvent => ({
  eventId: "q-" + ++counter, provider: "claudeAgent", providerInstanceId: instance, threadId: "t1", createdAt: new Date().toISOString(), turnId: "turn-a", ...fields,
} as RuntimeEvent);

type Play = (instance: string, gate: FailoverGate) => { delivered: RuntimeEvent[]; completion: RuntimeEvent };
const delta = (instance: string, text: string) => ev(instance, { type: "content.delta", streamKind: "assistant_text", delta: text });
const item = (instance: string, text: string, extra: Record<string, unknown> = {}) => ev(instance, { type: "item.completed", itemType: "assistant_text", text, ...extra });
const streamed = (instance: string, gate: FailoverGate, text: string): RuntimeEvent[] => [
  ...[text.slice(0, 5), text.slice(5, 30), text.slice(30)].flatMap((piece) => gate.filter(delta(instance, piece))),
  ...gate.filter(item(instance, text)),
];
const run = (steps: (instance: string, gate: FailoverGate) => RuntimeEvent[], ok = true, stopReason: string | null = null): Play => (instance, gate) => {
  gate.filter(ev(instance, { type: "turn.started" }));
  const delivered = steps(instance, gate);
  const completion = ev(instance, { type: "turn.completed", ok, stopReason });
  return { delivered: [...delivered, ...gate.filter(completion)], completion };
};
const tool = (instance: string, gate: FailoverGate) => gate.filter(ev(instance, { type: "item.started", itemType: "tool", itemId: "x" }));
const said = (instance: string, gate: FailoverGate) => [...gate.filter(delta(instance, "Let me check that for you.")), ...gate.filter(item(instance, "Let me check that for you."))];

// Every shape a usage limit has reached a person in, each as the events a driver publishes.
const SHAPES: Array<{ name: string; play: Play; expectsReset?: boolean }> = [
  { name: "structured runtime.error with failure usage_limited", play: run((i, g) => g.filter(ev(i, { type: "runtime.error", message: "Quota exceeded", failure: "usage_limited" })), false, "usage_limited") },
  { name: "runtime.error text only (Claude Code's limit line)", play: run((i, g) => g.filter(ev(i, { type: "runtime.error", message: "Claude AI usage limit reached|1790370000" })), false, "api_error") },
  { name: "runtime.error with a 429 quota message", play: run((i, g) => g.filter(ev(i, { type: "runtime.error", message: "429 Too Many Requests: quota exceeded for this project" })), false, "error") },
  { name: "the CLI's own limit line as a synthetic reply", play: run((i, g) => g.filter(item(i, "Claude AI usage limit reached|1790370000", { synthetic: true })), true, null) },
  { name: "the quota page as a runtime.error", play: run((i, g) => g.filter(ev(i, { type: "runtime.error", message: QUOTA_PAGE })), false, "error"), expectsReset: true },
  { name: "the quota page as the whole reply", play: run((i, g) => streamed(i, g, QUOTA_PAGE)), expectsReset: true },
  { name: "the quota page with one newline", play: run((i, g) => streamed(i, g, QUOTA_PAGE.replace("\n\n", "\n"))), expectsReset: true },
  { name: "the quota page with a bold head", play: run((i, g) => streamed(i, g, "**Usage Limit Reached**" + QUOTA_PAGE.slice("Usage Limit Reached".length))), expectsReset: true },
  { name: "the quota page under a heading with an emoji", play: run((i, g) => streamed(i, g, "## ⚠️ Usage Limit Reached" + QUOTA_PAGE.slice("Usage Limit Reached".length))), expectsReset: true },
  { name: "the quota page after a tool ran", play: run((i, g) => [...tool(i, g), ...streamed(i, g, QUOTA_PAGE)]), expectsReset: true },
  { name: "the quota page after text the person saw", play: run((i, g) => [...said(i, g), ...streamed(i, g, QUOTA_PAGE)]), expectsReset: true },
  { name: "the quota page after text and a tool", play: run((i, g) => [...said(i, g), ...tool(i, g), ...streamed(i, g, QUOTA_PAGE)]), expectsReset: true },
  { name: "the quota page in one chunk, no deltas", play: run((i, g) => g.filter(item(i, QUOTA_PAGE))), expectsReset: true },
  { name: "the quota page in one chunk after a tool", play: run((i, g) => [...tool(i, g), ...g.filter(item(i, QUOTA_PAGE))]), expectsReset: true },
];

describe("a usage limit moves the turn, on every engine the ladders name, in every shape", () => {
  it("covers the engines of every default ladder", () => {
    expect(LADDER_ENGINES.length).toBeGreaterThan(10);
    expect(LADDER_ENGINES).toContain("atomic-engine");
  });

  for (const engine of LADDER_ENGINES) {
    describe("engine " + engine, () => {
      it.each(SHAPES.map((shape) => [shape.name, shape] as const))("%s", (_name, shape) => {
        const failures: Array<{ turn: FailoverTurn; completion: RuntimeEvent }> = [];
        const replacement = ev(engine, { type: "turn.engine_failover" });
        const gate = new FailoverGate((turn, completion) => {
          failures.push({ turn, completion });
          return [replacement];
        }, () => NOW);
        gate.track({ threadId: "t1", botId: "b1", generation: "g1", instanceId: engine });
        const { delivered } = shape.play(engine, gate);
        expect(failures).toHaveLength(1);
        expect(failures[0]!.turn.failure?.kind).toBe("usage_limited");
        expect(failures[0]!.completion).toMatchObject({ ok: false });
        if (shape.expectsReset) expect(failures[0]!.turn.failure).toMatchObject({ resetAt: RESET_AT });
        // Nothing of the provider's quota words reaches the person: the replacement is all that comes out of the turn's end.
        const visible = JSON.stringify(delivered.filter((event) => event.type !== "turn.started"));
        expect(visible).not.toMatch(/Usage Limit Reached|current quota|limit will reset/i);
        expect(delivered.at(-1)).toBe(replacement);
      });
    });
  }

  it("never reads an ordinary answer as the limit, after a tool or text, on any engine", () => {
    for (const engine of LADDER_ENGINES) {
      for (const text of ["Usage limit reached is the message Codex shows; here is how Atomic handles it.", "Here is the plan.", "Your quota page says usage limit reached, so check billing."]) {
        const failures: unknown[] = [];
        const gate = new FailoverGate((turn, completion) => { failures.push([turn, completion]); return []; }, () => NOW);
        gate.track({ threadId: "t1", botId: "b1", generation: "g1", instanceId: engine });
        gate.filter(ev(engine, { type: "turn.started" }));
        tool(engine, gate);
        const out = [...gate.filter(delta(engine, text)), ...gate.filter(item(engine, text)), ...gate.filter(ev(engine, { type: "turn.completed", ok: true, stopReason: null }))];
        expect(failures, engine + ": " + text).toEqual([]);
        expect(JSON.stringify(out)).toContain(text.slice(0, 20));
      }
    }
  });
});

// ── the walk to the next engine ──────────────────────────────────────────
const candidate = (instanceId: string, driverKind: string): EngineCandidate => ({
  instanceId, driverKind, displayName: instanceId, snapshot: { state: "available", authenticated: true },
  models: { default: instanceId + "-default", options: [{ id: instanceId + "-default", label: "default" }] }, capabilities: { agentsMcp: true },
});
const CANDIDATES = LADDER_ENGINES.map((engine) => candidate(engine, engine));

function walk(options: { start: string; tier: (typeof BOT_TIERS)[number]; modelClass: ModelClass; refuse?: (candidate: EngineCandidate) => LadderSkipReason | undefined; mayDrop?: boolean }) {
  const ladder: readonly LadderEntry[] = DEFAULT_LADDERS[options.tier];
  const tried = new Set([options.start]);
  const order: string[] = [options.start];
  const classed: ClassedModel[] = [];
  for (let step = 0; step < 100; step++) {
    const { choice } = resolveFailover({
      ladder, classLadder: (modelClass) => classLadder(classed, modelClass), failed: { instanceId: options.start, model: options.start + "-default" },
      context: { candidates: CANDIDATES, needsDelegation: false, refuse: options.refuse, resting: (c) => tried.has(c.instanceId) },
      tried, modelClass: options.modelClass, mayDrop: options.mayDrop ?? true,
      classOf: () => undefined,
    });
    if (!choice) return { order, ended: true };
    expect(tried.has(choice.selection.instanceId), "an engine is never chosen twice").toBe(false);
    tried.add(choice.selection.instanceId);
    order.push(choice.selection.instanceId);
  }
  return { order, ended: false };
}

describe("the walk after a usage limit", () => {
  it("lists every class once, the turn's own first", () => {
    for (const modelClass of MODEL_CLASSES) {
      const order = failoverClassOrder(modelClass);
      expect(order[0]).toBe(modelClass);
      expect([...order].sort()).toEqual([...MODEL_CLASSES].sort());
    }
  });

  for (const tier of BOT_TIERS) {
    for (const modelClass of MODEL_CLASSES) {
      it("tier " + tier + ", class " + modelClass + ": every engine is visited once, whichever engine ran out first, and the walk ends", () => {
        for (const start of LADDER_ENGINES) {
          const { order, ended } = walk({ start, tier, modelClass });
          expect(ended, start).toBe(true);
          expect(new Set(order).size, start).toBe(order.length);
          // Every ready engine takes a turn that leaves its class: none is left unused while the turn stops.
          expect([...order].sort(), start).toEqual([...LADDER_ENGINES].sort());
        }
      });
    }
  }

  it("keeps every walk inside the engines a refusal allows (the Private Bot's personal line)", () => {
    const personal = new Set(LADDER_ENGINES.filter((_engine, index) => index % 2 === 0));
    const refuse = (c: EngineCandidate): LadderSkipReason | undefined => (personal.has(c.instanceId) ? undefined : "owner");
    for (const tier of BOT_TIERS) {
      for (const modelClass of MODEL_CLASSES) {
        const start = [...personal][0]!;
        const { order, ended } = walk({ start, tier, modelClass, refuse });
        expect(ended).toBe(true);
        expect(order.every((id) => personal.has(id)), tier + " " + modelClass).toBe(true);
        expect([...order].sort()).toEqual([...personal].sort());
      }
    }
  });

  it("ends with no engine when every one is resting, for every tier and class", () => {
    for (const tier of BOT_TIERS) {
      for (const modelClass of MODEL_CLASSES) {
        const result = resolveFailover({
          ladder: DEFAULT_LADDERS[tier], failed: { instanceId: LADDER_ENGINES[0]!, model: "x" },
          context: { candidates: CANDIDATES, needsDelegation: false, resting: () => true },
          tried: new Set([LADDER_ENGINES[0]!]), modelClass, mayDrop: true, classOf: () => undefined,
        });
        expect(result.choice, tier + " " + modelClass).toBeUndefined();
      }
    }
  });
});
