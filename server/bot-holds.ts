// Bots the person paused: one bot, or every bot in a team, takes no new work until it is resumed.
// <data>/paused-bots.json keeps which bots and teams are paused; a bot is paused when it is named, or its team is.
// Every way work starts asks here: a person's message, a routine or webhook run, a handoff from another bot, and a
// turn in a room. Adapted from milind-soni/OpenMausBot a72a3f1346.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import { sectionKey } from "./store.ts";

export const BOT_HELD_CODE = "bot_held";
export type HoldKind = "bot" | "team";

export interface PausedState {
  bots: string[];
  teams: string[];
}

export type BotHolds = ReturnType<typeof createBotHolds>;

const names = (value: unknown): string[] =>
  Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 200))] : [];

/** An unreadable file throws: starting up as if nothing were paused would set stopped bots working again. */
function load(file: string): PausedState {
  if (!existsSync(file)) return { bots: [], teams: [] };
  const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<PausedState>;
  return { bots: names(raw.bots), teams: names(raw.teams) };
}

export function createBotHolds(deps: {
  dataDir: string;
  bots(): ReadonlyArray<{ id: string; name: string; section?: string }>;
  changed(): void;
}) {
  const file = join(deps.dataDir, "paused-bots.json");
  let state = load(file);

  const save = (next: PausedState) => {
    writeFileAtomic(file, `${JSON.stringify({ v: 1, ...next }, null, 2)}\n`, { mode: 0o600 });
    state = next;
    deps.changed();
  };
  const find = (botId: string) => deps.bots().find((bot) => bot.id === botId);
  const pausedTeam = (bot: { section?: string } | undefined) => {
    const key = sectionKey(bot?.section);
    return key && state.teams.includes(key) ? key : null;
  };
  const held = (botId: string) => state.bots.includes(botId) || (state.teams.length > 0 && pausedTeam(find(botId)) !== null);
  const heldBots = () => deps.bots().filter((bot) => state.bots.includes(bot.id) || pausedTeam(bot) !== null).map((bot) => bot.id);
  const without = (kind: HoldKind, key: string): PausedState =>
    kind === "bot" ? { ...state, bots: state.bots.filter((id) => id !== key) } : { ...state, teams: state.teams.filter((name) => name !== key) };

  return {
    /** The bot takes no new work: it, or its team, is paused. */
    held,
    heldBots,
    state: (): PausedState => ({ bots: [...state.bots], teams: [...state.teams] }),
    /** What a person who writes to a paused bot reads; undefined when it is not paused. */
    text(botId: string): string | undefined {
      const bot = find(botId);
      if (!bot || !held(botId)) return undefined;
      return state.bots.includes(botId)
        ? `${bot.name} is paused, so it takes no new work. Resume it from its menu in the sidebar.`
        : `${bot.name} is paused with the ${pausedTeam(bot)} team, so it takes no new work. Resume the team from its menu in the sidebar.`;
    },
    /** What a bot that tried to hand it work is told; undefined when it is not paused. */
    handoff(botId: string): string | undefined {
      const bot = find(botId);
      if (!bot || !held(botId)) return undefined;
      return `@${bot.name} is paused by the person${state.bots.includes(botId) ? "" : ` (its ${pausedTeam(bot)} team is paused)`}, so nothing was handed to it. `
        + "Tell the person in one line that they can resume it from its menu in the sidebar. Do not retry, and do not hand this to another bot to work around the pause.";
    },
    /** Pauses or resumes one bot or team; answers the bots that became paused, so their running work can be stopped. */
    set(kind: HoldKind, id: string, paused: boolean): string[] {
      const before = new Set(heldBots());
      const key = kind === "team" ? sectionKey(id) : id;
      const next = without(kind, key);
      if (paused) (kind === "bot" ? next.bots : next.teams).push(key);
      save(next);
      return heldBots().filter((botId) => !before.has(botId));
    },
    /** A bot or team that is gone stops being remembered. */
    forget(kind: HoldKind, id: string): void {
      const key = kind === "team" ? sectionKey(id) : id;
      if ((kind === "bot" ? state.bots : state.teams).includes(key)) save(without(kind, key));
    },
    /** A paused team that is renamed stays paused under its new name. */
    rename(from: string, to: string): void {
      const key = sectionKey(from);
      if (state.teams.includes(key)) save({ ...state, teams: [...new Set(state.teams.map((name) => (name === key ? sectionKey(to) : name)))] });
    },
  };
}
