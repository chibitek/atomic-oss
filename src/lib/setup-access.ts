import { api, setWorkspaceGodMode, type Bot, type ConfigStatus } from "@/state/store";
import type { NewBotDefaults } from "../../shared/new-bot-defaults";

export type SetupAccess = "full" | "auto" | "ask";

/** Full uses the existing human-confirmed workspace grant, including future
 * bots. Never copy that grant into a reusable bot template. */
export async function saveSetupAccess(
  mode: SetupAccess,
  chibi: Pick<Bot, "id" | "threadId"> | null,
  request: typeof api = api,
  setFull: typeof setWorkspaceGodMode = setWorkspaceGodMode,
): Promise<ConfigStatus | null> {
  const config = await setFull(mode === "full");
  if (mode === "full") return config.godMode?.enabled ? config : null;
  const { defaults } = await request<{ defaults: NewBotDefaults }>("/api/bot-defaults");
  const saved = await request<ConfigStatus>("/api/config", {
    method: "PATCH", body: JSON.stringify({ newBotDefaults: {
      ...defaults, profile: { ...defaults.profile, approvalMode: mode },
    } }),
  });
  if (chibi) {
    const patch = { approvalMode: mode, acknowledgeLocalAuto: mode === "auto" };
    await request(`/api/bots/${chibi.id}`, { method: "PATCH", body: JSON.stringify(patch) });
    if (chibi.threadId) await request(`/api/bots/${chibi.id}/tasks/${chibi.threadId}`, {
      method: "PATCH", body: JSON.stringify(patch),
    });
  }
  return saved;
}
