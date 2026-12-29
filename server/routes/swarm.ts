// A swarm's card reads its rows here and acts here.
//   GET  /api/swarms/<id>                            the parts
//   POST /api/swarms/<id>/run|cancel|retry|edit      a person's press; no bot can make one
//   POST /api/internal/swarms                        the bot's tool: a preview card and nothing more
import type { IncomingMessage } from "node:http";
import { z } from "zod";

import type { RequestAuth } from "../request-auth.ts";
import { INSTRUCTIONS_MAX, ITEM_MAX, type SwarmManager } from "../swarm/manager.ts";
import { PASS, type RouteHandler } from "./table.ts";

const items = z.array(z.string().trim().min(1).max(ITEM_MAX)).max(1_000);
const edit = z.object({ instructions: z.string().max(INSTRUCTIONS_MAX).optional(), items: items.optional() }).strict();
const proposal = z.object({ task: z.string().trim().min(1).max(4_000), instructions: z.string().max(INSTRUCTIONS_MAX), items: items.min(1) }).strict();

export interface SwarmRouteDeps {
  swarm: SwarmManager;
  fromBot(req: IncomingMessage): boolean;
  /** Whether this person may see the chat the swarm belongs to. */
  sees(auth: RequestAuth, threadId: string): boolean;
  /** Why this person may not press the card's buttons; the same rule as answering any card in that chat. */
  refusal(auth: RequestAuth, threadId: string, swarmId: string): string | null;
}

export function createSwarmRoutes({ swarm, fromBot, sees, refusal }: SwarmRouteDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    const match = /^\/api\/swarms\/([\w-]+)(?:\/(run|cancel|retry|edit))?$/.exec(path);
    if (!match) return PASS;
    const [, id, action] = match as unknown as [string, string, string | undefined];
    const owner = swarm.owner(id);
    if (!owner || !sees(auth, owner.threadId)) return json(res, 404, { error: "That swarm is gone." });
    if (method !== (action ? "POST" : "GET")) return json(res, 405, { error: "method not allowed" });
    if (!action) return json(res, 200, swarm.view(id));
    if (fromBot(req)) return json(res, 403, { error: "Only a person can run or change a swarm." });
    const refused = refusal(auth, owner.threadId, id);
    if (refused) return json(res, 403, { error: refused });
    const plan = action === "edit" ? edit.safeParse(await readBody(req)) : undefined;
    if (plan && !plan.success) return json(res, 400, { error: "That edit doesn't fit." });
    const result = plan ? swarm.edit(id, plan.data) : action === "run" ? swarm.run(id) : action === "cancel" ? swarm.cancel(id) : swarm.retryFailed(id);
    return "refused" in result ? json(res, 409, { error: result.refused }) : json(res, 200, result);
  };
}

/** The bot's tool. `source` is the chat the calling turn runs in, already authenticated. */
export function proposeSwarm(swarm: SwarmManager, source: { botId: string; threadId: string; room: boolean; personAsked: boolean; engine?: string }, body: unknown): { status: number; body: unknown } {
  if (source.room) return { status: 403, body: { error: "A swarm runs from a bot's own chat, not a room. Ask the person to start it there." } };
  if (!source.personAsked) return { status: 403, body: { error: "Only a person's own request can open a swarm. Finish this work here." } };
  const parsed = proposal.safeParse(body);
  if (!parsed.success) return { status: 400, body: { error: "A swarm needs a task, instructions and a list of items." } };
  const card = swarm.propose({ botId: source.botId, threadId: source.threadId, ...parsed.data, ...(source.engine ? { engine: source.engine } : {}) });
  return "refused" in card ? { status: 400, body: { error: card.refused } } : { status: 201, body: card };
}
