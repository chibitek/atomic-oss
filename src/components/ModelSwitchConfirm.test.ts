import { describe, expect, it } from "vitest";

import { modelSwitchCopy, type PendingModelSwitch } from "./ModelSwitchConfirm";

const pending = (over: Partial<PendingModelSwitch>): PendingModelSwitch => ({
  botId: "b", threadId: "t", selection: { instanceId: "codex", model: "gpt" }, updateBotDefault: false,
  name: "Codex", ask: false, catchUp: true, ...over,
});

describe("modelSwitchCopy", () => {
  it("warns about the cache and promises the catch-up", () => {
    const copy = modelSwitchCopy(pending({}));
    expect(copy.title).toBe("Switch to Codex?");
    expect(copy.body).toContain("prompt cache doesn't carry over");
    expect(copy.body).toContain("brings Codex up to speed");
    expect(copy.confirm).toBe("Switch and catch up");
  });

  it("keeps the Ask reset and adds the catch-up when both apply", () => {
    const copy = modelSwitchCopy(pending({ ask: true }));
    expect(copy.confirm).toBe("Switch with Ask");
    expect(copy.body).toContain("reset its permissions to Ask");
    expect(copy.body).toContain("brings Codex up to speed");
    expect(modelSwitchCopy(pending({ ask: true, catchUp: false })).body).not.toContain("up to speed");
  });
});
