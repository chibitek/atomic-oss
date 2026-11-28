// The workspace Chief of Staff is always Chibi. Its name, look and role are
// set here and nowhere else: no person, bot, import or restore changes them,
// only a change to this file. Team chiefs (a Chief of Staff for a named team)
// are a separate role and never lead General.
import type { MausColor } from "./wire.ts";

export const CHIEF_OF_STAFF_BUILTIN = "chibi" as const;
export const CHIEF_OF_STAFF_NAME = "Chibi";
export const CHIEF_OF_STAFF_COLOR = "teal" satisfies MausColor;
/** The Super Chibi orchestrator art, shipped in public/avatars. */
export const CHIEF_OF_STAFF_AVATAR_URL = "/avatars/chibi-orchestrator.png";
export const CHIEF_OF_STAFF_AVATAR_CROP = "circle" as const;

/** Chibi's fixed name and look, as a record patch: the mascot fields are
 * cleared because Chibi wears its art, not a mascot. */
export const CHIEF_OF_STAFF_IDENTITY = {
  name: CHIEF_OF_STAFF_NAME,
  color: CHIEF_OF_STAFF_COLOR,
  avatarUrl: CHIEF_OF_STAFF_AVATAR_URL,
  avatarCrop: CHIEF_OF_STAFF_AVATAR_CROP,
  mascotBody: undefined,
  mascotExpression: undefined,
} as const;

export const CHIEF_OF_STAFF_LOCKED = "Chibi is Atomic's Chief of Staff. Its name, look and role are fixed.";

interface ChiefOfStaffLook {
  name?: string;
  color?: string;
  avatarUrl?: string | null;
  avatarCrop?: string;
  mascotBody?: string | null;
  mascotExpression?: string | null;
}

/** Whether a record wears exactly Chibi's fixed name and look. */
export function hasChiefOfStaffIdentity(bot: ChiefOfStaffLook): boolean {
  return bot.name === CHIEF_OF_STAFF_NAME && bot.color === CHIEF_OF_STAFF_COLOR &&
    bot.avatarUrl === CHIEF_OF_STAFF_AVATAR_URL && bot.avatarCrop === CHIEF_OF_STAFF_AVATAR_CROP &&
    !bot.mascotBody && !bot.mascotExpression;
}

/** The first field in a requested change that would alter Chibi's name or
 * look, or undefined. Absent fields and values equal to the fixed ones pass. */
export function chiefOfStaffIdentityChange(body: Record<string, unknown>): string | undefined {
  if (typeof body.name === "string" && body.name.trim() !== CHIEF_OF_STAFF_NAME) return "name";
  if (body.name !== undefined && typeof body.name !== "string") return "name";
  if (body.color !== undefined && body.color !== CHIEF_OF_STAFF_COLOR) return "color";
  if (body.avatarUrl !== undefined && body.avatarUrl !== CHIEF_OF_STAFF_AVATAR_URL) return "avatarUrl";
  if (body.avatarCrop !== undefined && body.avatarCrop !== CHIEF_OF_STAFF_AVATAR_CROP) return "avatarCrop";
  if (body.mascotBody !== undefined && body.mascotBody !== null) return "mascotBody";
  if (body.mascotExpression !== undefined && body.mascotExpression !== null) return "mascotExpression";
  return undefined;
}
