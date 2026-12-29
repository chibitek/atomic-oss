import { afterEach, describe, expect, it, vi } from "vitest";
import { OPEN_FEEDBACK_EVENT, feedbackEmailSeed, feedbackKindFrom, inAppFeedbackAvailable, openFeedback } from "./feedback";

describe("feedback entry points", () => {
  const original = globalThis.window;
  afterEach(() => {
    globalThis.window = original;
  });

  it("opens the in-app form when the desktop bridge can send", () => {
    const target = new EventTarget();
    const seen: unknown[] = [];
    target.addEventListener(OPEN_FEEDBACK_EVENT, (event) => seen.push((event as CustomEvent).detail));
    globalThis.window = Object.assign(target, { ogb: { submitFeedback: vi.fn() } }) as unknown as typeof window;
    expect(inAppFeedbackAvailable()).toBe(true);
    openFeedback("bug");
    expect(seen).toEqual(["bug"]);
  });

  it("falls back to the issue page without a bridge", () => {
    const open = vi.fn();
    globalThis.window = Object.assign(new EventTarget(), { open }) as unknown as typeof window;
    expect(inAppFeedbackAvailable()).toBe(false);
    openFeedback();
    expect(open).toHaveBeenCalledWith(expect.stringContaining("github.com/chibitek/atomic/issues"), "_blank", "noopener,noreferrer");
  });

  it("treats anything unexpected as an idea", () => {
    expect(feedbackKindFrom("bug")).toBe("bug");
    expect(feedbackKindFrom("crash")).toBe("idea");
  });
});

describe("feedbackEmailSeed", () => {
  it("starts the form with the profile email so the report is attributed", () => {
    expect(feedbackEmailSeed("", "ada@example.com")).toBe("ada@example.com");
  });

  it("keeps an address the person already typed this session", () => {
    expect(feedbackEmailSeed("other@example.com", "ada@example.com")).toBe("other@example.com");
  });

  it("stays empty without a profile email, and an explicit clear sends none", () => {
    expect(feedbackEmailSeed("", null)).toBe("");
    expect(feedbackEmailSeed("", undefined)).toBe("");
    expect(feedbackEmailSeed("  ", " ada@example.com ")).toBe("ada@example.com");
  });
});
