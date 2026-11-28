// The sidebar's pinned grid order (server/pin-order.ts).
//   PUT /api/pins/order   { order: [{ kind: "bot" | "room", id }] }
// Lists pins in their new order; answers { pins } with every pin the viewer
// sees, in grid order. Pins a viewer cannot see (a restricted bot, another
// person's Private Bot, a hidden bot, a bot-to-bot channel) are refused as
// unknown and never move. Client scope, like the `pinned` flag itself; a
// request carrying a bot's internal capability token is refused.
import type { IncomingMessage } from "node:http";

import { planPinOrder, parsePinOrder, type PinnedItem } from "../pin-order.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

interface PinBot { id: string; pinned?: boolean; pinnedAt?: number; hidden?: boolean; personal?: unknown }
interface PinGroup { id: string; pinned?: boolean; pinnedAt?: number; dm?: boolean }

export interface PinOrderRouteDeps {
  store: {
    readonly bots: readonly PinBot[];
    readonly groups: readonly PinGroup[];
    patchBot(id: string, patch: { pinnedAt: number }): unknown;
    patchGroup(id: string, patch: { pinnedAt: number }): unknown;
  };
  /** What this request's viewer may see (server/bot-visibility.ts). */
  visible(auth: RequestAuth): { bot(id: string): boolean; group(id: string): boolean };
  /** A Private Bot the organisation hides is gone for everyone. */
  personalHidden(bot: PinBot): boolean;
  fromBot(req: IncomingMessage): boolean;
  now?: () => number;
}

/** Every pin the viewer sees, oldest stamp first (the grid's order before
 * the Chibi-first rule, which the clients apply). */
export function visiblePins(deps: PinOrderRouteDeps, auth: RequestAuth): PinnedItem[] {
  const visible = deps.visible(auth);
  const pins: PinnedItem[] = [
    ...deps.store.bots
      .filter((bot) => bot.pinned && !bot.hidden && !deps.personalHidden(bot) && visible.bot(bot.id))
      .map((bot) => ({ kind: "bot" as const, id: bot.id, pinnedAt: bot.pinnedAt })),
    ...deps.store.groups
      .filter((group) => group.pinned && !group.dm && visible.group(group.id))
      .map((group) => ({ kind: "room" as const, id: group.id, pinnedAt: group.pinnedAt })),
  ];
  const stamp = (pin: PinnedItem) => (typeof pin.pinnedAt === "number" ? pin.pinnedAt : Number.POSITIVE_INFINITY);
  return pins.map((pin, index) => ({ pin, index }))
    .sort((a, b) => stamp(a.pin) - stamp(b.pin) || a.index - b.index)
    .map(({ pin }) => pin);
}

export function createPinOrderRoutes(deps: PinOrderRouteDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/pins/order") return PASS;
    if (method !== "PUT") return json(res, 405, { error: "use PUT" });
    if (deps.fromBot(req)) return json(res, 403, { error: "Bots cannot reorder the person's pins" });
    const order = parsePinOrder(await readBody(req));
    if ("error" in order) return json(res, 400, { error: order.error });
    const plan = planPinOrder(visiblePins(deps, auth), order, (deps.now ?? Date.now)());
    if ("error" in plan) return json(res, 400, { error: plan.error });
    for (const write of plan.writes) {
      if (write.kind === "bot") deps.store.patchBot(write.id, { pinnedAt: write.pinnedAt });
      else deps.store.patchGroup(write.id, { pinnedAt: write.pinnedAt });
    }
    return json(res, 200, { pins: visiblePins(deps, auth) });
  };
}
