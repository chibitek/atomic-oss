import { describe, expect, it, vi } from "vitest";

import { DEFAULT_PERMISSION_SETTINGS, type PermissionRule, type PermissionSettings } from "../../shared/permission-settings";
import { moveRule, NeedsDesktopError, savePermissions } from "./permissions-api";

const rule = (id: string, decision: PermissionRule["decision"] = "block"): PermissionRule =>
  ({ id, decision, description: id, action: "any", match: "", app: "", enabled: true });
const current: PermissionSettings = { ...DEFAULT_PERMISSION_SETTINGS, rules: [rule("b1")] };

describe("savePermissions", () => {
  it("sends tightening changes over the API", async () => {
    const next = { ...current, rules: [...current.rules, rule("b2")] };
    const request = vi.fn(async () => ({ settings: next })) as never;
    const bridge = { setPermissions: vi.fn() };
    await expect(savePermissions(current, next, bridge, request)).resolves.toEqual(next);
    expect(request).toHaveBeenCalledWith("/api/permissions", { method: "PUT", body: JSON.stringify(next) });
    expect(bridge.setPermissions).not.toHaveBeenCalled();
  });

  it("sends loosening changes only through the desktop bridge", async () => {
    const next = { ...current, localExecution: "always" as const };
    const request = vi.fn() as never;
    const bridge = { setPermissions: vi.fn(async () => next) };
    await expect(savePermissions(current, next, bridge, request)).resolves.toEqual(next);
    expect(request).not.toHaveBeenCalled();
    await expect(savePermissions(current, next, undefined, request)).rejects.toBeInstanceOf(NeedsDesktopError);
  });

  it("keeps the current settings when the person cancels the native confirmation", async () => {
    const next = { ...current, rules: [] };
    const bridge = { setPermissions: vi.fn(async () => { throw new Error("Error invoking remote method: Cancelled. Nothing was changed. [elevation-cancelled]"); }) };
    await expect(savePermissions(current, next, bridge, vi.fn() as never)).resolves.toBe(current);
    const failing = { setPermissions: vi.fn(async () => { throw new Error("server gone"); }) };
    await expect(savePermissions(current, next, failing, vi.fn() as never)).rejects.toThrow("server gone");
  });
});

describe("moveRule", () => {
  it("moves one rule and ignores moves off either end", () => {
    const rules = [rule("a"), rule("b"), rule("c")];
    expect(moveRule(rules, "b", -1).map((r) => r.id)).toEqual(["b", "a", "c"]);
    expect(moveRule(rules, "b", 1).map((r) => r.id)).toEqual(["a", "c", "b"]);
    expect(moveRule(rules, "a", -1).map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(moveRule(rules, "zzz", 1).map((r) => r.id)).toEqual(["a", "b", "c"]);
  });
});
