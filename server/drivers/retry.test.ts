import { describe, expect, it } from "vitest";

import {
  BACKOFF_BASE_MS,
  CREDENTIAL_REFRESH_BACKOFF_MS,
  RETRY_MAX_ATTEMPTS,
  RETRY_MAX_RETRIES,
  classifyError,
  computeBackoff,
  computeCredentialRefreshBackoff,
  isModelRejection,
} from "./retry.ts";

describe("isModelRejection", () => {
  it("knows an engine refusing the model id from every other failure around a set_model", () => {
    // grok 1.0.62 on a retired slug, wrapped by drivers/acp/grok.ts
    expect(isModelRejection(new Error('Grok rejected model "grok-4.6" via session/set_model: Invalid params: unknown model id (session/set_model).'), "grok-4.6")).toBe(true);
    expect(isModelRejection(new Error("Invalid params: unknown model id"), "grok-4.6")).toBe(true);
    expect(isModelRejection(new Error("model not found: grok-99"), "grok-99")).toBe(true);
    expect(isModelRejection(new Error("Unsupported model"), "x")).toBe(true);
    // Antigravity on a Google sign-in that cannot use the pinned model
    // (Lou Gonzalez's Mac, Atomic 0.1.222, session/set_config_option)
    expect(isModelRejection(new Error("Model 'gemini-3.8-flash-high' is not available for the current authentication method. (session/set_config_option)"), "gemini-3.8-flash-high")).toBe(true);
    expect(isModelRejection(new Error("Model 'gemini-3.8-flash-high' is not available for the current authentication method."), "some-other-id")).toBe(true);
    expect(isModelRejection(new Error('model "x-1" is not supported'), "y")).toBe(true);
    // the id itself named next to "model" is enough, whatever the verb
    expect(isModelRejection(new Error("Droid rejected model \"glm-5.2\" via session/set_model: Bad request"), "glm-5.2")).toBe(true);
    // not a model problem: the turn must fail (or fail over) as before
    expect(isModelRejection(new Error("Rate limited: API error (status 429 Too Many Requests)"), "grok-4.6")).toBe(false);
    expect(isModelRejection(new Error("Invalid params"), "grok-4.6")).toBe(false);
    expect(isModelRejection(new Error("not logged in"), "grok-4.6")).toBe(false);
    expect(isModelRejection(new Error("Method not found"), "")).toBe(false);
    // "not available" about something other than a model is not a model refusal
    expect(isModelRejection(new Error("The tool is not available for the current authentication method"), "gemini-3.8-flash-high")).toBe(false);
    expect(isModelRejection(new Error("Port 3000 is not available"), "gemini-3.8-flash-high")).toBe(false);
    expect(isModelRejection(new Error("The remodel is not available"), "")).toBe(false);
  });
});

// Claude Code 2.x on Windows, 2026-10-14, verbatim.
const OAUTH_RACE = "Failed to refresh OAuth token: another Claude Code process is refreshing it or exited mid-refresh. This is usually transient; retry in a minute, and if it persists close other Claude Code processes or sign in again";

describe("OAuth renewal race", () => {
  it("is transient, never a sign-in failure", () => {
    expect(classifyError({ text: OAUTH_RACE })).toEqual({ transient: true, reason: "credential_refresh" });
    expect(classifyError({ exitCode: 1, stderr: OAUTH_RACE })).toEqual({ transient: true, reason: "credential_refresh" });
    // a stop the person asked for stays a stop
    expect(classifyError({ exitCode: -15, stderr: OAUTH_RACE })).toEqual({ transient: false, reason: "interrupted" });
    // other refresh failures are not this race
    expect(classifyError({ text: "Failed to refresh OAuth token: invalid_grant" }).reason).not.toBe("credential_refresh");
  });

  it("waits long enough for the winner to write the token, jittered apart", () => {
    expect(computeCredentialRefreshBackoff(0, () => 0)).toBe(CREDENTIAL_REFRESH_BACKOFF_MS[0] / 2);
    expect(computeCredentialRefreshBackoff(0, () => 1)).toBe(CREDENTIAL_REFRESH_BACKOFF_MS[0] * 1.5);
    expect(computeCredentialRefreshBackoff(5, () => 0.5)).toBe(CREDENTIAL_REFRESH_BACKOFF_MS[1]);
  });
});

describe("classifyError", () => {
  it("does not retry a provider safety block even inside a 503 or rate-limit error", () => {
    for (const text of ["HTTP 503: blocked by our safety systems", "429: safety monitoring paused this task"]) {
      expect(classifyError({ text })).toEqual({ transient: false, reason: "provider_safety" });
      expect(classifyError({ exitCode: 1, stderr: text })).toEqual({ transient: false, reason: "provider_safety" });
    }
    expect(classifyError({ text: "503: checking deployment safety" }).reason).toBe("server_error");
  });
  it("calls provider rate limits transient", () => {
    expect(classifyError(new Error("xAI HTTP 429: Too Many Requests"))).toEqual({
      transient: true,
      reason: "rate_limited",
    });
    expect(classifyError({ text: "rate limit exceeded, slow down" })).toEqual({
      transient: true,
      reason: "rate_limited",
    });
  });

  // Grok, 2026-10-02: quota exhaustion worded as a rate limit is final for
  // the engine; the true short rate limit from earlier that day is retried.
  it.each([
    ["Rate limited: API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You've used all the included free usage for model grok-4.7 for now. Usage resets over a rolling 24-hour window — tokens (actual/limit): 1002819/1000000. Upgrade to a ...",
      { transient: false, reason: "usage_limited" }],
    ["Internal error: Rate limited: API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You've used all the included free usage for model grok-4.7 for now. (session/prompt)",
      { transient: false, reason: "usage_limited" }],
    ["Some resource has been exhausted: You are sending requests too quickly.", { transient: true, reason: "rate_limited" }],
    ["429 Too Many Requests", { transient: true, reason: "rate_limited" }],
  ])("classifies %s", (text, expected) => {
    expect(classifyError({ text })).toEqual(expected);
    expect(classifyError(new Error(text))).toEqual(expected);
    expect(classifyError({ exitCode: 1, stderr: text })).toEqual(expected);
  });

  it("calls 5xx and overloaded transient", () => {
    expect(classifyError(new Error("xAI HTTP 503: Service Unavailable"))).toEqual({
      transient: true,
      reason: "server_error",
    });
    expect(classifyError(new Error("Internal Server Error"))).toEqual({ transient: true, reason: "server_error" });
    expect(classifyError(new Error("The API is temporarily overloaded"))).toEqual({
      transient: true,
      reason: "overloaded",
    });
    expect(classifyError(new Error("upstream error (529 overloaded)"))).toEqual({
      transient: true,
      reason: "overloaded",
    });
  });

  it("calls connection failures and timeouts transient", () => {
    expect(classifyError(new Error("fetch failed"))).toMatchObject({ transient: true });
    expect(classifyError(new Error("read ECONNRESET"))).toMatchObject({ transient: true, reason: "connection_reset" });
    expect(classifyError(new Error("request timed out after 120000ms"))).toMatchObject({
      transient: true,
      reason: "timeout",
    });
  });

  it("never retries auth, usage limits, unknown model, or invalid request", () => {
    expect(classifyError(new Error("unexpected status 401 Unauthorized: Missing bearer"))).toEqual({
      transient: false,
      reason: "auth_failed",
    });
    expect(classifyError(new Error("invalid api key"))).toEqual({ transient: false, reason: "auth_failed" });
    expect(classifyError(new Error("quota exceeded for this plan"))).toEqual({ transient: false, reason: "usage_limited" });
    expect(classifyError(new Error("model not found: grok-99"))).toEqual({
      transient: false,
      reason: "unknown_model",
    });
    expect(classifyError(new Error("400 invalid request body"))).toEqual({
      transient: false,
      reason: "invalid_request",
    });
  });

  it("reads a usage limit before the 429 around it, so it is never retried on the same engine", () => {
    // Gemini and OpenAI send their limits as 429s; a CLI exit prefers the
    // transient reading for plain throttling, but not for these.
    for (const text of [
      "[429 Too Many Requests] Resource has been exhausted (e.g. check quota).",
      "429: You exceeded your current quota, please check your plan and billing details.",
      "Rate limit exceeded for plan",
      "Claude AI usage limit reached|1790000000",
    ]) {
      expect(classifyError({ text })).toEqual({ transient: false, reason: "usage_limited" });
      expect(classifyError({ exitCode: 1, stderr: text })).toEqual({ transient: false, reason: "usage_limited" });
    }
    expect(classifyError({ exitCode: 1, stderr: "claude: API error (401): invalid x-api-key" })).toEqual({ transient: false, reason: "auth_failed" });
  });

  it("treats a bare nonzero CLI exit as terminal", () => {
    expect(classifyError({ exitCode: 3 })).toEqual({ transient: false, reason: "terminal_exit" });
  });

  it("never retries a signal kill or interrupt", () => {
    expect(classifyError({ exitCode: -1 })).toEqual({ transient: false, reason: "interrupted" });
    expect(classifyError(new Error("interrupted"))).toEqual({ transient: false, reason: "interrupted" });
    expect(classifyError(new Error("turn cancelled by user"))).toEqual({ transient: false, reason: "interrupted" });
  });

  it("prefers the transient reading when stderr carries both shapes", () => {
    // a crash whose stderr mentions throttling is worth one more try
    expect(classifyError({ exitCode: 1, stderr: "error: 429 too many requests" })).toEqual({
      transient: true,
      reason: "rate_limited",
    });
  });

  it("classifies unrecognizable input as terminal", () => {
    expect(classifyError(null)).toEqual({ transient: false, reason: "unknown" });
    expect(classifyError(new Error(""))).toEqual({ transient: false, reason: "unknown" });
  });
});

describe("retry budget", () => {
  it("retries a transient failure twice: three launches in all", () => {
    // Drivers relaunch while `attempt < RETRY_MAX_ATTEMPTS - 1` (0-based), so
    // the turn.retrying attempts are 1 and 2 (see claude.test.ts, "stops
    // retrying at the attempt cap").
    expect(RETRY_MAX_RETRIES).toBe(2);
    expect(RETRY_MAX_ATTEMPTS).toBe(3);
    const retries = [];
    for (let attempt = 0; attempt < RETRY_MAX_ATTEMPTS - 1; attempt++) retries.push(attempt + 1);
    expect(retries).toEqual([1, 2]);
  });
});

describe("computeBackoff", () => {
  it("follows the capped exponential schedule", () => {
    expect(BACKOFF_BASE_MS.length).toBeGreaterThanOrEqual(RETRY_MAX_RETRIES);
    for (const [attempt, base] of BACKOFF_BASE_MS.entries()) {
      const mid = computeBackoff(attempt, () => 0.5);
      expect(mid).toBe(base);
    }
  });

  it("jitter stays within ±25% of the schedule", () => {
    for (const attempt of [0, 1, 2, 5]) {
      const low = computeBackoff(attempt, () => 0);
      const high = computeBackoff(attempt, () => 1);
      const base = BACKOFF_BASE_MS[Math.min(attempt, BACKOFF_BASE_MS.length - 1)];
      expect(low).toBeGreaterThanOrEqual(base * 0.75);
      expect(high).toBeLessThanOrEqual(base * 1.25 + 1);
    }
  });
});
