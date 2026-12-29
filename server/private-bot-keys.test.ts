import { describe, expect, it, vi } from "vitest";

import type { PayPerUseEpisodes } from "./pay-per-use.ts";
import { createPrivateBotKeys } from "./private-bot-keys.ts";

describe("Private Bot placements", () => {
  it("counts a key turn and never a free one", () => {
    const personal = { current: () => undefined, countTurn: vi.fn(), subscriptionUsed: vi.fn() } as unknown as PayPerUseEpisodes;
    const keys = createPrivateBotKeys({ personal, company: () => personal, companyBandPaused: () => false });
    const place = (band: string) => keys.notePlacement({ choice: { band, candidate: { instanceId: "mine" } } }, () => "personal");
    place("free");
    expect(personal.countTurn).not.toHaveBeenCalled();
    expect(personal.subscriptionUsed).not.toHaveBeenCalled();
    place("key");
    expect(personal.countTurn).toHaveBeenCalledOnce();
  });
});
