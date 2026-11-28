import { z } from "zod";
import { CHIEF_OF_STAFF_AVATAR_CROP, CHIEF_OF_STAFF_AVATAR_URL } from "./chief-of-staff.ts";

/**
 * `mascot` draws the animated mascot body, filled with the bot's colour
 * gradient. `circle`, `rounded`, and `square` crop the bot's own image
 * instead, shown as it is, with no mascot at all.
 */
export const BOT_AVATAR_CROPS = ["mascot", "circle", "rounded", "square"] as const;
export const botAvatarCropSchema = z.enum(BOT_AVATAR_CROPS);
export type BotAvatarCrop = z.infer<typeof botAvatarCropSchema>;

/**
 * Custom avatars are deliberately limited to this app's attachment server.
 * Besides making persisted profiles portable across desktop/browser clients,
 * this prevents a bot profile from becoming an external tracking pixel or a
 * script-capable SVG.
 */
export const botAvatarUrlSchema = z
  .string()
  .regex(
    /^\/api\/attachments\/[A-Za-z0-9-]+\.(?:png|jpg|gif|webp)$/,
    "must be a stored PNG, JPEG, GIF, or WebP attachment",
  );

/** Chibi's avatar (shared/chief-of-staff.ts). Only the built-in Chibi wears
 * it: no upload, generation, profile edit, proposal or restore changes it. */
export const CHIBI_AVATAR_URL = CHIEF_OF_STAFF_AVATAR_URL;
export const CHIBI_AVATAR_CROP = CHIEF_OF_STAFF_AVATAR_CROP satisfies BotAvatarCrop;

/**
 * Avatars that ship with the app. A fixed allowlist, not a pattern: these are
 * PNGs in the app's own bundle, never user input. No profile edit may choose
 * one (botAvatarUrlSchema still refuses them); the server assigns them.
 */
export const BUILTIN_BOT_AVATAR_URLS: readonly string[] = [CHIBI_AVATAR_URL];

export function botAvatarUrlFromStoredPath(path: string): string | null {
  const name = path.replaceAll("\\", "/").split("/").pop();
  if (!name) return null;
  const url = `/api/attachments/${name}`;
  return botAvatarUrlSchema.safeParse(url).success ? url : null;
}

/** Runtime-safe defaults for untrusted persisted/SSE profile data. */
export interface BotAvatarProfileInput {
  avatarUrl?: unknown;
  avatarCrop?: unknown;
}

export interface BotAvatarProfile {
  avatarUrl?: string;
  avatarCrop: BotAvatarCrop;
}

export function botAvatarProfile(value: BotAvatarProfileInput): BotAvatarProfile {
  const profile: BotAvatarProfile = {
    avatarCrop: botAvatarCropSchema.safeParse(value.avatarCrop).data ?? "mascot",
  };
  const url = botAvatarUrlSchema.safeParse(value.avatarUrl);
  if (url.success) profile.avatarUrl = url.data;
  else if (typeof value.avatarUrl === "string" && BUILTIN_BOT_AVATAR_URLS.includes(value.avatarUrl)) {
    profile.avatarUrl = value.avatarUrl;
  }
  return profile;
}
