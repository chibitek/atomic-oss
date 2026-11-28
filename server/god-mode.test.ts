// The GOD MODE journal: nothing is live before the commit message, a journal
// that outlives its process turns GOD MODE off, and a refusal (a shared
// workspace) is enforced at every step, not only the first.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { GodModeSwitch, type GodModeResultMessage } from "./god-mode.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(options: { enabled?: boolean; refusal?: string | null; journal?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "omb-god-mode-"));
  dirs.push(dir);
  const file = join(dir, "god-mode-grant.json");
  if (options.journal) writeFileSync(file, options.journal);
  const state = { enabled: options.enabled ?? false, refusal: options.refusal ?? null, stops: 0, changes: 0 };
  const posted: GodModeResultMessage[] = [];
  const godMode = new GodModeSwitch({
    file,
    enabled: () => state.enabled,
    refusal: () => state.refusal,
    persist: (enabled) => { state.enabled = enabled; },
    stopElevatedWork: async () => { state.stops += 1; },
    changed: () => { state.changes += 1; },
    post: (message) => { posted.push(message); },
  });
  return { file, state, posted, godMode };
}

describe("GOD MODE switch", () => {
  it("turns on only at the commit step, and clears its journal", () => {
    const { file, state, posted, godMode } = fixture();
    godMode.receive({ type: "god-mode-set", requestId: "r1", enabled: true });
    expect(posted.at(-1)).toEqual({ type: "god-mode-result", requestId: "r1", ok: true, godMode: false });
    expect(existsSync(file)).toBe(true);
    godMode.receive({ type: "god-mode-confirm", requestId: "r1" });
    godMode.receive({ type: "god-mode-finalize", requestId: "r1" });
    expect(state.enabled).toBe(false);
    expect(godMode.pending()).toBe(true);
    godMode.receive({ type: "god-mode-commit", requestId: "r1" });
    expect(state.enabled).toBe(true);
    expect(posted.at(-1)).toEqual({ type: "god-mode-commit-result", requestId: "r1", ok: true, godMode: true });
    expect(existsSync(file)).toBe(false);
    expect(godMode.pending()).toBe(false);
  });

  it("refuses skipped or foreign steps and revokes the matching journal", () => {
    const { state, posted, godMode } = fixture();
    godMode.receive({ type: "god-mode-set", requestId: "r1", enabled: true });
    godMode.receive({ type: "god-mode-commit", requestId: "r1" });
    expect(posted.at(-1)).toMatchObject({ type: "god-mode-commit-result", ok: false });
    expect(godMode.pending()).toBe(false);
    godMode.receive({ type: "god-mode-set", requestId: "r2", enabled: true });
    godMode.receive({ type: "god-mode-confirm", requestId: "other" });
    expect(posted.at(-1)).toMatchObject({ type: "god-mode-confirm-result", requestId: "other", ok: false });
    expect(godMode.pending()).toBe(true);
    expect(state.enabled).toBe(false);
  });

  it("is refused on a shared workspace at every step", () => {
    const refused = fixture({ refusal: "GOD MODE is not available on a shared workspace" });
    refused.godMode.receive({ type: "god-mode-set", requestId: "r1", enabled: true });
    expect(refused.posted.at(-1)).toMatchObject({ ok: false, error: /shared workspace/ });

    const later = fixture();
    later.godMode.receive({ type: "god-mode-set", requestId: "r1", enabled: true });
    later.godMode.receive({ type: "god-mode-confirm", requestId: "r1" });
    later.state.refusal = "GOD MODE is not available on a shared workspace";
    later.godMode.receive({ type: "god-mode-finalize", requestId: "r1" });
    expect(later.posted.at(-1)).toMatchObject({ type: "god-mode-finalize-result", ok: false });
    expect(later.godMode.pending()).toBe(false);
    expect(later.state.enabled).toBe(false);
  });

  it("turns off at startup when a journal survived a restart", () => {
    const { file, state } = fixture({ enabled: true, journal: JSON.stringify({ requestId: "r1", phase: "committed" }) });
    expect(state.enabled).toBe(false);
    expect(existsSync(file)).toBe(false);
  });

  it("turns off from any request, clearing a pending grant and stopping elevated work", async () => {
    const { state, posted, godMode } = fixture({ enabled: true });
    await godMode.turnOff();
    expect(state).toMatchObject({ enabled: false, stops: 1 });
    godMode.receive({ type: "god-mode-set", requestId: "r1", enabled: true });
    godMode.receive({ type: "god-mode-set", requestId: "r2", enabled: false });
    await new Promise((resolve) => setImmediate(resolve));
    expect(posted.at(-1)).toEqual({ type: "god-mode-result", requestId: "r2", ok: true, godMode: false });
    expect(godMode.pending()).toBe(false);
    // Already off: nothing was elevated, so nothing is stopped again.
    expect(state.stops).toBe(1);
  });
});
