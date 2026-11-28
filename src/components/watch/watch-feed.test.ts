import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { WatchLiveState } from "../../../shared/watch-along";
import type { Message } from "@/state/store";
import { ClaimCard, summaryLine, WatchLead, WatchStatus } from "./WatchFeed";
import { answerLanded, budgetNumbers, hiddenInWatchFeed, latestShownComment } from "./watch-feed";

const meta = { callId: "c1", kind: "comment" as const, atMs: 65_000, windowStartMs: 65_000, windowEndMs: 90_000 };
const message = (patch: Partial<Message>): Message => ({ id: "m1", role: "bot", kind: "text", text: "Setup is real.", at: 1, ...patch });

const STATE: WatchLiveState = {
  transcript: { source: "public-transcript", label: "Transcript from the YouTube page" },
  detections: [{ kind: "github-repo", value: "acme/agent-kit", atMs: 65_000, from: "transcript" }],
  budget: { used: { liveCalls: 12, frames: 0, summaries: 0 }, limits: { liveCalls: 60, frames: 20, summaries: 1 }, warn: false, liveExhausted: false },
  hipaa: false,
  commenting: false,
  skipped: [],
};

describe("hiddenInWatchFeed", () => {
  it("hides a comment until the server has checked it, and every other message of that call", () => {
    expect(hiddenInWatchFeed(message({ watch: meta }))).toBe(true);
    expect(hiddenInWatchFeed(message({ kind: "activity", watch: meta }))).toBe(true);
    expect(hiddenInWatchFeed(message({ watch: { ...meta, shown: true } }))).toBe(false);
    expect(hiddenInWatchFeed(message({ watch: { ...meta, kind: "answer" } }))).toBe(false);
    expect(hiddenInWatchFeed({ ...message({}), requestMessageId: "watch-123" } as Message)).toBe(true);
  });

  it("leaves the person's messages and ordinary bot messages alone", () => {
    expect(hiddenInWatchFeed(message({}))).toBe(false);
    expect(hiddenInWatchFeed(message({ role: "user" }))).toBe(false);
  });
});

describe("latestShownComment and budgetNumbers", () => {
  it("finds the newest shown comment", () => {
    const shown = message({ id: "m2", watch: { ...meta, shown: true } });
    expect(latestShownComment([shown, message({ id: "m3", watch: meta }), message({ id: "m4" })])).toBe(shown);
    expect(latestShownComment([])).toBeUndefined();
  });

  it("reads live calls against the cap", () => {
    expect(budgetNumbers(STATE)).toEqual({ used: 12, limit: 60, warn: false });
  });
});

describe("WatchLead", () => {
  it("draws the timestamp as a button that names where it seeks", () => {
    const markup = renderToStaticMarkup(createElement(WatchLead, { message: message({ watch: { ...meta, shown: true } }), onSeek: () => {} }));
    expect(markup).toContain('aria-label="Go to 1:05 in the video"');
    expect(markup).toContain(">1:05</button>");
  });

  it("draws nothing for an ordinary message or an unchecked comment", () => {
    expect(renderToStaticMarkup(createElement(WatchLead, { message: message({}), onSeek: () => {} }))).toBe("");
    expect(renderToStaticMarkup(createElement(WatchLead, { message: message({ watch: meta }), onSeek: () => {} }))).toBe("");
  });
});

describe("answerLanded", () => {
  it("waits for a bot reply after the question and for the turn to end", () => {
    const question = message({ id: "q", role: "user" });
    const reply = message({ id: "a" });
    expect(answerLanded([question], "q", false)).toBe(false);
    expect(answerLanded([question, reply], "q", true)).toBe(false);
    expect(answerLanded([question, reply], "q", false)).toBe(true);
    expect(answerLanded([reply, question], "q", false)).toBe(false);
  });
});

describe("WatchLead on a question", () => {
  it("says plainly when the frame did not go with it", () => {
    const question = message({ role: "user", watch: { callId: "c2", kind: "answer", atMs: 3_000, frame: "no-model" } });
    const markup = renderToStaticMarkup(createElement(WatchLead, { message: question, onSeek: () => {} }));
    expect(markup).toContain("0:03");
    expect(markup).toContain("No model that can see images was free, so this question went without the frame.");
    const sent = renderToStaticMarkup(createElement(WatchLead, { message: { ...question, watch: { ...question.watch!, frame: "sent" } }, onSeek: () => {} }));
    expect(sent).not.toContain("without");
  });
});

describe("ClaimCard", () => {
  it("writes the verdict as a word, not only a colour", () => {
    const markup = renderToStaticMarkup(createElement(ClaimCard, { claim: { quote: "cuts cost by 90 percent", verdict: "nonsense", reason: "No benchmark shown." } }));
    expect(markup).toContain("Nonsense");
    expect(markup).toContain("cuts cost by 90 percent");
    expect(markup).toContain("No benchmark shown.");
  });
});

describe("WatchStatus", () => {
  it("shows the source, the budget, one chip per detection, and the stop and HIPAA lines when they apply", () => {
    const quiet = renderToStaticMarkup(createElement(WatchStatus, { state: STATE, onSeek: () => {} }));
    expect(quiet).toContain("Budget 12/60");
    expect(quiet).toContain("acme/agent-kit");
    expect(quiet).not.toContain("HIPAA");
    const stopped = renderToStaticMarkup(createElement(WatchStatus, { state: { ...STATE, stopped: "budget", hipaa: true }, onSeek: () => {} }));
    expect(stopped).toContain("This session has used its 60 comments, so commentary has stopped. The summary will still run.");
    expect(stopped).toContain("HIPAA mode: nothing leaves this Mac");
  });
});

describe("summaryLine and Wrap up", () => {
  it("says where the summary went in one sentence", () => {
    expect(summaryLine(undefined)).toBeNull();
    expect(summaryLine({ status: "writing" })).toBe("Writing the summary.");
    expect(summaryLine({ status: "done", nexus: "saved" })).toBe("Summary saved to Nexus.");
    expect(summaryLine({ status: "done", nexus: "not-connected" })).toBe("Nexus is not connected, so the summary stays in this thread.");
    expect(summaryLine({ status: "failed" })).toBe("The summary could not be written.");
  });

  it("offers Wrap up until the summary starts", () => {
    expect(renderToStaticMarkup(createElement(WatchStatus, { state: STATE, onSeek: () => {}, onWrapUp: () => {} }))).toContain(">Wrap up</button>");
    const writing = renderToStaticMarkup(createElement(WatchStatus, { state: { ...STATE, summary: { status: "writing" } }, onSeek: () => {}, onWrapUp: () => {} }));
    expect(writing).not.toContain("Wrap up");
    expect(writing).toContain("Writing the summary.");
  });
});
