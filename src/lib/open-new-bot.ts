// "+ New bot", wherever it is: the interview (src/components/BotInterview.tsx)
// asks a few questions and sets the bot up. A paired client keeps its
// one-step creation, which needs no host settings.
import type { Action } from "@/state/store";

export function openNewBot(section?: string): Action {
  const remoteClient = typeof window !== "undefined" && window.ogb?.remoteClient?.active === true;
  if (remoteClient) return { type: "toggleNewBot", open: true };
  return { type: "openBotInterview", launch: { mode: "team", ...(section ? { section } : {}) } };
}
