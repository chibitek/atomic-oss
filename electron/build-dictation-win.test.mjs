import { expect, it } from "vitest";
import { verifyEngineProbe } from "./build-dictation-win.mjs";
it("accepts a running engine without a downloaded model and rejects crashes", () => {
  expect(() => verifyEngineProbe({ status: 2, stdout: JSON.stringify({ type: "error", code: "model-missing" }) })).not.toThrow();
  for (const probe of [{ status: 0, stdout: "" }, { status: 2, stdout: "invalid" }, { status: 2, stdout: JSON.stringify({ type: "error", code: "engine-failed" }) }]) {
    expect(() => verifyEngineProbe(probe)).toThrow();
  }
});
