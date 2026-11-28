// Who an external (shared) room admits: people, each with their own
// orchestrator, and no other bot. A guest team's specialists stay home and
// work through the orchestrator its person brought (Erick's rule, 2026-10-27).
//
// Pure: no store, no server. The invite flow supplies the records.
import { isPrimaryBot } from "../shared/primary-bot.ts";

/** How many people one external room holds, each bringing one orchestrator.
 * One value so it can be raised later. */
export const EXTERNAL_ROOM_MAX_HUMANS = 4;

export interface ExternalRoomGuest {
  /** The person's sign-in address. */
  email: string;
  /** Their orchestrator: their team's Chief of Staff, or their Chibi. */
  orchestratorId: string;
}

type Bot = { id: string; chiefOfStaff?: boolean; builtin?: string };

const key = (email: string) => email.trim().toLowerCase();

/** Why `email` cannot join, or undefined when it may. */
export function externalRoomHumanProblem(guests: readonly ExternalRoomGuest[], email: string): string | undefined {
  if (guests.some(guest => key(guest.email) === key(email))) return undefined;
  if (guests.length >= EXTERNAL_ROOM_MAX_HUMANS) return `An external room holds at most ${EXTERNAL_ROOM_MAX_HUMANS} people`;
}

/** Why `bot` cannot join, or undefined when it may: it must be the
 * orchestrator one of the room's people brought. */
export function externalRoomBotProblem(guests: readonly ExternalRoomGuest[], bot: Bot): string | undefined {
  const brought = guests.some(guest => guest.orchestratorId === bot.id);
  if (!brought || !(bot.chiefOfStaff || isPrimaryBot(bot))) return "An external room admits people and each person's own orchestrator only";
}
