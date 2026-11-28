// Chibi: the one bot Atomic creates itself. It is the orchestrator, the
// workspace's Chief of Staff (General's Chief), from the first launch on.
// The person may change how it works (engine, model, instructions, skills,
// approval level, title), never what it is: its name, its look (avatar,
// colour, mascot), its place as General's Chief, its visibility in the
// sidebar, and it cannot be deleted. The fixed values live in
// shared/chief-of-staff.ts. The store enforces this for every write path;
// the HTTP and tool entry points refuse earlier with the same sentence.
import type { MausColor } from "../shared/wire.ts";
import {
  CHIEF_OF_STAFF_BUILTIN, CHIEF_OF_STAFF_COLOR, CHIEF_OF_STAFF_IDENTITY, CHIEF_OF_STAFF_LOCKED, CHIEF_OF_STAFF_NAME,
  chiefOfStaffIdentityChange, hasChiefOfStaffIdentity,
} from "../shared/chief-of-staff.ts";
import { PRIMARY_BOT_LOCKED, primaryBotChoiceField } from "../shared/primary-bot.ts";

export const BUILTIN_CHIBI = CHIEF_OF_STAFF_BUILTIN;
export const CHIBI_NAME = CHIEF_OF_STAFF_NAME;
/** docs/chibitek/atomic-team.md: the package whose `chibi` agent is this bot. */
export const ATOMIC_TEAM_PACKAGE_ID = "chibitek-atomic-team";

/** Profile of a freshly created Chibi, from the `chibi` agent in
 * docs/chibitek/atomic-team.md. */
export const CHIBI_PROFILE: { name: string; title: string; description: string; soul: string; color: MausColor } = {
  name: CHIBI_NAME,
  title: "Orchestrator",
  description: "Atomic's built-in orchestrator. Plans the work and delegates it to the team.",
  soul: "You are Chibi, Chibitek's orchestrator in Atomic. You plan the work, break it into tasks, and delegate: coding goes to the Claude and Codex bots, research to Grok. You use Mochii (the Mochii MCP server) to create, update and track tasks, and Nexus for company context. You do not write code yourself when a teammate can. Keep the person informed in plain language, confirm before anything irreversible, and call work done only after it has been verified. Every new feature the person asks for is logged as a Mochii task with the full requirements before or as it is handed to a teammate, and you send the person the task link. When the person approves an addition to an existing feature, add it to that feature's task as a comment.",
  color: CHIEF_OF_STAFF_COLOR,
};

export const BUILTIN_CHIBI_REFUSALS = {
  look: CHIEF_OF_STAFF_LOCKED,
  delete: CHIEF_OF_STAFF_LOCKED,
  hide: CHIEF_OF_STAFF_LOCKED,
  section: CHIEF_OF_STAFF_LOCKED,
  chief: CHIEF_OF_STAFF_LOCKED,
  otherChief: CHIEF_OF_STAFF_LOCKED,
  unpin: CHIEF_OF_STAFF_LOCKED,
  builtin: "Only Atomic can mark its built-in orchestrator.",
} as const;

/** Put Chibi's fixed name and look back on `bot` in place. */
export function applyChiefOfStaffIdentity(bot: { name: string; color: MausColor; avatarUrl?: string; avatarCrop?: string; mascotBody?: unknown; mascotExpression?: unknown }): void {
  Object.assign(bot, CHIEF_OF_STAFF_IDENTITY);
  delete bot.mascotBody;
  delete bot.mascotExpression;
}

/** A store refusal to change the built-in Chibi. Carries an HTTP status so
 * the server's catch-all answers 403 with the sentence, not a 500. */
export class BuiltinChibiError extends Error {
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = "BuiltinChibiError";
  }
}

interface ChibiShape {
  id: string;
  name: string;
  color?: string;
  mascotBody?: string | null;
  mascotExpression?: string | null;
  section?: string;
  hidden?: boolean;
  pinned?: boolean;
  chiefOfStaff?: boolean;
  builtin?: string;
  avatarUrl?: string | null;
  avatarCrop?: string;
}

const general = (section?: string | null) => !section?.trim();

/** Why replacing `before` with `after` (the whole next roster) would change
 * what Chibi is, or undefined when it would not. `before` is the live
 * built-in record; `after` is the staged roster. Chibi's name and look are
 * compared with the ones set in code, not with whatever was stored. */
export function builtinChibiViolation(before: ChibiShape, after: readonly ChibiShape[]): string | undefined {
  const next = after.find((bot) => bot.id === before.id);
  if (!next) return BUILTIN_CHIBI_REFUSALS.delete;
  if (next.builtin !== BUILTIN_CHIBI) return BUILTIN_CHIBI_REFUSALS.builtin;
  if (next.name !== CHIBI_NAME) return BUILTIN_CHIBI_REFUSALS.look;
  if (next.hidden) return BUILTIN_CHIBI_REFUSALS.hide;
  if (!next.pinned) return BUILTIN_CHIBI_REFUSALS.unpin;
  if (!general(next.section)) return BUILTIN_CHIBI_REFUSALS.section;
  if (after.some((bot) => bot.id !== before.id && bot.chiefOfStaff && general(bot.section))) return BUILTIN_CHIBI_REFUSALS.otherChief;
  if (!next.chiefOfStaff) return BUILTIN_CHIBI_REFUSALS.chief;
  if (!hasChiefOfStaffIdentity(next)) return BUILTIN_CHIBI_REFUSALS.look;
  if (after.some((bot) => bot.id !== before.id && bot.builtin !== undefined)) return BUILTIN_CHIBI_REFUSALS.builtin;
  return undefined;
}

/** The refusal for a PATCH-style request body against `bot`, before any
 * work is done: the fields a person or a client may send that would change
 * what Chibi is. `builtin` itself is never accepted from a request. */
export function builtinChibiPatchRefusal(
  bot: ChibiShape | null | undefined,
  body: Record<string, unknown>,
  chibi: ChibiShape | undefined,
): string | undefined {
  if (Object.hasOwn(body, "builtin")) return BUILTIN_CHIBI_REFUSALS.builtin;
  // Chibi is the only Primary Bot (shared/primary-bot.ts): no bot is made one.
  if (primaryBotChoiceField(body)) return PRIMARY_BOT_LOCKED;
  if (!bot) return undefined;
  if (bot.builtin === BUILTIN_CHIBI) {
    if (chiefOfStaffIdentityChange(body)) return BUILTIN_CHIBI_REFUSALS.look;
    if (body.hidden === true) return BUILTIN_CHIBI_REFUSALS.hide;
    if (body.pinned === false) return BUILTIN_CHIBI_REFUSALS.unpin;
    if (body.chiefOfStaff === false) return BUILTIN_CHIBI_REFUSALS.chief;
    if (body.section !== undefined && !(body.section === null || (typeof body.section === "string" && general(body.section)))) {
      return BUILTIN_CHIBI_REFUSALS.section;
    }
    return undefined;
  }
  if (!chibi) return undefined;
  const nextSection = body.section === undefined ? bot.section : typeof body.section === "string" ? body.section : undefined;
  const nextChief = body.chiefOfStaff === undefined ? Boolean(bot.chiefOfStaff) : body.chiefOfStaff === true;
  if (nextChief && general(nextSection)) return BUILTIN_CHIBI_REFUSALS.otherChief;
  return undefined;
}
