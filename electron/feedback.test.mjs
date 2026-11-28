import { describe, expect, it } from "vitest";
import {
  FEEDBACK_ORIGIN,
  buildFeedbackPayload,
  feedbackMessage,
  feedbackTitle,
  feedbackUserAgent,
  screenshotBytes,
  submitFeedback,
  validateFeedbackInput,
} from "./feedback.mjs";

const PNG = `data:image/png;base64,${Buffer.from("\x89PNG fake").toString("base64")}`;
const APP = { version: "0.1.125", os: "macOS", osVersion: "15.1", arch: "arm64", releaseRing: "beta", locale: "en-US", surface: "desktop" };

function fakeFetch(responses = {}) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    const path = new URL(url).pathname;
    if (path === "/api/feedback/upload") {
      const file = init.body.get("file");
      return new Response(JSON.stringify({ url: `https://files.example/${file.name}`, name: file.name, size: file.size, mimeType: file.type }), { status: 200 });
    }
    if (path === "/api/feedback") return responses.feedback ?? new Response(JSON.stringify({ ok: true, id: "fb-1" }), { status: 200 });
    return new Response("{}", { status: 404 });
  };
  return { impl, calls };
}

describe("feedback input", () => {
  it("accepts a bug with optional fields", () => {
    expect(validateFeedbackInput({ type: "bug", description: "  It crashes  ", email: " Pat@Example.com " })).toEqual({
      type: "bug",
      description: "It crashes",
      email: "pat@example.com",
      screenshotDataUrl: null,
      includeDiagnostics: false,
    });
  });

  it("rejects what the form must not send", () => {
    expect(() => validateFeedbackInput({ type: "praise", description: "Hello there" })).toThrow("Choose Bug or Idea.");
    expect(() => validateFeedbackInput({ type: "bug", description: " " })).toThrow("Describe what happened");
    expect(() => validateFeedbackInput({ type: "idea", description: "Hello there", email: "nope" })).toThrow("email");
  });

  it("keeps the screenshot only when the person ticked it", () => {
    expect(validateFeedbackInput({ type: "bug", description: "abc", screenshotDataUrl: PNG }).screenshotDataUrl).toBeNull();
    expect(validateFeedbackInput({ type: "bug", description: "abc", includeScreenshot: true, screenshotDataUrl: PNG }).screenshotDataUrl).toBe(PNG);
  });

  it("only decodes PNG data URLs", () => {
    expect(screenshotBytes(PNG)?.length).toBeGreaterThan(0);
    expect(screenshotBytes("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(screenshotBytes("https://example.com/a.png")).toBeNull();
  });
});

describe("feedback payload", () => {
  it("titles from the first line and masks secrets in the text", () => {
    expect(feedbackTitle("\n  Chat froze  \nmore")).toBe("Chat froze");
    expect(feedbackTitle("x".repeat(150))).toHaveLength(100);
    const message = feedbackMessage("My key is sk-abcdefghijklmnopqrstuvwxyz123456", APP);
    expect(message).not.toContain("sk-abcdefghijklmnopqrstuvwxyz123456");
    expect(message).toContain("App: Atomic 0.1.125 (desktop)");
    expect(message).toContain("OS: macOS 15.1, arm64");
    expect(message).toContain("Release ring: beta");
  });

  it("posts as platform atomic with the app facts", () => {
    const payload = buildFeedbackPayload({ input: { type: "idea", description: "Dark mode", email: null }, appInfo: APP });
    expect(payload).toMatchObject({
      type: "feature",
      title: "Dark mode",
      platform: "atomic",
      user_agent: feedbackUserAgent(APP),
      client_context: { client: "atomic-desktop", app_version: "0.1.125", os: "macOS", os_version: "15.1", arch: "arm64", release_ring: "beta", surface: "desktop" },
    });
    expect(payload.reporter_email).toBeUndefined();
    expect(feedbackUserAgent(APP)).toBe("Atomic/0.1.125 (macOS 15.1; arm64; beta)");
  });
});

describe("submitFeedback", () => {
  it("uploads the screenshot and diagnostics, then posts the report", async () => {
    const { impl, calls } = fakeFetch();
    const result = await submitFeedback({
      input: { type: "bug", description: "Chat froze", includeScreenshot: true, screenshotDataUrl: PNG, includeDiagnostics: true },
      appInfo: APP,
      diagnostics: async () => "Atomic diagnostics\nOLLAMA_API_KEY=supersecretvalue123",
      fetchImpl: impl,
    });
    expect(result).toEqual({ id: "fb-1" });
    expect(calls.map((call) => call.url)).toEqual([
      `${FEEDBACK_ORIGIN}/api/feedback/upload`,
      `${FEEDBACK_ORIGIN}/api/feedback/upload`,
      `${FEEDBACK_ORIGIN}/api/feedback`,
    ]);
    const diagnosticsFile = calls[1].init.body.get("file");
    expect(diagnosticsFile.type).toBe("text/plain");
    expect(await diagnosticsFile.text()).not.toContain("supersecretvalue123");
    const body = JSON.parse(calls[2].init.body);
    expect(body.screenshot_url).toBe("https://files.example/atomic-screenshot.png");
    expect(body.attachments).toEqual([expect.objectContaining({ url: "https://files.example/atomic-diagnostics.txt", mimeType: "text/plain" })]);
    expect(calls[2].init.headers.Authorization).toBeUndefined();
  });

  it("skips uploads that were not asked for", async () => {
    const { impl, calls } = fakeFetch();
    let asked = false;
    await submitFeedback({
      input: { type: "idea", description: "More skins" },
      appInfo: APP,
      diagnostics: async () => {
        asked = true;
        return "x";
      },
      fetchImpl: impl,
    });
    expect(asked).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("shows the service's own error", async () => {
    const { impl } = fakeFetch({
      feedback: new Response(JSON.stringify({ error: "Too many reports from this network. Try again in a few minutes." }), { status: 429 }),
    });
    await expect(submitFeedback({ input: { type: "bug", description: "Again" }, appInfo: APP, fetchImpl: impl })).rejects.toThrow("Too many reports");
  });
});
