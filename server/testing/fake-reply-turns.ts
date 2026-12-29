// The turns the fake Claude CLI plays when a provider's failure arrives as the
// reply (or as a usage-limit error), kept out of that big fake. Returns true
// when it played the mode; the caller ends the turn. The fake ACP CLI keeps its
// own copy inline, because tests copy it out of the repo and it may import nothing.
import { existsSync, writeFileSync, readFileSync } from "node:fs";

type Out = (message: unknown) => void;

const THE_PAGE = "You have reached your current quota for this period. Your limit will reset in 5 days, 12 hours.";
const claudeText = (out: Out, text: string) => out({ type: "assistant", message: { content: [{ type: "text", text }] } });
const claudeResult = (out: Out, fields: object) => out({ type: "result", ...fields });

/**
 * Claude: a usage-limit or login error, and the quota page as an ordinary reply, not an error (2026-10-26, again
 * 2026-12-16): plain, with its head in markdown, or as the next piece of a turn that already said something.
 */
export function playClaudeFailureTurn(mode: string, out: Out): boolean {
  if (mode === "quota-page" || mode === "quota-page-markdown" || mode === "quota-page-after-text") {
    if (mode === "quota-page-after-text") claudeText(out, "Here is the first half of the answer");
    claudeText(out, (mode === "quota-page-markdown" ? "**Usage Limit Reached**" : "Usage Limit Reached") + "\n\n" + THE_PAGE);
    claudeResult(out, { is_error: false, stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } });
    return true;
  }
  if (mode !== "usage-limit" && mode !== "usage-limit-after-text" && mode !== "usage-limit-stated" && mode !== "unauthorized") return false;
  if (mode === "usage-limit-after-text") {
    out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Here is the first half of the answer" } } });
  }
  const resetAt = Math.floor(Date.now() / 1000) + 90 * 60;
  const text = mode === "unauthorized" ? "Invalid API key \u00b7 Please run /login"
    : mode === "usage-limit-stated" ? readFileSync(process.env.FAKE_CLAUDE_LIMIT_TEXT_FILE ?? "", "utf8").trim()
    : `Claude AI usage limit reached|${resetAt}`;
  out({
    type: "assistant",
    message: { model: "<synthetic>", content: [{ type: "text", text }] },
    error: mode === "unauthorized" ? "authentication_failed" : "rate_limit",
    is_api_error_message: true,
  });
  claudeResult(out, { is_error: true, stop_reason: "stop_sequence", terminal_reason: "api_error", result: text });
  return true;
}

/** Hold a usage-limit response until a test changes the class mid-turn. */
export function playGatedUsageLimit(mode: string, out: Out, done: () => void): boolean {
  const gate = process.env.FAKE_CLAUDE_LIMIT_GATE;
  if (mode !== "usage-limit-gated" || !gate) return false;
  writeFileSync(`${gate}.waiting`, "");
  const poll = setInterval(() => {
    if (!existsSync(gate)) return;
    clearInterval(poll);
    playClaudeFailureTurn("usage-limit", out);
    done();
  }, 50);
  return true;
}
