// Chibi governance reader, Atomic Engineering, 2026-12-03.
// Use chibiGovernancePrompt at every prompt entry point; no stored profile is changed.
import { isPersonalBot } from "../shared/personal-bot.ts";
import { CHIEF_OF_STAFF_BUILTIN } from "../shared/chief-of-staff.ts";
import { stikiSession } from "./stiki-session.ts";

const ENDPOINT = "https://auth.example.invalid/api/ask-bill/governance?platform=atomic";
const UNAVAILABLE = "\n\nShared Chibi governance is unavailable this turn. Do not claim the shared persona or governance settings have been loaded.\n";

/** The endpoint renders the persona and org-scoped rules together (Stiki #752).
 * Read per prompt, without a disk or cross-account cache. Offline Atomic still
 * works; an unavailable or pre-persona endpoint is explicitly distinguished.
 * Only the built-in company Chibi participates, never the Private Bot. */
export async function chibiGovernancePrompt(bot: { builtin?: string; personal?: unknown }): Promise<string> {
  if (bot.builtin !== CHIEF_OF_STAFF_BUILTIN || isPersonalBot(bot)) return "";
  const session = stikiSession();
  const identity = session.identity();
  const userId = identity?.userId;
  const orgId = identity?.orgId;
  if (!userId) return UNAVAILABLE;
  const unchanged = () => stikiSession() === session && session.identity()?.userId === userId && session.identity()?.orgId === orgId;
  try {
    const token = await session.accessToken();
    if (!token || !unchanged()) return UNAVAILABLE;
    const response = await fetch(ENDPOINT, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) return UNAVAILABLE;
    const body: unknown = await response.json();
    if (!unchanged() || !body || typeof body !== "object") return UNAVAILABLE;
    const { success, context } = body as { success?: unknown; context?: unknown };
    if (success !== true || typeof context !== "string" || context.length > 65_536 || !context.trimStart().startsWith("WHO YOU ARE:")) return UNAVAILABLE;
    return `\n\n${context.trim()}\n\n`;
  } catch {
    // No response body, identity or token is logged on failure.
    return UNAVAILABLE;
  }
}

/** Runtime identity + role, shared by previews, direct turns and room turns.
 * User description and SOUL remain separate from the governed persona. */
export async function botIdentityPrompt(bot: { name: string; title?: string; description?: string; builtin?: string; personal?: unknown }, room?: string): Promise<string> {
  const governance = await chibiGovernancePrompt(bot);
  return [
    governance,
    room ? `You are ${bot.name}, a bot in the room "${room}" in Atomic.` : `You are ${bot.name}, a personal bot in Atomic.`,
    bot.title && `Role: ${bot.title}.`,
    bot.description && `About: ${bot.description}`,
  ].filter(Boolean).join(room ? "\n" : " ");
}
