import { describe, expect, it } from "vitest";

import { checkComment, COMMENT_MAX_CHARS, parseClaim } from "./claims.ts";

const TRANSCRIPT = "This setup cuts token cost by 90 percent, and the agent kit runs on Postgres.";

describe("checkComment", () => {
  it("passes a short comment", () => {
    expect(checkComment("  The setup shown is real.  ", TRANSCRIPT)).toEqual({ kind: "comment", text: "The setup shown is real." });
  });

  it("reads SKIP as nothing to say", () => {
    expect(checkComment("SKIP", TRANSCRIPT)).toEqual({ kind: "skip" });
    expect(checkComment("skip.", TRANSCRIPT)).toEqual({ kind: "skip" });
  });

  it("drops an empty or over-long comment rather than show it", () => {
    expect(checkComment("   ", TRANSCRIPT)).toEqual({ kind: "invalid", reason: "empty" });
    expect(checkComment("x".repeat(COMMENT_MAX_CHARS + 1), TRANSCRIPT)).toEqual({ kind: "invalid", reason: "too-long" });
  });

  it("keeps a claim card whose quote is in the transcript", () => {
    const reply = 'No benchmark backs this.\nCLAIM: "cuts token cost by 90 percent" | Nonsense | No benchmark is shown in the video.';
    expect(checkComment(reply, TRANSCRIPT)).toEqual({
      kind: "comment",
      text: "No benchmark backs this.",
      claim: { quote: "cuts token cost by 90 percent", verdict: "nonsense", reason: "No benchmark is shown in the video." },
    });
  });

  it("drops a claim card that does not hold up, and keeps the comment", () => {
    const madeUp = 'Bold claim.\nCLAIM: "cuts cost by 99 percent" | nonsense | Not shown.';
    const badVerdict = 'Bold claim.\nCLAIM: "cuts token cost by 90 percent" | maybe | Not shown.';
    for (const reply of [madeUp, badVerdict]) expect(checkComment(reply, TRANSCRIPT)).toEqual({ kind: "comment", text: "Bold claim." });
  });

  it("drops a reply that is only a claim line", () => {
    expect(checkComment('CLAIM: "cuts token cost by 90 percent" | nonsense | No benchmark.', TRANSCRIPT)).toEqual({ kind: "invalid", reason: "empty" });
  });
});

describe("parseClaim", () => {
  it("needs a quote of at least three words, a reason, and accepts curly quotes", () => {
    expect(parseClaim('CLAIM: "on Postgres" | solid | It is.', TRANSCRIPT)).toBeNull();
    expect(parseClaim('CLAIM: "runs on Postgres" | solid |   ', TRANSCRIPT)).toBeNull();
    expect(parseClaim("CLAIM: “runs on Postgres” | solid | The repo says so.", TRANSCRIPT))
      .toEqual({ quote: "runs on Postgres", verdict: "solid", reason: "The repo says so." });
  });
});
