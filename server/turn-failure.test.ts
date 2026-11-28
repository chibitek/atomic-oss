import { describe, expect, it } from "vitest";

import { failedRunDetail, plainStopReason } from "./turn-failure.ts";

describe("plainStopReason", () => {
  it("words every driver code a failed turn settles with", () => {
    expect(plainStopReason("spawn_error")).toBe("the engine could not be started on this computer");
    expect(plainStopReason("exit_before_result")).toBe("the engine closed before it finished");
    expect(plainStopReason("credential_refresh_conflict")).toMatch(/another Claude process was renewing it/);
    expect(plainStopReason("api_error")).toBe("the AI service returned an error");
  });

  it("never echoes a model's normal stop reason as if it were the failure", () => {
    for (const code of ["stop_sequence", "end_turn", "tool_use", "pause_turn"]) {
      expect(plainStopReason(code)).toBe("the run ended without a usable result");
    }
    expect(plainStopReason("max_tokens")).toBe("the reply reached its length limit");
    expect(plainStopReason("refusal")).toBe("the model declined the request");
  });

  it("keeps words as they are and spells out an unknown code", () => {
    expect(plainStopReason("boom")).toBe("boom");
    expect(plainStopReason("no activity for 5 minutes")).toBe("no activity for 5 minutes");
    expect(plainStopReason("some_new_code")).toBe("the engine stopped (some new code)");
    expect(plainStopReason(null)).toBe("the run ended without a result");
  });
});

describe("failedRunDetail", () => {
  it("prefers what the engine said over its stop code", () => {
    expect(failedRunDetail("spawn_error", "`claude` could not start because its program file was in use")).toBe(
      "`claude` could not start because its program file was in use",
    );
    expect(failedRunDetail("spawn_error", "  ")).toBe("the engine could not be started on this computer");
    expect(failedRunDetail("stop_sequence")).toBe("the run ended without a usable result");
  });
});
