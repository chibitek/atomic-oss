// The Jev client against fixtures shaped like TypeSafe's documented
// responses (docs.typesafe.ai/api): builders, the strict parse, the one
// 2 second attempt, cost, and errors that never carry the key. The real API
// is never called.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  JEV_BASE_URL, JEV_GATEWAY_BASE_URL, JEV_GATEWAY_MODEL, JEV_MODEL, JevError, choiceQuestion, createJevClient, jevCostUsd, jevEndpoint,
  noulQuestion, parseJevResponse, scoreQuestion, testBaseUrl, type FetchLike,
} from "./client.ts";

const fixture = (name: string): unknown => JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", `${name}.json`), "utf8"));
const KEY = "ts-test-key-not-real-0123456789";

const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

describe("request builders", () => {
  it("builds each question type and refuses malformed ones", () => {
    expect(noulQuestion("Is it urgent?")).toEqual({ type: "noul", instructions: "Is it urgent?" });
    expect(noulQuestion("Is it urgent?", { true: "yes", false: "no" }).criteria).toEqual({ true: "yes", false: "no" });
    expect(choiceQuestion("Team?", { billing: "money", technical: null }).criteria).toEqual({ billing: "money", technical: null });
    expect(scoreQuestion("How angry?", ["Calm", "Angry"]).criteria).toEqual(["Calm", "Angry"]);
    expect(() => noulQuestion("  ")).toThrow(JevError);
    expect(() => choiceQuestion("Team?", { only: null })).toThrow(/2 to 255/);
    expect(() => scoreQuestion("How?", ["one"])).toThrow(/2 to 10/);
    expect(() => scoreQuestion("How?", Array.from({ length: 11 }, (_, i) => String(i)))).toThrow(/2 to 10/);
  });
});

describe("parseJevResponse", () => {
  it("reads Noul, Choice and Score answers from realistic responses", () => {
    const noul = parseJevResponse(fixture("noul"), { addresses: noulQuestion("This reply addresses the person's request") });
    expect(noul).toEqual({ model: "jev-1.13.0", answers: { addresses: { type: "noul", noul: 0.87 } }, usage: { inputTokens: 296, outputTokens: 20 } });

    const choice = parseJevResponse(fixture("choice"), { department: choiceQuestion("Which team?", { billing: "Payments", technical: "Bugs", sales: "Pricing" }) });
    expect(choice.answers.department).toEqual({ type: "choice", choice: "billing", probabilities: { billing: 0.88, technical: 0.12, sales: 0 }, confidence: 0.81 });

    const score = parseJevResponse(fixture("score"), { frustration: scoreQuestion("How frustrated?", ["Calm", "Frustrated", "Very angry"]) });
    expect(score.answers.frustration).toMatchObject({ type: "score", score: 1.05, confidence: 0.62, probabilities: { 0: 0.1, 1: 0.75, 2: 0.15 } });
    expect(score.usage.inputTokens).toBe(301);
  });

  it("rejects anything it does not recognise", () => {
    const questions = { addresses: noulQuestion("ok?") };
    const base = fixture("noul") as Record<string, any>;
    const bad = [
      null, [], "text",
      { ...base, model: undefined },
      { ...base, answers: {} },
      { ...base, answers: { addresses: { type: "choice", noul: 0.5 } } },
      { ...base, answers: { addresses: { type: "noul", noul: 1.5 } } },
      { ...base, answers: { addresses: { type: "noul", noul: "0.5" } } },
      { ...base, answers: { addresses: { type: "noul", noul: Number.NaN } } },
      { ...base, usage: undefined },
      { ...base, usage: { input_tokens: -1, output_tokens: 0 } },
      { ...base, usage: { input_tokens: 1.5, output_tokens: 0 } },
    ];
    for (const body of bad) expect(() => parseJevResponse(body, questions)).toThrow(JevError);
    const choiceQuestions = { department: choiceQuestion("Team?", { billing: null, technical: null }) };
    expect(() => parseJevResponse({ ...base, answers: { department: { type: "choice", choice: "legal", probabilities: {}, confidence: 0.5 } } }, choiceQuestions))
      .toThrow(/not one of the options/);
    expect(() => parseJevResponse({ ...base, answers: { department: { type: "choice", choice: "billing", probabilities: { legal: 1 }, confidence: 0.5 } } }, choiceQuestions))
      .toThrow(/unexpected option/);
    const scoreQuestions = { level: scoreQuestion("How?", ["a", "b"]) };
    expect(() => parseJevResponse({ ...base, answers: { level: { type: "score", score: 3, probabilities: {}, confidence: 0.5 } } }, scoreQuestions))
      .toThrow(/out of range/);
  });
});

describe("createJevClient", () => {
  it("posts one request to api.typesafe.ai with the bearer key and prices the input tokens", async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return reply(fixture("noul"));
    };
    let clock = 1_000;
    const client = createJevClient({ route: { via: "typesafe", key: KEY }, fetch, now: () => (clock += 40), env: {} });
    const result = await client.ask({ request: "hi", reply: "hello" }, { addresses: noulQuestion("ok?") });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${JEV_BASE_URL}/v1/systemone`);
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(calls[0]!.body).toEqual({ state: { request: "hi", reply: "hello" }, model: JEV_MODEL, questions: { addresses: { type: "noul", instructions: "ok?" } } });
    expect(result.answers.addresses.noul).toBe(0.87);
    expect(result.costUsd).toBeCloseTo((296 * 0.042) / 1_000_000, 12);
    expect(result.latencyMs).toBe(40);
  });

  it("uses the Vercel AI Gateway's model id on that route", async () => {
    let seen: any;
    const client = createJevClient({ route: { via: "vercel-gateway", key: KEY }, env: {},
      fetch: async (url, init) => ((seen = { url, body: JSON.parse(init.body) }), reply(fixture("noul"))) });
    await client.ask("state", { addresses: noulQuestion("ok?") });
    expect(seen.url).toBe(`${JEV_GATEWAY_BASE_URL}/v1/systemone`);
    expect(seen.body.model).toBe(JEV_GATEWAY_MODEL);
  });

  it("times out after the budget with one attempt and no retry", async () => {
    let attempts = 0;
    const fetch: FetchLike = (_url, init) => {
      attempts += 1;
      return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    };
    const client = createJevClient({ route: { via: "typesafe", key: KEY }, fetch, timeoutMs: 20, env: {} });
    const error = await client.ask("s", { addresses: noulQuestion("ok?") }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(JevError);
    expect((error as JevError).kind).toBe("timeout");
    expect(attempts).toBe(1);
  });

  it("reports HTTP and network failures without the key or the body", async () => {
    for (const status of [401, 422, 429, 529]) {
      const client = createJevClient({ route: { via: "typesafe", key: KEY }, env: {},
        fetch: async () => reply({ error: `bad key ${KEY}` }, status) });
      const error = (await client.ask("s", { addresses: noulQuestion("ok?") }).catch((cause: unknown) => cause)) as JevError;
      expect(error.kind).toBe("http");
      expect(error.status).toBe(status);
      expect(error.message).not.toContain(KEY);
    }
    const offline = createJevClient({ route: { via: "typesafe", key: KEY }, env: {}, fetch: async () => { throw new Error(`connect ${KEY}`); } });
    const error = (await offline.ask("s", { addresses: noulQuestion("ok?") }).catch((cause: unknown) => cause)) as JevError;
    expect(error.kind).toBe("network");
    expect(error.message).not.toContain(KEY);
  });

  it("refuses a request over the 64k token budget before sending it", async () => {
    let sent = false;
    const client = createJevClient({ route: { via: "typesafe", key: KEY }, env: {}, fetch: async () => ((sent = true), reply(fixture("noul"))) });
    await expect(client.ask("x".repeat(300_000), { addresses: noulQuestion("ok?") })).rejects.toThrow(/64k/);
    expect(sent).toBe(false);
  });

  it("points at a fake only for a loopback test URL", () => {
    expect(testBaseUrl({ OMB_TEST_JEV_BASE_URL: "http://127.0.0.1:4567" })).toBe("http://127.0.0.1:4567");
    expect(testBaseUrl({ OMB_TEST_JEV_BASE_URL: "https://thejevai.com" })).toBeUndefined();
    expect(testBaseUrl({ OMB_TEST_JEV_BASE_URL: "http://example.com" })).toBeUndefined();
    expect(jevEndpoint("typesafe", { OMB_TEST_JEV_BASE_URL: "http://evil.example" })).toBe(`${JEV_BASE_URL}/v1/systemone`);
    expect(jevCostUsd(1_000_000)).toBeCloseTo(0.042, 12);
  });
});
