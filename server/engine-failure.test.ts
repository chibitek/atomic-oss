import { describe, expect, it } from "vitest";

import { classifyEngineFailure, engineFailureFromCode, isCredentialDead, isOpaqueRequestRejection, rollingWindowMs, engineFailureFromCodexInfo, logAuthFailure, mayBeReplyFailure, parseReset, parseResetAt, replyEngineFailure,
  resetHintFromData, statedReset } from "./engine-failure.ts";
import { isModelAccessRefused } from "./model-access-refusal.ts";
import { antigravityModelRejectionMessage } from "./drivers/antigravity.ts";

// 2026-09-25 15:00 UTC (11:00 in New York, 08:00 in Los Angeles).
const NOW = Date.parse("2026-09-25T15:00:00Z");
const kind = (text: string) => classifyEngineFailure(text, NOW)?.kind ?? null;

describe("isOpaqueRequestRejection", () => {
  it("matches only a provider's reasonless 400 on an ACP prompt", () => {
    expect(isOpaqueRequestRejection("Internal error: Bad Request (session/prompt, service: session, APIError)")).toBe(true);
    // A 400 that explains itself is the model's business, not the engine's.
    expect(isOpaqueRequestRejection("Internal error: Bad Request: prompt is too long (session/prompt, service: session, APIError)")).toBe(false);
    expect(isOpaqueRequestRejection("Internal error: OpenCode service failure (session/prompt, service: session, APIError)")).toBe(false);
    expect(isOpaqueRequestRejection("Internal error: Bad Request (session/new)")).toBe(false);
  });
});

describe("classifyEngineFailure", () => {
  it("reads each provider's usage limit, in its own words", () => {
    for (const text of [
      // Claude Code (the CLI's api-error frame text, old and new wording)
      "Claude AI usage limit reached|1790000000",
      "5-hour limit reached ∙ resets 3pm",
      "You've hit your limit · resets 9pm (America/Los_Angeles)",
      "You've hit your 5-hour limit · resets 3:50am (America/New_York) · out of usage credits",
      "Claude usage limit reached. Your limit will reset at 3pm (America/New_York).",
      // Anthropic API
      "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
      // Codex / ChatGPT plans, and the app-server's error code
      "You've hit your usage limit. Upgrade to Pro (https://openai.com/chatgpt/pricing) or try again in 2 days 4 hours 12 minutes.",
      "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Sep 26th, 2026 3:05 PM.",
      "usage_limit_reached",
      // OpenAI API
      "429 You exceeded your current quota, please check your plan and billing details. (insufficient_quota)",
      "Rate limit exceeded for plan",
      // xAI / Grok (as the ACP agent relays it: see fake-acp-cli usage-limit)
      "Internal error: 429 Too Many Requests: Your team 6f1c2d3e has either used all available credits or reached its monthly spending limit. (session/prompt)",
      // Gemini
      "[429 Too Many Requests] Resource has been exhausted (e.g. check quota).",
      "{\"error\":{\"code\":429,\"status\":\"RESOURCE_EXHAUSTED\"}}",
      "You have exhausted your daily quota on this model.",
      // Kimi (Moonshot)
      "exceeded_current_quota_error: Your account org-1 is suspended due to insufficient balance, please recharge your account",
      // OpenCode's structured code, as text
      "QUOTA_EXCEEDED",
      "402 Payment Required",
      // An ACP agent's provider, 2026-11-02 (Mochii Engineering's thread
      // 758c71e5): a word between "insufficient" and "funds".
      "Internal error: Upstream request failed: Insufficient account funds (session/prompt, service: session, APIError)",
      "Insufficient credit balance",
    ]) expect(kind(text), text).toBe("usage_limited");
  });

  it("reads a failed sign-in", () => {
    for (const text of [
      "Not logged in · Please run /login",
      "Login expired · Run /login to sign in again, or re-authenticate your Anthropic profile",
      "OAuth token has expired. Please run /login",
      "Invalid API key · Please run /login",
      "API Error: 401 {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\",\"message\":\"invalid x-api-key\"}}",
      "Incorrect API key provided: sk-abc. You can find your API key at https://platform.openai.com/account/api-keys.",
      "Authentication required: 401 Unauthorized: Incorrect API key provided (session/prompt)",
      "unexpected status 401 Unauthorized: Missing bearer",
      "403 Forbidden",
      "Your access token has expired. Please sign in again.",
      "Internal error: This API key has expired. Create a new API key in OpenCode Console and replace it in your client or secret store.",
    ]) expect(kind(text), text).toBe("auth_failed");
  });

  // 2026-11-10, found while chasing "Claude needs sign-in" (which was a real
  // expired login; see isolateAnthropicProfile): a bare 401/403 anywhere in
  // the text read as a failed sign-in, and a model the plan does not open (a
  // new model, an unknown id) is not fixed by signing in again.
  it("reads a model the signed-in plan does not open as that model's refusal, not a sign-in", () => {
    for (const text of [
      "API Error: 403 {\"type\":\"error\",\"error\":{\"type\":\"permission_error\",\"message\":\"Your plan does not include access to claude-fable-5-2.\"},\"request_id\":\"req_REDACTED\"}",
      "API Error: 403 {\"type\":\"error\",\"error\":{\"type\":\"permission_error\",\"message\":\"Your organization does not have access to this model.\"}}",
      "There's an issue with the selected model (claude-fable-5-2). It may not exist or you may not have access to it. Run /model to pick a different model.",
      "API Error: 404 {\"type\":\"error\",\"error\":{\"type\":\"not_found_error\",\"message\":\"model: claude-fable-5-2\"}}",
      "Claude Fable 5.2 is not available on your current plan.",
      "The model `gpt-6-sol` does not exist or you do not have access to it.",
      // Antigravity on a Google sign-in that cannot use the pinned model
      "Model 'gemini-3.8-flash-high' is not available for the current authentication method. (session/set_config_option)",
      // what the person is then told: still only the model resting, never the login
      antigravityModelRejectionMessage("gemini-3.8-flash-high", "Model 'gemini-3.8-flash-high' is not available for the current authentication method. (session/set_config_option)"),
    ]) {
      expect(kind(text), text).toBe("request_rejected");
      expect(isModelAccessRefused(text), text).toBe(true);
    }
  });

  it("never reads a stray 401 or 403 as a failed sign-in", () => {
    for (const text of [
      "Claude Fable 5.2 is now on your plan. 403 messages left in this 5-hour window.",
      "Background task 401 finished with exit code 1",
    ]) expect(kind(text), text).not.toBe("auth_failed");
    // The same codes as a status, or beside sign-in words, still are.
    for (const text of [
      "API Error: 401 {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\",\"message\":\"OAuth token has expired.\"}}",
      "HTTP 403: OAuth token does not meet scope requirement user:inference",
      "status 401",
      "Request failed (401): invalid bearer token",
    ]) {
      expect(kind(text), text).toBe("auth_failed");
      expect(isModelAccessRefused(text), text).toBe(false);
    }
  });

  // The text that rested Claude on 2026-11-10, from engine-rest.json, and the
  // CLI's own-login form seen the same day once the profile was out of the way.
  it("keeps a real expired login a sign-in failure", () => {
    for (const text of [
      "Login expired \u00b7 Run /login to sign in again, or re-authenticate your Anthropic profile",
      "Failed to authenticate: OAuth session expired and could not be refreshed",
      "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: wss://api.openai.com/v1/responses, cf-ray: REDACTED",
    ]) {
      expect(kind(text), text).toBe("auth_failed");
      expect(isModelAccessRefused(text), text).toBe(false);
    }
  });

  it("never reads the wrong account, a revoked token or a disabled organization as a model refusal", () => {
    for (const text of [
      // A product name is not a model: this is the wrong account signed in.
      "Your account does not have access to Claude. Please login again or contact your administrator.",
      "Your organization does not have access to Claude. Please login again or contact your administrator.",
      "API Error: 403 {\"type\":\"error\",\"error\":{\"type\":\"permission_error\",\"message\":\"OAuth token has been revoked. Please obtain a new token for your subscription.\"}}",
      "API Error: 403 {\"type\":\"error\",\"error\":{\"type\":\"permission_error\",\"message\":\"This organization has been disabled. Contact support about your plan.\"}}",
      // The token is the problem, whatever model the message names.
      "API Error: 403 {\"type\":\"error\",\"error\":{\"type\":\"permission_error\",\"message\":\"OAuth token does not meet scope requirement user:inference for claude-opus-5-5\"}}",
      // Not about a model at all.
      "The repository may not exist or you may not have access to it.",
    ]) {
      expect(isModelAccessRefused(text), text).toBe(false);
      expect(kind(text), text).not.toBe("request_rejected");
    }
  });

  it("still reads a 401 or 403 written as a status in every shape engines use", () => {
    for (const text of [
      // OpenCode's ACP shape (the [400] twin is in this Mac's log, 2026-11-10).
      "Upstream request failed: [401] (session/prompt, service: session, APIError)",
      "Internal error: Upstream request failed: [403] The caller does not have permission (session/prompt, service: session, APIError)",
      "Request failed with 401",
      "Request failed with status code 403",
      "received 403 from upstream",
      "{\"error\":{\"code\":401,\"message\":\"denied\"}}",
      "{\"status\":403}",
      "Request failed (403)",
      "HTTP/1.1 403",
      "HTTP/2 401",
    ]) expect(kind(text), text).toBe("auth_failed");
    // A count, a log line's bracket or a process exit is not a status.
    for (const text of [
      "stderr: [403] indexing workspace files\nfatal: connection reset",
      "See note [401] in the changelog; the build failed: out of memory",
      "Error 403 files could not be read",
      "tool returned 401.",
      "process exited with code 403",
      "The query returned 403 rows",
      "received 401 messages from the queue",
    ]) expect(kind(text), text).not.toBe("auth_failed");
  });

  // OpenCode Zen, 2026-10-19, wrapped by OpenCode's ACP as a JSON-RPC
  // internal error: missed by every pattern, so nothing failed over.
  it("reads an expired or revoked key as a dead credential", () => {
    for (const text of [
      "Internal error: This API key has expired. Create a new API key in OpenCode Console and replace it in your client or secret store. Signing in again will not renew this key. (session/prompt, service: session, APIError)",
      "Your API key was revoked.",
      "error: api_key_expired",
      "The key has been disabled by an administrator",
      "Internal error: User not found. (session/prompt, service: session, APIError)",
    ]) {
      expect(classifyEngineFailure(text, NOW), text).toEqual({ kind: "auth_failed", permanent: true });
      expect(isCredentialDead(text), text).toBe(true);
      expect(logAuthFailure(text), text).toBeDefined();
    }
    for (const text of ["unexpected status 401 Unauthorized: Missing bearer", "Your access token has expired. Please sign in again.", "the keyboard expired", "monkey revoked", "User not found."]) {
      expect(isCredentialDead(text), text).toBe(false);
    }
  });

  it("leaves hiccups, bad requests and ordinary text alone", () => {
    for (const text of [
      "API Error: 529 Overloaded. This is a server-side issue, usually temporary.",
      "read ECONNRESET",
      "model not found: grok-99",
      "400 invalid request body",
      "",
    ]) expect(kind(text), text).toBeNull();
  });
});

describe("parseResetAt", () => {
  const withZone = <T>(timeZone: string, run: () => T): T => {
    const previous = process.env.TZ;
    process.env.TZ = timeZone;
    try {
      return run();
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  };
  const at = (text: string, timeZone = "America/New_York") => withZone(timeZone, () => {
    const value = parseResetAt(text, NOW);
    return value === undefined ? undefined : new Date(value).toISOString();
  });

  // [sample, the instant it names, the phrase kept as resetText]. NOW is
  // Friday 2026-09-25 15:00 UTC; the machine's own zone is New York (EDT,
  // UTC-4) unless a row says otherwise. Each sample is a harness's own
  // wording (see "reset times" in engine-failure.ts for where each is from).
  const cases: Array<[sample: string, iso: string, resetText: string, localZone?: string]> = [
    // Claude Code
    ["Claude AI usage limit reached|1790370000", "2026-09-25T21:00:00.000Z", "usage limit reached|1790370000"],
    ["5-hour limit reached ∙ resets 3pm", "2026-09-25T19:00:00.000Z", "resets 3pm"],
    ["5-hour limit reached ∙ resets 3pm", "2026-09-26T15:00:00.000Z", "resets 3pm", "UTC"],
    ["You've hit your limit · resets 9pm (America/Los_Angeles)", "2026-09-26T04:00:00.000Z", "resets 9pm (America/Los_Angeles)"],
    ["You've hit your 5-hour limit · resets 3:50am (America/New_York) · out of usage credits", "2026-09-26T07:50:00.000Z", "resets 3:50am (America/New_York)"],
    ["Claude usage limit reached. Your limit will reset at 3pm (America/New_York).", "2026-09-25T19:00:00.000Z", "reset at 3pm (America/New_York)"],
    ["Weekly limit reached · resets Oct 1, 9am (Europe/Berlin)", "2026-10-01T07:00:00.000Z", "resets Oct 1, 9am (Europe/Berlin)"],
    ["You've hit your weekly limit · resets Thursday 9am (America/New_York)", "2026-10-01T13:00:00.000Z", "resets Thursday 9am (America/New_York)"],
    ["Opus limit reached · resets 3:30pm", "2026-09-25T19:30:00.000Z", "resets 3:30pm"],
    ["spend limit reached (daily; resets 2026-09-26 00:00 UTC)", "2026-09-26T00:00:00.000Z", "resets 2026-09-26 00:00 UTC"],
    // Codex (ChatGPT plans), and its backend's usage error body
    ["You've hit your usage limit. Upgrade to Pro (https://openai.com/chatgpt/pricing) or try again in 2 days 4 hours 12 minutes.",
      "2026-09-27T19:12:00.000Z", "try again in 2 days 4 hours 12 minutes"],
    ["You've hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at 3:05 PM.",
      "2026-09-25T19:05:00.000Z", "try again at 3:05 PM"],
    ["You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Sep 26th, 2026 3:05 PM.",
      "2026-09-26T19:05:00.000Z", "try again at Sep 26th, 2026 3:05 PM"],
    ["You've hit your usage limit, try again at 15:05 on 26 Sep 2026", "2026-09-26T19:05:00.000Z", "try again at 15:05 on 26 Sep 2026"],
    ['{"error":{"type":"usage_limit_reached","plan_type":"plus","resets_at":1790370000}}', "2026-09-25T21:00:00.000Z", '"resets_at":1790370000'],
    ['{"error":{"type":"usage_limit_reached","resets_in_seconds":7200}}', "2026-09-25T17:00:00.000Z", '"resets_in_seconds":7200'],
    ["You've hit your usage limit. (resets_at: 1790370000)", "2026-09-25T21:00:00.000Z", "resets_at: 1790370000"],
    // Gemini CLI and the Gemini API (RESOURCE_EXHAUSTED)
    ["Usage limit reached for gemini-2.5-pro. Access resets at 3:45 PM EDT.", "2026-09-25T19:45:00.000Z", "resets at 3:45 PM EDT"],
    ["Usage limit reached for gemini-2.5-pro. Access resets at 9:00 PM GMT+2.", "2026-09-25T19:00:00.000Z", "resets at 9:00 PM GMT+2"],
    ["[429 Too Many Requests] You exceeded your current quota, please check your plan and billing details. Please retry in 41.584278237s.",
      "2026-09-25T15:00:41.584Z", "retry in 41.584278237s"],
    ["RESOURCE_EXHAUSTED: Please retry in 500ms", "2026-09-25T15:00:00.500Z", "retry in 500ms"],
    ['{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"41s"}]}}',
      "2026-09-25T15:00:41.000Z", '"retryDelay":"41s'],
    // Kimi, OpenCode Go
    ["Weekly quota exceeded, resets in 2d 4h 30m", "2026-09-27T19:30:00.000Z", "resets in 2d 4h 30m"],
    ["5-hour usage limit reached. It will reset in 3 hours 20 minutes. To continue using this model now, enable usage from your available balance.",
      "2026-09-25T18:20:00.000Z", "reset in 3 hours 20 minutes"],
    // HTTP APIs
    ["429 quota exceeded. Retry-After: 120", "2026-09-25T15:02:00.000Z", "Retry-After: 120"],
    ["quota exceeded, retry after 3600 seconds", "2026-09-25T16:00:00.000Z", "retry after 3600 seconds"],
    ["Rate limit exceeded for plan. Resets at 2026-09-25T18:30:00Z", "2026-09-25T18:30:00.000Z", "Resets at 2026-09-25T18:30:00Z"],
    ["plan limit reached, resets at 2026-09-25T20:30:00+02:00", "2026-09-25T18:30:00.000Z", "resets at 2026-09-25T20:30:00+02:00"],
    ["usage limit, resets in 37m", "2026-09-25T15:37:00.000Z", "resets in 37m"],
    ["try again in 1 hour and 30 minutes", "2026-09-25T16:30:00.000Z", "try again in 1 hour and 30 minutes"],
    // Days, clocks and zones in every shape seen
    ["usage limit reached, try again at 17:45", "2026-09-25T21:45:00.000Z", "try again at 17:45"],
    ["usage limit reached, try again tomorrow at 9am", "2026-09-26T13:00:00.000Z", "try again tomorrow at 9am"],
    ["limit reached, resets 3pm tomorrow", "2026-09-26T19:00:00.000Z", "resets 3pm tomorrow"],
    ["limit reached, resets at 9:00 a.m. tomorrow", "2026-09-26T13:00:00.000Z", "resets at 9:00 a.m. tomorrow"],
    ["limit reached, resets Mon 9:00 (Europe/London)", "2026-09-28T08:00:00.000Z", "resets Mon 9:00 (Europe/London)"],
    ["limit reached, resets at noon UTC", "2026-09-26T12:00:00.000Z", "resets at noon UTC"],
    ["limit reached, resets 12am", "2026-09-26T04:00:00.000Z", "resets 12am"],
    ["limit reached, resets 12pm", "2026-09-25T16:00:00.000Z", "resets 12pm"],
    ["limit reached, resets 9am UTC-5", "2026-09-26T14:00:00.000Z", "resets 9am UTC-5"],
    ["limit reached, resets 23:00 +05:30", "2026-09-25T17:30:00.000Z", "resets 23:00 +05:30"],
    ["limit reached, resets 8am (Asia/Tokyo)", "2026-09-25T23:00:00.000Z", "resets 8am (Asia/Tokyo)"],
    ["limit reached, resets 21:00 (UTC)", "2026-09-25T21:00:00.000Z", "resets 21:00 (UTC)"],
    ["limit reached, resets Tuesday 9am", "2026-09-29T13:00:00.000Z", "resets Tuesday 9am"],
    ["limit reached, resets Friday 9am", "2026-10-02T13:00:00.000Z", "resets Friday 9am"],
    // A log line's timestamp is not a reset, and does not hide the one after it.
    ["2026-09-25 14:59:59 ERROR usage limit reached · resets 3pm", "2026-09-25T19:00:00.000Z", "resets 3pm"],
    ["2026-09-25 16:10:00 ERROR usage limit reached · resets 3pm", "2026-09-25T19:00:00.000Z", "resets 3pm"],
  ];

  it.each(cases)("reads %j", (sample, iso, resetText, localZone) => {
    expect(at(sample, localZone)).toBe(iso);
    const reset = withZone(localZone ?? "America/New_York", () => parseReset(sample, NOW));
    expect(reset?.text).toBe(resetText);
  });

  it("ignores a reset in the past, too far away, malformed, or absent", () => {
    for (const text of [
      "Claude AI usage limit reached|1700000000",
      "try again in 30 days",
      "limit reached, resets Nov 20, 9am",
      "You exceeded your current quota",
      "resets 13pm",
      "resets 25:00",
      "resets Oct 40, 9am",
      "resets in a moment",
      "Qwen OAuth quota exceeded: free allocated quota exceeded",
      "",
    ]) expect(at(text), text).toBeUndefined();
  });

  it("carries the reset and its words on a classified usage limit", () => {
    expect(classifyEngineFailure("Claude AI usage limit reached|1790370000", NOW))
      .toEqual({ kind: "usage_limited", resetAt: 1790370000 * 1000, resetText: "usage limit reached|1790370000" });
    expect(withZone("America/New_York", () => classifyEngineFailure("You've hit your limit · resets 9pm (America/Los_Angeles)", NOW)))
      .toEqual({ kind: "usage_limited", resetAt: Date.parse("2026-09-26T04:00:00Z"), resetText: "resets 9pm (America/Los_Angeles)" });
    expect(classifyEngineFailure("You exceeded your current quota", NOW)).toEqual({ kind: "usage_limited" });
    expect(statedReset("nothing here", NOW)).toEqual({});
  });

  it("finds a reset a provider sent only as data", () => {
    const retryInfo = { error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [
      { "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "RATE_LIMIT_EXCEEDED" },
      { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "41s" },
    ] } };
    expect(resetHintFromData(retryInfo)).toBe("retryDelay: 41s");
    expect(parseResetAt(`Resource has been exhausted (${resetHintFromData(retryInfo)})`, NOW)).toBe(NOW + 41_000);
    expect(resetHintFromData({ usageLimitExceeded: { resets_at: 1790370000 } })).toBe("resets_at: 1790370000");
    expect(resetHintFromData({ retryAfter: 30 })).toBe("retryAfter: 30");
    expect(resetHintFromData({ httpConnectionFailed: { httpStatusCode: 502 } })).toBeUndefined();
    expect(resetHintFromData("usageLimitExceeded")).toBeUndefined();
    expect(resetHintFromData(null)).toBeUndefined();
  });
});

describe("structured codes", () => {
  it("maps ACP provider codes", () => {
    expect(engineFailureFromCode("invalid_credentials")).toBe("auth_failed");
    expect(engineFailureFromCode("inactive_subscription")).toBe("auth_failed");
    expect(engineFailureFromCode("quota_or_region_restriction")).toBe("usage_limited");
    expect(engineFailureFromCode("upstream_outage")).toBe("provider_error");
    expect(engineFailureFromCode("model_catalog_outage")).toBe("provider_error");
    expect(engineFailureFromCode("missing_cli")).toBe("provider_error");
    expect(engineFailureFromCode(undefined)).toBeUndefined();
  });

  it("maps Codex app-server codexErrorInfo, as a string or a keyed object", () => {
    expect(engineFailureFromCodexInfo("usageLimitExceeded")).toBe("usage_limited");
    expect(engineFailureFromCodexInfo({ unauthorized: {} })).toBe("auth_failed");
    expect(engineFailureFromCodexInfo({ httpConnectionFailed: { httpStatusCode: 502 } })).toBe("provider_error");
    expect(engineFailureFromCodexInfo(null)).toBeUndefined();
  });
});

describe("stalls", () => {
  it("reads the ACP idle guard's message as stalled", () => {
    expect(classifyEngineFailure("hermesAgent went fully silent 180 s after the message and the turn was stopped. Raise OPENMAUS_ACP_PROMPT_IDLE_TIMEOUT_MS if this model legitimately takes longer to answer.", NOW))
      .toEqual({ kind: "stalled" });
    expect(classifyEngineFailure("The room went fully silent after lunch.", NOW)).toBeNull();
  });
  it("reads Hermes failing to reach its gateway as stalled, not a provider hiccup", () => {
    expect(classifyEngineFailure("Internal error: Gateway inaccessible: service_start_failed (session/new)", NOW)).toEqual({ kind: "stalled" });
    expect(classifyEngineFailure("Internal error: Gateway inaccessible: timeout (session/prompt)", NOW)).toEqual({ kind: "stalled" });
  });
});

describe("logAuthFailure", () => {
  it("finds a provider's refusal in an agent's log", () => {
    expect(logAuthFailure("Loaded env from ~/.hermes/.env\nWARNING provider kimi-coding: Error code: 401 - {'error': {'message': 'Invalid Authentication', 'type': 'invalid_authentication_error'}}\n"))
      .toContain("Error code: 401");
    expect(logAuthFailure("HTTP 401: Missing Authentication header")).toBeDefined();
    expect(logAuthFailure("openai.AuthenticationError: Incorrect API key provided: sk-abc***")).toBeDefined();
    expect(logAuthFailure("anthropic: authentication_error invalid x-api-key")).toBeDefined();
  });

  it("ignores ordinary log lines, and a 401 with nothing about auth", () => {
    expect(logAuthFailure("Loaded env from ~/.hermes/.env\nsession ready")).toBeUndefined();
    expect(logAuthFailure("GET https://example.com/page 401 12ms")).toBeUndefined();
    expect(logAuthFailure("fetched 401 rows")).toBeUndefined();
    expect(logAuthFailure("")).toBeUndefined();
  });
});

describe("payment wall", () => {
  it("reads Add a payment method to continue as a dead subscription, including as the whole reply", () => {
    expect(kind("Add a payment method to continue")).toBe("usage_limited");
    expect(kind("Please add a payment method in Cursor to keep going.")).toBe("usage_limited");
    expect(replyEngineFailure("Add a payment method to continue")).toEqual({ kind: "usage_limited" });
    expect(replyEngineFailure("Add a payment method to continue.")).toEqual({ kind: "usage_limited" });
    expect(mayBeReplyFailure("Add a payment")).toBe(true);
    expect(replyEngineFailure("The box stopped and said add a payment method to continue.")).toBeNull();
  });
});

describe("replyEngineFailure", () => {
  it("reads a provider outage delivered as the whole reply (Antigravity)", () => {
    const said = "Error: NonRetriableError: Provider Error We're having trouble connecting to the model provider. This might be temporary - please try again in a moment.";
    expect(replyEngineFailure(said)).toEqual({ kind: "provider_error" });
    expect(mayBeReplyFailure("Error: NonRetri")).toBe(true);
    expect(replyEngineFailure("The provider error you saw (NonRetriableError) means the API was down.")).toBeNull();
  });

  // The reply Hermes (Atomic Engine) streamed on 2026-09-30 when DeepInfra had no balance.
  const HERMES_402 = "Billing or credits exhausted: HTTP 402: You need positive balance to do inference. Please add balance manually or setup top-up\n\n" +
    "Deepinfra reported that billing, credits, or account entitlement is exhausted for XiaomiMiMo/MiMo-V2.6-Pro. Add credits or update billing with that " +
    "provider, then retry. You can switch providers temporarily with /model <model> --provider <provider>.";

  it("reads the Hermes billing reply as a usage limit", () => {
    expect(replyEngineFailure(HERMES_402)).toEqual({ kind: "usage_limited" });
    expect(replyEngineFailure(`  ${HERMES_402}  `)).toEqual({ kind: "usage_limited" });
    expect(replyEngineFailure("HTTP 402: Insufficient balance. Please top-up your account.")).toEqual({ kind: "usage_limited" });
    expect(replyEngineFailure("Error: HTTP 402: Payment Required. Add credits to continue.")).toEqual({ kind: "usage_limited" });
    expect(replyEngineFailure("HTTP 402: Insufficient account funds.")).toEqual({ kind: "usage_limited" });
  });

  // The reply a subscription gave Chibi on 2026-10-26 instead of an error.
  const QUOTA_REPLY = "Usage Limit Reached\n\nYou have reached your current quota for this period. Your limit will reset in 4 days, 1 hour.";

  it("reads a quota page delivered as the whole reply as a usage limit", () => {
    const now = Date.parse("2026-10-26T22:00:00Z");
    const failure = replyEngineFailure(QUOTA_REPLY, now);
    expect(failure?.kind).toBe("usage_limited");
    expect(failure && "resetAt" in failure ? failure.resetAt : undefined).toBe(now + (4 * 24 + 1) * 60 * 60 * 1000);
    expect(mayBeReplyFailure("Usage Lim")).toBe(true);
    expect(mayBeReplyFailure("Usage Limit Reached")).toBe(true);
  });

  it("does not read an answer that opens with the words usage limit reached", () => {
    expect(replyEngineFailure("Usage limit reached is the message Codex shows; here is how Atomic handles it.")).toBeNull();
  });

  it("does not read an answer that merely talks about billing", () => {
    expect(replyEngineFailure("HTTP 402 is the status code for Payment Required; few APIs use it.")).toBeNull();
    expect(replyEngineFailure("HTTP 402: Payment Required, reserved for future use.")).toBeNull();
    expect(replyEngineFailure("Here is what I found about billing or credits exhausted errors: ...")).toBeNull();
    expect(replyEngineFailure("The vendor's billing page says credits are exhausted after 30 days.")).toBeNull();
    expect(replyEngineFailure(`${HERMES_402}\n\n${"x".repeat(2_000)}`)).toBeNull();
    expect(replyEngineFailure("")).toBeNull();
  });

  it("tells a reply that could still become one from one that cannot", () => {
    for (const head of ["", "B", "Billing or", "Billing or credits exhausted: HTTP", "HTTP", "Error: HT", "  api error: http 402:", "HTTP 402: You"]) {
      expect(mayBeReplyFailure(head)).toBe(true);
    }
    for (const head of ["Hello", "Bil ", "Here is", "HTTP/2 is", "HTTP 402 means", "Errors happen"]) expect(mayBeReplyFailure(head)).toBe(false);
  });
});

// What Grok (grok-4.7, on the grok.com subscription) really said on
// 2026-10-02 02:33 UTC, mid-turn after several tool calls, as the ACP driver
// reports it: the JSON-RPC error's own words, and with the driver's
// "Internal error: ... (session/prompt)" wrapping.
const GROK_FREE_USAGE = "Rate limited: API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You've used all the included " +
  "free usage for model grok-4.7 for now. Usage resets over a rolling 24-hour window — tokens (actual/limit): 1002819/1000000. Upgrade to a ...";
const GROK_FREE_USAGE_WRAPPED = `Internal error: ${GROK_FREE_USAGE} (session/prompt)`;
// The earlier, unrelated 21:58 message: a true short rate limit.
const TOO_QUICKLY = "Some resource has been exhausted: You are sending requests too quickly. Please slow down.";

describe("quota exhaustion sent as a rate limit (Grok, 2026-10-02)", () => {
  const H = 60 * 60_000;
  it.each([
    ["Grok's exact words", GROK_FREE_USAGE, "usage_limited"],
    ["Grok's words as the ACP driver wraps them", GROK_FREE_USAGE_WRAPPED, "usage_limited"],
    ["the subscription code alone", "429 Too Many Requests: subscription:free-usage-exhausted", "usage_limited"],
    ["'used all the included'", "Rate limited: You've used all the included usage for this model.", "usage_limited"],
    ["'included free usage'", "Rate limited: no included free usage left", "usage_limited"],
    ["'usage limit' behind a 429", "Rate limited (429): usage limit reached for grok-4.7", "usage_limited"],
    ["'quota exceeded' behind a 429", "status 429: quota exceeded for this project", "usage_limited"],
    ["'quota exhausted' behind a 429", "429 Too Many Requests: daily quota exhausted", "usage_limited"],
    ["'Usage resets'", "Rate limited. Usage resets in 3 hours.", "usage_limited"],
    ["'upgrade to' with a 429", "API error (status 429 Too Many Requests): Upgrade to SuperGrok for more", "usage_limited"],
    ["Gemini's quota RESOURCE_EXHAUSTED", "[429 Too Many Requests] Resource has been exhausted (e.g. check quota).", "usage_limited"],
    ["sending requests too quickly (the 21:58 message)", TOO_QUICKLY, "rate_limited"],
    ["a plain 429", "xAI HTTP 429: Too Many Requests", "rate_limited"],
    ["'rate limit exceeded, slow down'", "rate limit exceeded, slow down", "rate_limited"],
    ["'Rate limited' with no quota words", "Rate limited: API error (status 429 Too Many Requests): retry shortly", "rate_limited"],
  ])("%s", (_name, text, expected) => {
    expect(kind(text)).toBe(expected);
  });

  it("reads the rolling window, with no stated time, as at most 24 hours", () => {
    for (const text of [GROK_FREE_USAGE, GROK_FREE_USAGE_WRAPPED]) {
      const failure = classifyEngineFailure(text, NOW);
      expect(failure).toMatchObject({ kind: "usage_limited", windowMs: 24 * H, resetText: "Usage resets over a rolling 24-hour window" });
      // The token counts are not a time.
      expect(failure?.resetAt).toBeUndefined();
    }
    expect(rollingWindowMs("a 5-hour rolling window")).toBe(5 * H);
    expect(rollingWindowMs("resets over a rolling 7 day window")).toBe(7 * 24 * H);
    expect(rollingWindowMs("no window here")).toBeUndefined();
  });

  it("still prefers a stated time to the window", () => {
    const failure = classifyEngineFailure("subscription:free-usage-exhausted. Usage resets at 2026-09-25T21:00:00Z over a rolling 24-hour window", NOW);
    expect(failure).toMatchObject({ kind: "usage_limited", resetAt: Date.parse("2026-09-25T21:00:00Z") });
    expect(failure?.windowMs).toBeUndefined();
  });

  it("keeps a short rate limit's retry time", () => {
    expect(classifyEngineFailure("429 Too Many Requests. Retry-After: 30", NOW)).toMatchObject({ kind: "rate_limited", resetAt: NOW + 30_000 });
  });
});

describe("payment method refusals", () => {
  it("classifies 'Add a payment method to continue' as usage_limited both in errors and as a reply failure", () => {
    for (const text of ["Add a payment method to continue", "Please add a payment method to continue."]) {
      expect(classifyEngineFailure(text, NOW)).toMatchObject({ kind: "usage_limited" });
      expect(replyEngineFailure(text, NOW)).toMatchObject({ kind: "usage_limited" });
      expect(mayBeReplyFailure(text.slice(0, 12))).toBe(true);
      expect(mayBeReplyFailure(text)).toBe(true);
    }
    expect(replyEngineFailure("To fix billing, ask the customer to add a payment method to continue.", NOW)).toBeNull();
  });
});


describe("spend cap and limit replies", () => {
  it("classifies Codex workspace spend cap as usage_limited", () => {
    const msg = "You hit your spend cap set in your workspace. Increase your spend cap to continue.";
    expect(classifyEngineFailure(msg)?.kind).toBe("usage_limited");
    expect(replyEngineFailure(msg)?.kind).toBe("usage_limited");
  });
});
