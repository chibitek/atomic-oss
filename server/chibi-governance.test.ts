import { afterEach, describe, expect, it, vi } from "vitest";
import { botIdentityPrompt, chibiGovernancePrompt } from "./chibi-governance.ts";
import { setStikiSessionSource, type StikiIdentity } from "./stiki-session.ts";

const chibi = { builtin: "chibi" };
const context = "\n\nWHO YOU ARE: Canonical test persona.\nOrganization instructions for Example Co.";
const unavailable = "Shared Chibi governance is unavailable";
const fetcher = vi.fn<typeof fetch>();
function signedIn() {
  let identity: StikiIdentity | null = { userId: "sample-user", orgId: "sample-org", name: "Alex", orgName: "Example Co" };
  const accessToken = vi.fn(async () => "test-access-token");
  setStikiSessionSource({ accessToken, identity: () => identity, onChange: () => () => {} });
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockResolvedValue(Response.json({ success: true, context }));
  return { accessToken, change: (next: StikiIdentity | null) => { identity = next; } };
}
afterEach(() => { setStikiSessionSource(null); vi.unstubAllGlobals(); vi.restoreAllMocks(); fetcher.mockReset(); });

describe("Chibi's Stiki governance", () => {
  it("reads the canonical context with the current session and explicit Atomic scope", async () => {
    signedIn();
    expect(await chibiGovernancePrompt(chibi)).toBe(`\n\n${context.trim()}\n\n`);
    expect(fetcher).toHaveBeenCalledWith("https://auth.example.invalid/api/ask-bill/governance?platform=atomic", {
      headers: { Authorization: "Bearer test-access-token", Accept: "application/json" },
      redirect: "error", signal: expect.any(AbortSignal),
    });
  });
  it("keeps customized role and description after the shared persona, in direct and room prompts", async () => {
    signedIn();
    const bot = { ...chibi, name: "Chibi", title: "My coordinator", description: "My own preferences" };
    for (const room of [undefined, "Planning"]) {
      const prompt = await botIdentityPrompt(bot, room);
      expect(prompt.indexOf(context.trim())).toBeLessThan(prompt.indexOf("Role: My coordinator."));
      expect(prompt).toContain("About: My own preferences");
      if (room) expect(prompt).toContain('room "Planning"');
    }
    expect(bot.description).toBe("My own preferences");
  });
  it("never reads governance or credentials for the Private Bot or ordinary bots", async () => {
    const { accessToken } = signedIn();
    for (const bot of [{}, { name: "Chibi" }, { builtin: "chibi", personal: true }]) {
      expect(await chibiGovernancePrompt(bot)).toBe("");
    }
    expect(accessToken).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not reuse an earlier user's context after sign-out or account changes", async () => {
    const { change } = signedIn();
    expect(await chibiGovernancePrompt(chibi)).toContain(context.trim());
    change(null);
    expect(await chibiGovernancePrompt(chibi)).toContain(unavailable);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("discards an in-flight response if the user changes organization", async () => {
    const { change } = signedIn();
    fetcher.mockImplementation(async () => {
      change({ userId: "sample-user", orgId: "other-org", name: "Alex", orgName: "Other Co" });
      return Response.json({ success: true, context });
    });
    expect(await chibiGovernancePrompt(chibi)).toContain(unavailable);
  });
  it.each([null, {}, { success: true, context: "Old governance without the persona" }, { success: false, context }, { success: true, context: "WHO YOU ARE:" + "x".repeat(65_536) }])("rejects unavailable or malformed contracts: %j", async (body) => {
    signedIn(); fetcher.mockResolvedValue(Response.json(body));
    expect(await chibiGovernancePrompt(chibi)).toContain(unavailable);
  });
  it("handles refusals and network errors without exposing response details", async () => {
    signedIn(); fetcher.mockResolvedValue(new Response("private diagnostic", { status: 401 }));
    expect(await chibiGovernancePrompt(chibi)).toContain(unavailable);
    fetcher.mockRejectedValue(new Error("private diagnostic"));
    const prompt = await chibiGovernancePrompt(chibi);
    expect(prompt).toContain(unavailable);
    expect(prompt).not.toContain("private diagnostic");
  });
});
