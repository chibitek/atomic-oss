import { describe, expect, it, vi } from "vitest";
import { saveSetupAccess } from "./setup-access";
import { api, setWorkspaceGodMode, type ConfigStatus } from "@/state/store";

const config = (enabled: boolean) => ({ godMode: { enabled, available: true } }) as ConfigStatus;

describe("first-run permission choice", () => {
  it("uses the workspace grant once without copying Full into bot templates", async () => {
    const request = vi.fn();
    const grant = vi.fn().mockResolvedValue(config(true));
    expect(await saveSetupAccess("full", null, request as typeof api, grant as typeof setWorkspaceGodMode)).toEqual(config(true));
    expect(grant).toHaveBeenCalledExactlyOnceWith(true);
    expect(request).not.toHaveBeenCalled();
  });

  it("does not claim a cancelled native confirmation was saved", async () => {
    const request = vi.fn();
    const grant = vi.fn().mockResolvedValue(config(false));
    expect(await saveSetupAccess("full", null, request as typeof api, grant as typeof setWorkspaceGodMode)).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["ask", "auto"] as const)("saves %s for new bots and Chibi's current and future conversations", async mode => {
    const defaults = { profile: { name: "Helper", approvalMode: "full" }, memory: { "MEMORY.md": "Preference" }, skills: [], routines: [] };
    const request = vi.fn().mockResolvedValueOnce({ defaults }).mockResolvedValueOnce(config(false)).mockResolvedValue({});
    const grant = vi.fn().mockResolvedValue(config(false));
    expect(await saveSetupAccess(mode, { id: "chibi", threadId: "thread" }, request as typeof api, grant as typeof setWorkspaceGodMode)).toEqual(config(false));
    expect(grant).toHaveBeenCalledExactlyOnceWith(false);
    expect(JSON.parse(request.mock.calls[1]![1].body)).toEqual({ newBotDefaults: { ...defaults, profile: { ...defaults.profile, approvalMode: mode } } });
    for (const [path, init] of request.mock.calls.slice(2)) {
      expect(["/api/bots/chibi", "/api/bots/chibi/tasks/thread"]).toContain(path);
      expect(JSON.parse(init.body)).toEqual({ approvalMode: mode, acknowledgeLocalAuto: mode === "auto" });
    }
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("reports failed persistence without claiming success", async () => {
    const request = vi.fn().mockRejectedValue(new Error("Save failed"));
    await expect(saveSetupAccess("ask", null, request as typeof api,
      vi.fn().mockResolvedValue(config(false)) as typeof setWorkspaceGodMode)).rejects.toThrow("Save failed");
  });
});
