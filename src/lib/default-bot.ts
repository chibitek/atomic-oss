// Which bot Atomic opens on when nothing is selected yet: the first launch,
// a fresh window (each window starts with an empty selection), and when the
// open bot or room goes away. Plain code, no model (LOCK 2026-10-07).
//
// Order:
// 1. The Primary Bot flag the server already sends: `builtin: "chibi"`
//    (shared/primary-bot.ts isPrimaryBot). Chibi is the workspace Chief of
//    Staff, and a Grok Bot import merges the person's Chief of Staff into it
//    (server/harness-import/apply.ts).
// 2. The workspace Chief of Staff flag (`chiefOfStaff` on a bot with no
//    section), for a roster without the built-in.
// 3. A configured Chief of Staff, by id first and then by exact name
//    (DEFAULT_LANDING_BOT below).
// 4. The old behavior: the first bot in the roster the server sent.
//
// A choice the person makes later stays: callers keep a selection that still
// exists and only ask here when there is none.
import { isPrimaryBot } from "../../shared/primary-bot";

export interface LandingBotCandidate {
  id: string;
  name: string;
  hidden?: boolean;
  section?: string;
  chiefOfStaff?: boolean;
  builtin?: string;
}

export interface LandingBotPreference {
  /** Bot ids to prefer, in order. */
  ids: readonly string[];
  /** Exact bot names to prefer, in order, after the ids. */
  names: readonly string[];
}

/** The Chief of Staff to land on when the roster has no Primary Bot flag.
 * The id is the Grok Bot Chief of Staff of the Chibitek workspace; on any
 * other install it simply matches nothing and the name match runs. */
export const DEFAULT_LANDING_BOT: Readonly<LandingBotPreference> = {
  ids: ["659ca8ef-8627-4b0b-8d8b-affc35d917b7"],
  names: ["Chief of Staff"],
};

const inGeneral = (bot: LandingBotCandidate) => !bot.section?.trim();

/** The Chief of Staff to land on (steps 1 to 3 above), or undefined when
 * the roster has none. Hidden bots never match. */
export function landingChief<B extends LandingBotCandidate>(
  bots: readonly B[],
  preference: LandingBotPreference = DEFAULT_LANDING_BOT,
): B | undefined {
  const shown = bots.filter((bot) => !bot.hidden);
  const primary = shown.find((bot) => isPrimaryBot(bot));
  if (primary) return primary;
  const chief = shown.find((bot) => bot.chiefOfStaff && inGeneral(bot));
  if (chief) return chief;
  for (const id of preference.ids) {
    const match = shown.find((bot) => bot.id === id);
    if (match) return match;
  }
  for (const name of preference.names) {
    const match = shown.find((bot) => bot.name === name);
    if (match) return match;
  }
  return undefined;
}

/** The bot to open when there is no selection: the Chief of Staff, else the
 * old behavior (the first bot the server sent), else undefined for an empty
 * roster. */
export function defaultLandingBot<B extends LandingBotCandidate>(
  bots: readonly B[],
  preference: LandingBotPreference = DEFAULT_LANDING_BOT,
): B | undefined {
  return landingChief(bots, preference) ?? bots[0];
}

/** The id form of defaultLandingBot, "" for an empty roster. */
export function defaultLandingBotId(bots: readonly LandingBotCandidate[], preference?: LandingBotPreference): string {
  return defaultLandingBot(bots, preference)?.id ?? "";
}

/** The same roster with the landing bot moved to the front, so a picker
 * whose first row is the default (Enter in New conversation) opens it. */
export function landingBotFirst<B extends LandingBotCandidate>(bots: readonly B[], preference?: LandingBotPreference): B[] {
  const landing = defaultLandingBot(bots, preference);
  if (!landing || bots[0] === landing) return [...bots];
  return [landing, ...bots.filter((bot) => bot !== landing)];
}
