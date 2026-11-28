// What may leave the machine for a Jev check: secrets, emails and phone
// numbers masked, text capped; and nothing at all when checks are off, the
// workspace is hosted or shared, or HIPAA mode is on.
import { describe, expect, it } from "vitest";

import { hipaaWorkspace, jevRefusal, redactForJev } from "./redact.ts";

describe("redactForJev", () => {
  it("masks secrets with the shared scrub", () => {
    const out = redactForJev("use OPENAI_API_KEY=sk-live-abcdefghijklmnop and Authorization: Bearer abcdefghijklmnopqrstuvwx");
    expect(out).not.toContain("sk-live-abcdefghijklmnop");
    expect(out).not.toContain("abcdefghijklmnopqrstuvwx");
    expect(out).toContain("redacted");
  });

  it("masks email addresses and phone numbers", () => {
    const out = redactForJev("Email erick.grau@example.com or call +1 (305) 555-0142, or 305.555.0199, or +44 20 7946 0958.");
    expect(out).not.toMatch(/example\.com/);
    expect(out).not.toMatch(/555/);
    expect(out).not.toMatch(/7946/);
    expect(out).toContain("[email]");
    expect(out.match(/\[phone\]/g)?.length).toBe(3);
  });

  it("leaves dates, times, versions and small numbers alone", () => {
    const text = "Meet on 2026-09-26 at 14:30 to ship v1.13.0; 3 bots, 42 tasks, order 12345.";
    expect(redactForJev(text)).toBe(text);
  });

  it("caps each piece of text", () => {
    const out = redactForJev("a".repeat(10_000), 100);
    expect(out.length).toBe(100);
    expect(out.endsWith("…")).toBe(true);
  });
});

describe("jevRefusal", () => {
  const allowed = { enabled: true, keySet: true, hostedWorkspace: false, hipaaWorkspace: false, hipaaBot: false };
  it("allows only an enabled, keyed, private, non-HIPAA check", () => {
    expect(jevRefusal(allowed)).toBeNull();
    expect(jevRefusal({ ...allowed, enabled: false })).toBe("off");
    expect(jevRefusal({ ...allowed, hostedWorkspace: true })).toBe("hosted");
    expect(jevRefusal({ ...allowed, hipaaWorkspace: true })).toBe("hipaa");
    expect(jevRefusal({ ...allowed, hipaaBot: true })).toBe("hipaa");
    expect(jevRefusal({ ...allowed, keySet: false })).toBe("no_key");
  });

  it("reads HIPAA mode from the environment", () => {
    expect(hipaaWorkspace({})).toBe(false);
    expect(hipaaWorkspace({ ATOMIC_HIPAA_MODE: "1" })).toBe(true);
    expect(hipaaWorkspace({ ATOMIC_HIPAA_MODE: "TRUE" })).toBe(true);
    expect(hipaaWorkspace({ ATOMIC_HIPAA_MODE: "0" })).toBe(false);
  });
});
