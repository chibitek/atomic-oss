import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { BotWorkModes, pairedModeAuthority, trustedPlanTransitionAllowed } from "./bot-work-modes.ts";
import type { RequestAuth } from "./request-auth.ts";

const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })); });
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "atomic-work-mode-")); dirs.push(dir);
  const file = join(dir, "modes.json"); return { file, modes: new BotWorkModes(file) };
}
it("requires a paired Administrator bearer on a desktop-managed server", () => {
  const auth = { kind: "session", via: "bearer", scopes: ["admin"], session: { id: "device", tokenHash: "fixture-hash", label: "Sample phone", scopes: ["admin"], createdAt: 0, lastSeenAt: 0, expiresAt: 9999999999999 } } as RequestAuth;
  expect(pairedModeAuthority(auth, true)).toBe(true);
  expect(pairedModeAuthority(auth, false)).toBe(false);
  // a phone paired through the desktop companion arrives as a loopback relay with its device id
  expect(pairedModeAuthority({ kind: "loopback", scopes: ["admin", "client"], device: "ipad-1" }, true)).toBe(true);
  expect(pairedModeAuthority({ kind: "loopback", scopes: ["admin", "client"], device: "ipad-1" }, false)).toBe(false);
  for (const other of [
    { kind: "loopback", scopes: ["admin"] },
    { kind: "loopback", scopes: ["admin"], device: "ipad-1", trust: "service" },
    { ...auth, scopes: ["client"] },
    { ...auth, via: "cookie" },
    { kind: "assistant", scopes: ["client"] },
  ]) expect(pairedModeAuthority(other as RequestAuth, true)).toBe(false);
});
it("keeps a companion device's selection across restarts; no server session can expire it", () => {
  const { modes, file } = setup();
  modes.set("one", "full", "companion:ipad-1"); modes.set("two", "full", "phone");
  expect(new BotWorkModes(file).expired(() => false)).toEqual(["two"]);
  expect(new BotWorkModes(file).selected("one")).toBe("full");
});
it("binds confirmation to bot, device, mode and unchanged engine selection; consumes once", () => {
  const { modes } = setup(), request = modes.request("one", "full", "device", "v1");
  expect(modes.selected("one")).toBeUndefined();
  expect(modes.confirm(request.nonce, "two", "full", "device", "v1")).toBe(false);
  expect(modes.confirm(request.nonce, "one", "edits", "device", "v1")).toBe(false);
  expect(modes.confirm(request.nonce, "one", "full", "other", "v1")).toBe(false);
  expect(modes.confirm(request.nonce, "one", "full", "device", "v2")).toBe(false);
  expect(modes.confirm(request.nonce, "one", "full", "device", "v1")).toBe(true);
  expect(modes.confirm(request.nonce, "one", "full", "device", "v1")).toBe(false);
  expect(modes.selected("one")).toBe("full"); expect(modes.selected("two")).toBeUndefined();
});
it("drops pending confirmations on restart, expiry, downgrade and revocation", () => {
  vi.useFakeTimers();
  const { modes, file } = setup();
  const first = modes.request("one", "full", "device", "v1");
  expect(new BotWorkModes(file).confirm(first.nonce, "one", "full", "device", "v1")).toBe(false);
  vi.advanceTimersByTime(120001);
  expect(modes.confirm(first.nonce, "one", "full", "device", "v1")).toBe(false);
  const next = modes.request("one", "full", "device", "v1");
  modes.set("one", "ask", "device");
  expect(modes.confirm(next.nonce, "one", "full", "device", "v1")).toBe(false);
  modes.set("one", "full", "device");
  expect(modes.revoke("device")).toEqual(["one"]);
  expect(new BotWorkModes(file).selected("one")).toBe("ask");
});
it("requires every engine to implement Plan and honors Settings without removing Ask", () => {
  const { modes } = setup();
  expect(modes.availability(["codex"])).toContain("plan");
  expect(modes.availability(["codex", "piAgent"])).not.toContain("plan");
  expect(modes.availability(["codex"])).not.toContain("edits");
  modes.set("one", "full", "device");
  expect(modes.configure(["plan"])).toEqual(["one"]);
  expect(modes.settings().allowed).toEqual(["ask", "plan"]);
  expect(modes.selected("one")).toBe("ask");
});

it("disabling availability or revoking pairing never silently approves a pending plan", () => {
  const { modes } = setup(); modes.set("one", "plan", "phone");
  expect(modes.configure(["ask"])).toEqual([]);
  expect(modes.permits("plan")).toBe(true);
  expect(modes.availability(["claudeAgent"])).not.toContain("plan");
  expect(modes.revoke("phone")).toEqual([]);
  expect(modes.selected("one")).toBe("plan");
});

it("lost-reply recovery checks only the target and never releases an unapproved Plan", () => {
  const scope = { bot: "plan" as const, thread: "full" as const, threads: ["plan", "full"] as const, threadOnly: true, allThreads: false };
  const target = { ...scope, threads: [...scope.threads] };
  expect(trustedPlanTransitionAllowed("ask", false, target)).toBe(true);
  expect(trustedPlanTransitionAllowed("ask", false, { ...target, thread: "plan" })).toBe(false);
  expect(trustedPlanTransitionAllowed("ask", false, { ...target, threadOnly: false })).toBe(false);
  expect(trustedPlanTransitionAllowed("full", false, { ...target, bot: "full", thread: "plan", threadOnly: false })).toBe(false);
  expect(trustedPlanTransitionAllowed("ask", false, { ...target, threadOnly: false, allThreads: true })).toBe(true);
  expect(trustedPlanTransitionAllowed("full", false, { ...target, threadOnly: false, allThreads: true })).toBe(false);
  expect(trustedPlanTransitionAllowed("full", true, { ...target, thread: "plan" })).toBe(true);
});
