// Pausing a bot or a team: it takes no new work, and what it is doing now stops, until it is resumed. The server
// (server/bot-holds.ts) sends the new state to every open app in its config frame.
import { api } from "@/lib/api-client";
import type { PauseStatus } from "../../shared/pause-status";

export type PauseKind = "bot" | "team";
type PauseConfig = PauseStatus | null | undefined;

/** Paused by itself (a bot) or by name (a team); a bot paused only with its team is resumed from the team. */
export function isPausedHere(config: PauseConfig, kind: PauseKind, id: string): boolean {
  return (kind === "bot" ? config?.paused?.bots.includes(id) : config?.paused?.teams.includes(id.trim())) === true;
}

/** Taking no new work, by itself or with its team. */
export const isBotHeld = (config: PauseConfig, botId: string): boolean => config?.heldBots?.includes(botId) === true;

export const setPaused = (kind: PauseKind, id: string, paused: boolean): Promise<{ stopped: number }> =>
  api("/api/paused", { method: "POST", body: JSON.stringify({ kind, id, paused }), timeoutMs: 60_000 });
