/** What the person paused (server/bot-holds.ts), in the config status. */
export interface PauseStatus {
  /** Bots by id, teams by name. */
  paused?: { bots: string[]; teams: string[] };
  /** Every bot taking no new work because it or its team is paused. */
  heldBots?: string[];
}
