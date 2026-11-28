// Creating a bot from the "New bot" interview (shared/bot-interview.ts),
// through the same endpoints every other creation path uses: POST /api/bots
// (or POST /api/personal-bot for the Personal Bot), PATCH /api/bots/:id for
// the accounts it may use, and POST /api/routines for each routine. The
// engine is never chosen here: the server picks it by its default and
// failover rules, exactly as for a bot made in Settings.
//
// Kept free of React and the app store, so the e2e test drives the same
// function against a real server (server/bot-interview.e2e.test.ts).
import {
  botFromAnswers, firstName, routinesFromAnswers, toolSelection,
  type BotInterviewAnswers, type BotInterviewContext, type BotInterviewMode,
} from "../../shared/bot-interview.ts";

export type InterviewRequest = <T = unknown>(path: string, init?: { method?: string; body?: string; timeoutMs?: number }) => Promise<T>;

export interface InterviewBot {
  id: string;
  name: string;
  threadId: string;
}

export interface InterviewResult<B extends InterviewBot = InterviewBot> {
  bot: B;
  routineIds: string[];
  /** Plain sentences about what could not be set up; the bot itself exists. */
  warnings: Array<"accounts" | "routines">;
}

/** Create the bot, then what it may use, then its routines. Only the bot's
 * own creation can fail the whole thing: an account or a routine that cannot
 * be added is reported, and the bot still opens (nothing is half-deleted). */
export async function createFromInterview<B extends InterviewBot = InterviewBot>(
  request: InterviewRequest,
  answers: BotInterviewAnswers,
  context: BotInterviewContext,
  options: { mode: BotInterviewMode; ownerName?: string; section?: string },
): Promise<InterviewResult<B>> {
  const persona = { mode: options.mode, ownerName: firstName(options.ownerName), timeZone: context.timeZone, tools: context.tools };
  const profile = botFromAnswers(answers, persona);
  const selection = toolSelection(answers, context.tools);
  let bot: B;
  if (options.mode === "personal") {
    bot = (await request<{ bot: B }>("/api/personal-bot", {
      method: "POST",
      body: JSON.stringify({ name: profile.name, title: profile.title, soul: profile.soul, color: profile.color }),
      timeoutMs: 60_000,
    })).bot;
  } else {
    bot = (await request<{ bot: B }>("/api/bots", {
      method: "POST",
      body: JSON.stringify({
        name: profile.name,
        title: profile.title,
        description: profile.description,
        ...(options.section ? { section: options.section } : {}),
        // A plain, safe bot: the saved new-bot defaults may carry approval
        // levels that need the desktop permission flow.
        useDefaults: false,
        settings: { soul: profile.soul, color: profile.color, mcpServers: selection.mcpServers },
      }),
      timeoutMs: 60_000,
    })).bot;
  }
  const warnings: InterviewResult["warnings"] = [];
  const patch: Record<string, unknown> = {};
  if (selection.accounts.length) patch.accounts = selection.accounts;
  if (options.mode === "personal") patch.mcpServers = selection.mcpServers;
  if (Object.keys(patch).length) {
    try {
      await request(`/api/bots/${encodeURIComponent(bot.id)}`, { method: "PATCH", body: JSON.stringify(patch), timeoutMs: 30_000 });
    } catch {
      warnings.push("accounts");
    }
  }
  const routineIds: string[] = [];
  for (const routine of routinesFromAnswers(answers)) {
    try {
      const { key: _key, ...input } = routine;
      const created = await request<{ routine: { id: string } }>("/api/routines", {
        method: "POST",
        body: JSON.stringify({ ...input, botId: bot.id }),
        timeoutMs: 30_000,
      });
      routineIds.push(created.routine.id);
    } catch {
      if (!warnings.includes("routines")) warnings.push("routines");
    }
  }
  return { bot, routineIds, warnings };
}
