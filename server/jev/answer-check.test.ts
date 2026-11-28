// The verifier's decisions: off by default; a low probability reruns once
// on the next rung, a high one keeps the reply; an error, a timeout or a
// refusal skips without touching the turn; the ledger books Jev as a side
// call, never as a turn.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { appendUsage, flushUsageLedger, readUsage, summarizeUsage } from "../usage-ledger.ts";
import { answerCheckSettings, decideAnswer, runAnswerCheck, type AnswerCheckDeps } from "./answer-check.ts";
import { JevError, type JevClient } from "./client.ts";

const policy = { keySet: true, hostedWorkspace: false, hipaaWorkspace: false, hipaaBot: false };
const rung = { instanceId: "fakeGrok", model: "grok-5", label: "Grok · grok-5" };

function clientAnswering(probability: number | Error, seen: unknown[] = []): JevClient {
  return {
    async ask(state, questions) {
      seen.push({ state, questions });
      if (probability instanceof Error) throw probability;
      return { model: "jev-1.13.0", answers: { addresses: { type: "noul", noul: probability } } as any,
        usage: { inputTokens: 300, outputTokens: 20 }, costUsd: (300 * 0.042) / 1e6, latencyMs: 120 };
    },
  };
}

const deps = (overrides: Partial<AnswerCheckDeps> = {}): AnswerCheckDeps => ({
  settings: { enabled: true, threshold: 0.35 },
  policy,
  client: () => clientAnswering(0.9),
  rerun: () => rung,
  ...overrides,
});
const input = { request: "Summarise the Q3 board deck", reply: "Here is the summary: revenue grew 12%.", alreadyRechecked: false };

describe("answerCheckSettings", () => {
  it("is off with a 0.35 threshold unless set, and ignores bad values", () => {
    expect(answerCheckSettings(undefined)).toEqual({ enabled: false, threshold: 0.35 });
    expect(answerCheckSettings({ enabled: "yes", threshold: 2 })).toEqual({ enabled: false, threshold: 0.35 });
    expect(answerCheckSettings({ enabled: true, threshold: 0.5 })).toEqual({ enabled: true, threshold: 0.5 });
  });
});

describe("runAnswerCheck", () => {
  it("does nothing, and asks nobody, while checks are off", async () => {
    const client = vi.fn(() => clientAnswering(0.1));
    const rerun = vi.fn(() => rung);
    const check = await runAnswerCheck(input, deps({ settings: answerCheckSettings(undefined), client, rerun }));
    expect(check).toMatchObject({ decision: "skipped", reason: "off", costUsd: 0 });
    expect(client).not.toHaveBeenCalled();
    expect(rerun).not.toHaveBeenCalled();
  });

  it("keeps a reply Jev scores at or above the threshold", async () => {
    const rerun = vi.fn(() => rung);
    const check = await runAnswerCheck(input, deps({ client: () => clientAnswering(0.35), rerun }));
    expect(check).toMatchObject({ decision: "keep", probability: 0.35, threshold: 0.35, latencyMs: 120, inputTokens: 300, model: "jev-1.13.0" });
    expect(check.costUsd).toBeCloseTo(0.0000126, 10);
    expect(rerun).not.toHaveBeenCalled();
  });

  it("reruns once on the next rung below the threshold", async () => {
    const rerun = vi.fn(() => rung);
    const check = await runAnswerCheck(input, deps({ client: () => clientAnswering(0.12), rerun }));
    expect(check).toMatchObject({ decision: "rerun", probability: 0.12, rerunTo: rung });
    expect(rerun).toHaveBeenCalledTimes(1);
    // The rerun's own answer is not checked again.
    const again = await runAnswerCheck({ ...input, alreadyRechecked: true }, deps({ client: () => clientAnswering(0.01), rerun }));
    expect(again).toMatchObject({ decision: "skipped", reason: "rechecked" });
    expect(rerun).toHaveBeenCalledTimes(1);
  });

  it("keeps the reply when a low score has no rung to go to", async () => {
    const check = await runAnswerCheck(input, deps({ client: () => clientAnswering(0.1), rerun: () => null }));
    expect(check).toMatchObject({ decision: "keep", reason: "no_rung", probability: 0.1 });
  });

  it("skips on a timeout or any error, without rerunning", async () => {
    const rerun = vi.fn(() => rung);
    const timeout = await runAnswerCheck(input, deps({ client: () => clientAnswering(new JevError("timeout", "slow")), rerun }));
    expect(timeout).toMatchObject({ decision: "skipped", reason: "timeout", costUsd: 0 });
    const http = await runAnswerCheck(input, deps({ client: () => clientAnswering(new JevError("http", "HTTP 529", 529)), rerun }));
    expect(http).toMatchObject({ decision: "skipped", reason: "error" });
    const thrown = await runAnswerCheck(input, deps({ client: () => { throw new Error("no client"); }, rerun }));
    expect(thrown).toMatchObject({ decision: "skipped", reason: "error" });
    expect(rerun).not.toHaveBeenCalled();
  });

  it("sends nothing for a HIPAA bot or workspace, a hosted workspace, or without a key", async () => {
    for (const [change, reason] of [[{ hipaaBot: true }, "hipaa"], [{ hipaaWorkspace: true }, "hipaa"], [{ hostedWorkspace: true }, "hosted"], [{ keySet: false }, "no_key"]] as const) {
      const client = vi.fn(() => clientAnswering(0.1));
      const check = await runAnswerCheck(input, deps({ policy: { ...policy, ...change }, client }));
      expect(check).toMatchObject({ decision: "skipped", reason });
      expect(client).not.toHaveBeenCalled();
    }
  });

  it("sends the request and reply scrubbed of secrets, emails and phone numbers", async () => {
    const seen: any[] = [];
    await runAnswerCheck({
      request: "Email the deck to jane@example.com, key OPENAI_API_KEY=sk-abcdefghijklmnopqrstu",
      reply: "Sent to jane@example.com; call me at +1 305 555 0142.",
      alreadyRechecked: false,
    }, deps({ client: () => clientAnswering(0.9, seen) }));
    const sent = JSON.stringify(seen[0].state);
    expect(sent).not.toContain("jane@example.com");
    expect(sent).not.toContain("sk-abcdefghijklmnopqrstu");
    expect(sent).not.toContain("555");
    expect(seen[0].questions.addresses).toMatchObject({ type: "noul", instructions: "This reply addresses the person's request" });
  });

  it("skips an empty reply", async () => {
    expect(await runAnswerCheck({ ...input, reply: "  " }, deps())).toMatchObject({ decision: "skipped", reason: "empty" });
  });

  it("decides on the threshold alone", () => {
    expect(decideAnswer(0.34, 0.35)).toBe("rerun");
    expect(decideAnswer(0.35, 0.35)).toBe("keep");
  });
});

describe("the usage ledger", () => {
  it("books a Jev check's tokens and cost without counting a turn", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "jev-ledger-"));
    const trigger = { kind: "owner" } as const;
    await appendUsage(dataDir, { botId: "b1", botName: "Writer", threadId: "t1", instanceId: "fakeGrok", driverKind: "grokAgent", model: "grok-5",
      input: 1000, output: 200, costUsd: 0.01, trigger });
    await appendUsage(dataDir, { botId: "b1", botName: "Writer", threadId: "t1", instanceId: "jev", driverKind: "jev", model: "jev-1.13.0",
      input: 300, output: 0, costUsd: (300 * 0.042) / 1e6, source: "jev", trigger });
    await flushUsageLedger(dataDir);
    const rows = readUsage(dataDir, { from: new Date(Date.now() - 60_000), to: new Date(Date.now() + 60_000) });
    expect(rows.find((row) => row.driverKind === "jev")).toMatchObject({ source: "jev", model: "jev-1.13.0", input: 300 });
    const byEngine = summarizeUsage(rows, "engine");
    expect(byEngine.total.turns).toBe(1);
    expect(byEngine.total.input).toBe(1300);
    expect(byEngine.groups.find((group) => group.key === "engine:jev")).toMatchObject({ turns: 0, input: 300 });
  });
});
